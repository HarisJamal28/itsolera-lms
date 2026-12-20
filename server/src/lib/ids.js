import { randomBytes, randomInt } from 'node:crypto';

export const shortId = () => randomBytes(6).toString('base64url');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
export function newCertificateId() {
  let s = '';
  for (let i = 0; i < 10; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `ITS-${s}`;
}
export const CERT_ID_RE = /^ITS-[A-HJ-NP-Z2-9]{10}$/;
export const randomPassword = () => randomBytes(18).toString('base64url');
