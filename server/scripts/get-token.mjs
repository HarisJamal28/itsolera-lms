// Prints a Firebase ID token so you can call the API with curl/Postman before the frontend exists.
// Usage: npm run token -- user@example.com 'password'     (needs FIREBASE_WEB_API_KEY in server/.env)
const [email, password] = process.argv.slice(2);
const key = process.env.FIREBASE_WEB_API_KEY;
if (!email || !password || !key) { console.error('Usage: npm run token -- <email> <password>   (set FIREBASE_WEB_API_KEY in server/.env)'); process.exit(1); }
const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${key}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
});
const j = await r.json();
if (!r.ok) { console.error('Sign-in failed:', j.error?.message ?? j); process.exit(1); }
console.log(j.idToken);
