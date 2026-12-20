import { readFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const logoBytes = () => readFileSync(new URL('../../assets/logo.png', import.meta.url));

const CRIMSON = rgb(0.69, 0.09, 0.24);
const NAVY = rgb(0.13, 0.16, 0.45);
const GREY = rgb(0.35, 0.35, 0.4);

/** Standard PDF fonts only cover Latin-1; replace anything they cannot encode instead of crashing. */
export function pdfSafe(text, font) {
  return [...String(text)].map((ch) => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
}

function centered(page, text, font, size, y, color, maxWidth) {
  const w = page.getWidth();
  let s = size;
  while (font.widthOfTextAtSize(text, s) > maxWidth && s > 10) s -= 1;
  page.drawText(text, { x: (w - font.widthOfTextAtSize(text, s)) / 2, y, size: s, font, color });
}

/**
 * Renders the certificate PDF in memory (A4 landscape). No storage involved, so it works
 * even when Supabase is down, and it can be regenerated at any time.
 */
export async function buildCertificatePdf({ certificateId, studentName, courseTitle, instructorName, issuedAt, verifyUrl, signatory }) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`ITSolera certificate ${certificateId}`);
  pdf.setProducer('ITSolera LMS');
  const page = pdf.addPage([841.89, 595.28]);
  const { width, height } = page.getSize();
  const serifBold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const serif = await pdf.embedFont(StandardFonts.TimesRoman);
  const sans = await pdf.embedFont(StandardFonts.Helvetica);
  const sansBold = await pdf.embedFont(StandardFonts.HelveticaBold);

  page.drawRectangle({ x: 24, y: 24, width: width - 48, height: height - 48, borderColor: CRIMSON, borderWidth: 4 });
  page.drawRectangle({ x: 34, y: 34, width: width - 68, height: height - 68, borderColor: NAVY, borderWidth: 1.5 });

  const logo = await pdf.embedPng(logoBytes());
  const lw = 230, lh = (logo.height / logo.width) * lw;
  page.drawImage(logo, { x: (width - lw) / 2, y: height - 70 - lh, width: lw, height: lh });

  const t = (s, f) => pdfSafe(s, f);
  centered(page, t('CERTIFICATE OF COMPLETION', serifBold), serifBold, 34, 400, NAVY, width - 120);
  centered(page, t('This is to certify that', serif), serif, 16, 362, GREY, width - 120);
  centered(page, t(studentName, serifBold), serifBold, 40, 310, CRIMSON, width - 120);
  page.drawLine({ start: { x: 200, y: 298 }, end: { x: width - 200, y: 298 }, thickness: 1, color: GREY });
  centered(page, t('has successfully completed the course', serif), serif, 16, 268, GREY, width - 120);
  centered(page, t(courseTitle, serifBold), serifBold, 26, 228, NAVY, width - 140);

  const dateStr = issuedAt.toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'long', year: 'numeric' });
  const leftX = 120, rightX = width - 320;
  page.drawLine({ start: { x: leftX, y: 130 }, end: { x: leftX + 200, y: 130 }, thickness: 0.8, color: GREY });
  page.drawText(t(dateStr, sans), { x: leftX, y: 138, size: 12, font: sans, color: NAVY });
  page.drawText('Date of issue', { x: leftX, y: 114, size: 10, font: sans, color: GREY });

  page.drawLine({ start: { x: rightX, y: 130 }, end: { x: rightX + 200, y: 130 }, thickness: 0.8, color: GREY });
  page.drawText(t(signatory?.name || instructorName || 'ITSolera PVT LTD', sansBold), { x: rightX, y: 138, size: 12, font: sansBold, color: NAVY });
  page.drawText(t(signatory?.title || (signatory?.name ? 'Director' : 'Instructor'), sans), { x: rightX, y: 114, size: 10, font: sans, color: GREY });

  centered(page, `Certificate ID: ${certificateId}`, sansBold, 11, 74, NAVY, width - 120);
  centered(page, t(`Verify at: ${verifyUrl}`, sans), sans, 9, 58, GREY, width - 120);
  return pdf.save();
}
