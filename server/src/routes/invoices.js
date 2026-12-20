import { z } from 'zod';
import { route } from '../lib/define.js';
import { HttpError, notFound } from '../lib/errors.js';
import { db, FieldValue, Timestamp, AggregateField } from '../lib/firebase.js';
import { effectivePrice, invoiceNumber } from '../lib/rules.js';
import { serialize, snapToJson } from '../lib/serialize.js';
import { validate } from '../middleware/validate.js';
import { limits } from '../middleware/rateLimit.js';
import { emptyBody, id, isoDate, storagePath, fileName, pageQuery } from '../schemas/common.js';
import { attachFile, deleteFileSafely } from '../services/files.js';
import { writeEnrollments } from '../services/enrollment.js';
import { notify, notifyAdmins } from '../services/notifications.js';
import { BUCKETS } from '../lib/uploadPolicy.js';

const TZ_OFFSET_MS = 5 * 3600_000; // Pakistan Standard Time (UTC+5, no DST) for "this month"

const monthStartPkt = (now = new Date()) => {
  const local = new Date(now.getTime() + TZ_OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - TZ_OFFSET_MS);
};

const createBody = z.object({ courseIds: z.array(id).min(1).max(20) }).strict();
const markPaidBody = z.object({
  method: z.enum(['bank_challan', 'cash', 'other']).default('bank_challan'),
  reference: z.string().trim().max(100).optional(),
}).strict();
const listQuery = pageQuery.extend({
  status: z.enum(['pending', 'paid', 'cancelled', 'expired']).optional(),
  field: z.enum(['createdAt', 'paidAt']).default('createdAt'),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
const rangeQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });

async function sumPaid(d, constraints = []) {
  let q = d.collection('invoices').where('status', '==', 'paid');
  for (const [f, op, v] of constraints) q = q.where(f, op, v);
  const r = (await q.aggregate({ total: AggregateField.sum('amount'), count: AggregateField.count() }).get()).data();
  return { total: r.total ?? 0, count: r.count ?? 0 };
}

