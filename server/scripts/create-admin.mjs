// Creates (or promotes) an administrator. Admins are NEVER created through the API.
// Usage: npm run create-admin -- admin@example.com 'StrongPassword' "Full Name"
import { authAdmin, db, FieldValue } from '../src/lib/firebase.js';

const [email, password, ...nameParts] = process.argv.slice(2);
if (!email || !password || password.length < 8) {
  console.error('Usage: npm run create-admin -- <email> <password (8+ chars)> "<Display Name>"');
  process.exit(1);
}
const displayName = nameParts.join(' ').trim() || 'Administrator';
const auth = authAdmin();

let user;
try {
  user = await auth.getUserByEmail(email);
  await auth.updateUser(user.uid, { password, displayName, disabled: false });
  console.log(`Existing account found (${user.uid}): password and name updated.`);
} catch (e) {
  if (e.code !== 'auth/user-not-found') throw e;
  user = await auth.createUser({ email, password, displayName, emailVerified: true });
  console.log(`Account created (${user.uid}).`);
}
await auth.setCustomUserClaims(user.uid, { role: 'admin' });
await db().doc(`users/${user.uid}`).set({
  displayName, email, role: 'admin', status: 'active', phone: '', whatsapp: '', city: '', address: '', qualification: '', bio: '',
  avatar: null, unreadCount: 0, claimsUpdatedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  createdAt: FieldValue.serverTimestamp(),
}, { merge: true });
console.log(`Done. ${email} is now an administrator. Sign in again so the new role reaches your token.`);
