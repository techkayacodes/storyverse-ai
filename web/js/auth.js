// Sign-in with Firebase Authentication: email and password, plus Google, Apple and Microsoft.
//
// Firebase is loaded only when CONFIG.firebase.apiKey is set. Without it the app runs with guest
// accounts (an anonymous install ID). Social sign-in opens a pop-up, which Firebase supports on the
// website; in the desktop and phone apps people sign in with email and password for now (native
// Google/Apple sign-in on phones needs the Firebase app files; see docs/ACCOUNTS.md).
import { CONFIG } from './config.js';
import { platform } from './platform.js';

const SDK = 'https://www.gstatic.com/firebasejs/11.0.2';
let fb = null;
let user = null;
let ready = null;
const listeners = new Set();

export const authConfigured = () => !!CONFIG.firebase?.apiKey;
export const currentUser = () => user;
export const onAuthChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

// Social pop-ups need a normal web page (http/https); the desktop and phone shells aren't one.
export const socialSupported = () => authConfigured() && platform === 'web' && /^https?:$/.test(location.protocol);
export const socialProviders = () => (socialSupported() ? (CONFIG.socialSignIn || []) : []);

async function load() {
  if (fb) return fb;
  const [appMod, authMod] = await Promise.all([import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`)]);
  const app = appMod.initializeApp(CONFIG.firebase);
  const auth = authMod.getAuth(app);
  await authMod.setPersistence(auth, authMod.browserLocalPersistence).catch(() => {});
  fb = { auth, m: authMod };
  return fb;
}

// Resolves once Firebase knows whether someone is signed in (or right away without Firebase).
export function initAuth() {
  if (!authConfigured()) return Promise.resolve(null);
  if (!ready) {
    ready = load().then(({ auth, m }) => new Promise((resolve) => {
      let first = true;
      m.onAuthStateChanged(auth, (u) => {
        user = u;
        listeners.forEach((fn) => fn(u));
        if (first) { first = false; resolve(u); }
      });
    })).catch((err) => { console.warn('Firebase unavailable', err); return null; });
  }
  return ready;
}

export async function signUpWithEmail(email, password, name) {
  const { auth, m } = await load();
  const cred = await m.createUserWithEmailAndPassword(auth, email, password);
  if (name) await m.updateProfile(cred.user, { displayName: name }).catch(() => {});
  await m.sendEmailVerification(cred.user).catch(() => {});
  user = cred.user;
  return cred.user;
}

export async function signInWithEmail(email, password) {
  const { auth, m } = await load();
  const cred = await m.signInWithEmailAndPassword(auth, email, password);
  user = cred.user;
  return cred.user;
}

export async function signInWithProvider(name) {
  const { auth, m } = await load();
  const provider = name === 'google' ? new m.GoogleAuthProvider()
    : name === 'apple' ? new m.OAuthProvider('apple.com')
    : new m.OAuthProvider('microsoft.com');
  if (name === 'apple') { provider.addScope('email'); provider.addScope('name'); }
  const cred = await m.signInWithPopup(auth, provider);
  user = cred.user;
  return cred.user;
}

export async function resendVerification() {
  const { m } = await load();
  if (user) await m.sendEmailVerification(user);
}

// Re-reads the account from Firebase (after the person clicks the link in the email).
export async function refreshUser() {
  if (!user) return null;
  await user.reload();
  await user.getIdToken(true);
  return user;
}

export async function resetPassword(email) {
  const { auth, m } = await load();
  await m.sendPasswordResetEmail(auth, email);
}

export async function signOut() {
  if (!fb) return;
  await fb.m.signOut(fb.auth);
  user = null;
}

// Deletes the Firebase sign-in. Firebase may ask the person to log in again first if it's
// been a while (error "requires-recent-login").
export async function deleteFirebaseUser() {
  if (!fb || !user) return;
  await fb.m.deleteUser(user);
  user = null;
}

export async function idToken() {
  return user ? user.getIdToken() : null;
}

// Email accounts must confirm their address; Google/Apple/Microsoft accounts already have.
export const needsVerification = () => !!user && !user.emailVerified && user.providerData.every((p) => p.providerId === 'password');

// Friendly text for Firebase error codes.
export function authErrorKey(err) {
  const code = String(err?.code || '');
  if (code.includes('email-already-in-use')) return 'auth.err.emailInUse';
  if (code.includes('invalid-email')) return 'auth.err.invalidEmail';
  if (code.includes('weak-password')) return 'auth.err.weakPassword';
  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) return 'auth.err.wrongPassword';
  if (code.includes('popup-closed') || code.includes('cancelled-popup')) return 'auth.err.cancelled';
  if (code.includes('too-many-requests')) return 'auth.err.tooMany';
  if (code.includes('network')) return 'error.offline';
  return 'auth.err.generic';
}