export function register(router) {
  // ---- student: create an invoice (amount computed HERE from course prices) --------------------
  route(router, 'post', '/invoices', ['student'], limits.write, validate({ body: createBody }), async (req, res) => {
    const { uid } = req.user;
    const ids = [...new Set(req.valid.body.courseIds)];
    const d = db();
    const payment = (await d.doc('settings/payment').get()).data() ?? {};
    const dueDays = payment.invoiceDueDays ?? 7;
    const currency = payment.currency ?? 'PKR';
    const studentName = (await d.doc(`users/${uid}`).get()).data()?.displayName ?? '';

    const invoice = await d.runTransaction(async (tx) => {
      const courseRefs = ids.map((cid) => d.doc(`courses/${cid}`));
      const enrRefs = ids.map((cid) => d.doc(`enrollments/${uid}_${cid}`));
      const counterRef = d.doc('counters/invoices');
      const [courseSnaps, enrSnaps, pendingSnap, counterSnap] = await Promise.all([
        tx.getAll(...courseRefs),
        tx.getAll(...enrRefs),
        tx.get(d.collection('invoices').where('userId', '==', uid).where('status', '==', 'pending').limit(50)),
        tx.get(counterRef),
      ]);

      const pendingCourseIds = new Map();
      pendingSnap.docs.forEach((p) => (p.data().items ?? []).forEach((it) => pendingCourseIds.set(it.courseId, p.id)));

      const courseById = new Map();
      const items = ids.map((cid, i) => {
        const snap = courseSnaps[i];
        if (!snap.exists || snap.data().status !== 'accepted') throw new HttpError(409, 'course_unavailable', 'A selected course is not available.', { courseId: cid });
        if (enrSnaps[i].exists) throw new HttpError(409, 'already_enrolled', 'You are already enrolled in a selected course.', { courseId: cid });
        if (pendingCourseIds.has(cid)) throw new HttpError(409, 'already_invoiced', 'A selected course is already on a pending invoice.', { courseId: cid, invoiceId: pendingCourseIds.get(cid) });
        const c = snap.data();
        courseById.set(cid, c);
        return { courseId: cid, title: c.title, price: effectivePrice(c), instructorId: c.instructorId };
      });
      const amount = Math.round(items.reduce((s, it) => s + it.price, 0) * 100) / 100;

      const n = counterSnap.data()?.next ?? 1;
      tx.set(counterRef, { next: n + 1 }, { merge: true });
      const ref = d.collection('invoices').doc();
      const free = amount === 0;
      const number = invoiceNumber(new Date().getUTCFullYear(), n);
      tx.set(ref, {
        invoiceNumber: number, userId: uid, studentName, items, amount, currency,
        status: free ? 'paid' : 'pending',
        dueDate: Timestamp.fromMillis(Date.now() + dueDays * 86_400_000),
        createdAt: FieldValue.serverTimestamp(),
        paidAt: free ? FieldValue.serverTimestamp() : null, paidBy: free ? 'system' : null,
        method: free ? 'free' : null, reference: null, proof: null,
      });
      let enrolled = [];
      if (free) {
        enrolled = writeEnrollments(tx, d, { userId: uid, studentName, invoiceId: ref.id, items, courseById, existingIds: new Set() });
      }
      return { id: ref.id, invoiceNumber: number, amount, currency, status: free ? 'paid' : 'pending', dueDays, enrolled };
    });

    if (invoice.status === 'pending') await notifyAdmins({ type: 'invoice_created', title: 'New invoice awaiting payment', body: `${invoice.invoiceNumber}: ${invoice.currency} ${invoice.amount}`, link: '/admin/invoices' });
    res.status(201).json(invoice);
  });

  // ---- student: attach / replace proof of payment (challan photo or PDF) -------------------------
  route(router, 'post', '/invoices/:invoiceId/proof', ['student'], limits.write,
    validate({ params: z.object({ invoiceId: id }), body: z.object({ path: storagePath, fileName: fileName.optional() }).strict() }), async (req, res) => {
      const { uid } = req.user;
      const { invoiceId } = req.valid.params;
      const ref = db().doc(`invoices/${invoiceId}`);
      const snap = await ref.get();
      if (!snap.exists || snap.data().userId !== uid) throw notFound('Invoice');
      if (snap.data().status !== 'pending') throw new HttpError(409, 'invoice_not_pending', 'This invoice is no longer awaiting payment.');
      const file = await attachFile({ purpose: 'invoice-proof', path: req.valid.body.path, uid, ctx: { invoiceId }, fileName: req.valid.body.fileName });
      await ref.update({ proof: file });
      if (snap.data().proof?.path && snap.data().proof.path !== file.path) await deleteFileSafely(BUCKETS.private, snap.data().proof.path);
      await notifyAdmins({ type: 'invoice_proof', title: 'Payment proof uploaded', body: snap.data().invoiceNumber, link: '/admin/invoices' });
      res.json({ proof: file });
    });

  route(router, 'post', '/invoices/:invoiceId/cancel', ['student'],
    validate({ params: z.object({ invoiceId: id }), body: emptyBody }), async (req, res) => {
      const ref = db().doc(`invoices/${req.valid.params.invoiceId}`);
      const snap = await ref.get();
      if (!snap.exists || snap.data().userId !== req.user.uid) throw notFound('Invoice');
      if (snap.data().status !== 'pending') throw new HttpError(409, 'invoice_not_pending', 'Only pending invoices can be cancelled.');
      await ref.update({ status: 'cancelled', cancelledAt: FieldValue.serverTimestamp(), cancelledBy: req.user.uid });
      await deleteFileSafely(BUCKETS.private, snap.data().proof?.path);
      res.json({ status: 'cancelled' });
    });

  // ---- admin: list (cursor-paginated) ----------------------------------------------------------------
  route(router, 'get', '/admin/invoices', ['admin'], validate({ query: listQuery }), async (req, res) => {
    const { limit, cursor, status, field, from, to } = req.valid.query;
    const d = db();
    const effStatus = field === 'paidAt' ? 'paid' : status;
    let q = d.collection('invoices');
    if (effStatus) q = q.where('status', '==', effStatus);
    if (from) q = q.where(field, '>=', Timestamp.fromDate(from));
    if (to) q = q.where(field, '<=', Timestamp.fromDate(to));
    q = q.orderBy(field, 'desc');
    if (cursor) {
      const c = await d.doc(`invoices/${cursor}`).get();
      if (!c.exists) throw new HttpError(400, 'invalid_cursor', 'Unknown cursor.');
      q = q.startAfter(c);
    }
    const snap = await q.limit(limit).get();
    res.json({ items: snap.docs.map(snapToJson), nextCursor: snap.size === limit ? snap.docs[snap.size - 1].id : null });
  });

  // ---- admin: mark Paid => creates enrollments (one transaction, idempotent) ---------------------------
  route(router, 'post', '/admin/invoices/:invoiceId/mark-paid', ['admin'],
    validate({ params: z.object({ invoiceId: id }), body: markPaidBody }), async (req, res) => {
      const d = db();
      const { invoiceId } = req.valid.params;
      const { method, reference } = req.valid.body;

      const out = await d.runTransaction(async (tx) => {
        const invRef = d.doc(`invoices/${invoiceId}`);
        const invSnap = await tx.get(invRef);
        if (!invSnap.exists) throw notFound('Invoice');
        const inv = invSnap.data();
        if (inv.status === 'paid') return { alreadyPaid: true, enrolled: [], userId: inv.userId };
        if (inv.status !== 'pending') throw new HttpError(409, 'invoice_not_pending', `A ${inv.status} invoice cannot be marked paid.`);

        const courseRefs = inv.items.map((it) => d.doc(`courses/${it.courseId}`));
        const enrRefs = inv.items.map((it) => d.doc(`enrollments/${inv.userId}_${it.courseId}`));
        const [courseSnaps, enrSnaps] = await Promise.all([tx.getAll(...courseRefs), tx.getAll(...enrRefs)]);
        const courseById = new Map();
        courseSnaps.forEach((s, i) => {
          if (!s.exists) throw new HttpError(409, 'course_missing', 'A course on this invoice no longer exists. Cancel the invoice instead.', { courseId: inv.items[i].courseId });
          courseById.set(inv.items[i].courseId, s.data());
        });
        const existingIds = new Set(enrSnaps.filter((s) => s.exists).map((s) => s.id));

        tx.update(invRef, { status: 'paid', paidAt: FieldValue.serverTimestamp(), paidBy: req.user.uid, method, reference: reference ?? null });
        const enrolled = writeEnrollments(tx, d, { userId: inv.userId, studentName: inv.studentName, invoiceId, items: inv.items, courseById, existingIds });
        return { alreadyPaid: false, enrolled, userId: inv.userId, number: inv.invoiceNumber };
      });

      if (!out.alreadyPaid) await notify([out.userId], { type: 'invoice_paid', title: 'Payment confirmed', body: `Invoice ${out.number} is paid. Your courses are ready.`, link: '/student/courses' });
      res.json({ status: 'paid', alreadyPaid: out.alreadyPaid, enrolled: out.enrolled });
    });

  route(router, 'post', '/admin/invoices/:invoiceId/cancel', ['admin'],
    validate({ params: z.object({ invoiceId: id }), body: z.object({ reason: z.string().trim().max(300).optional() }).strict() }), async (req, res) => {
      const ref = db().doc(`invoices/${req.valid.params.invoiceId}`);
      const snap = await ref.get();
      if (!snap.exists) throw notFound('Invoice');
      if (snap.data().status === 'paid') throw new HttpError(409, 'invoice_paid', 'Paid invoices cannot be cancelled (refunds are handled outside the system).');
      if (snap.data().status !== 'pending') throw new HttpError(409, 'invoice_not_pending', 'Only pending invoices can be cancelled.');
      await ref.update({ status: 'cancelled', cancelledAt: FieldValue.serverTimestamp(), cancelledBy: req.user.uid, cancelReason: req.valid.body.reason ?? null });
      await notify([snap.data().userId], { type: 'invoice_cancelled', title: 'Invoice cancelled', body: snap.data().invoiceNumber, link: '/student/invoices' });
      res.json({ status: 'cancelled' });
    });

  // ---- admin: earnings (aggregation queries: cheap on the free tier) -------------------------------------
  route(router, 'get', '/admin/earnings', ['admin'], validate({ query: rangeQuery }), async (req, res) => {
    const { from, to } = req.valid.query;
    const d = db();
    const rangeConstraints = [];
    if (from) rangeConstraints.push(['paidAt', '>=', Timestamp.fromDate(from)]);
    if (to) rangeConstraints.push(['paidAt', '<=', Timestamp.fromDate(to)]);
    const monthStart = monthStartPkt();

    const [range, thisMonth, lifetime, pending] = await Promise.all([
      sumPaid(d, rangeConstraints),
      sumPaid(d, [['paidAt', '>=', Timestamp.fromDate(monthStart)]]),
      sumPaid(d),
      (async () => {
        const r = (await d.collection('invoices').where('status', '==', 'pending')
          .aggregate({ total: AggregateField.sum('amount'), count: AggregateField.count() }).get()).data();
        return { total: r.total ?? 0, count: r.count ?? 0 };
      })(),
    ]);
    res.json(serialize({ range, thisMonth, lifetime, pending, monthStart, timezone: 'Asia/Karachi' }));
  });
}
