// Creates the REFERENCE data the app needs to start (not demo data): categories, default site settings,
// and the invoice counter. Safe to re-run: existing documents are never overwritten.
import { db, FieldValue } from '../src/lib/firebase.js';

const d = db();
const create = async (path, data) => {
  const ref = d.doc(path);
  if ((await ref.get()).exists) return console.log(`= ${path} (already exists, left untouched)`);
  await ref.set({ ...data, createdAt: FieldValue.serverTimestamp() });
  console.log(`+ ${path}`);
};

const categories = [['design', 'Design', 1], ['programming', 'Programming', 2], ['technology', 'Technology', 3], ['web-development', 'Web Development', 4]];
for (const [slug, name, order] of categories) await create(`categories/${slug}`, { name, order });

await create('settings/public', {
  siteName: 'ITSolera LMS', description: 'Learning Management System by ITSolera PVT LTD.', contactEmail: '', contactPhone: '', address: '',
  copyright: `© ${new Date().getFullYear()} ITSolera PVT LTD. All rights reserved.`, registrationMode: 'open', social: {},
});
await create('settings/payment', {
  bankName: '', accountTitle: '', accountNumber: '', branch: '', instructions: 'Pay the invoice amount at the bank and upload your challan.',
  invoiceDueDays: 7, currency: 'PKR', certificateSignatory: { name: '', title: '' },
});
await create('counters/invoices', { next: 1 });
console.log('Seed complete. Fill in bank and contact details from Admin -> Settings once the admin UI exists (or call PUT /api/admin/settings).');
