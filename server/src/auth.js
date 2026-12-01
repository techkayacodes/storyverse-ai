// Accounts: the app signs people in with Firebase Authentication (email and password, Google,
// Apple, Microsoft) and sends the Firebase ID token with each request. Here we check that token
// is genuine (signed by Google for our Firebase project, not expired) and turn it into a user ID.
//
// Without a token the request is a guest, identified by the install ID in X-User-Id.

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwksCache = { at: 0, keys: [] };

function b64urlToBytes(s) {
  const b = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function signingKeys(env) {
  // Tests supply their own keys; production uses Google's published keys.
  if (env.FIREBASE_TEST_JWKS) return JSON.parse(env.FIREBASE_TEST_JWKS).keys;
  if (Date.now() - jwksCache.at < 3600 * 1000 && jwksCache.keys.length) return jwksCache.keys;
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error(`Firebase keys ${res.status}`);
  jwksCache = { at: Date.now(), keys: (await res.json()).keys || [] };
  return jwksCache.keys;
}

// Returns { uid, email, emailVerified, provider } for a valid token, or null.
export async function verifyFirebaseToken(env, token) {
  const project = env.FIREBASE_PROJECT_ID;
  if (!project || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch { return null; }
  if (header.alg !== 'RS256') return null;

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== project || payload.iss !== `https://securetoken.google.com/${project}`) return null;
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) return null;
  if (!(payload.exp > now - 30) || !(payload.iat <= now + 300)) return null;

  const jwk = (await signingKeys(env)).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return null;
  return {
    uid: payload.sub,
    email: payload.email || '',
    emailVerified: !!payload.email_verified,
    provider: payload.firebase?.sign_in_provider || '',
  };
}

// Account user IDs look like "fb-<firebase uid>", guests use their install ID.
export const accountUserId = (uid) => 'fb-' + uid.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);

export const USERNAME = /^[a-z0-9_.]{3,24}$/;

export const ROMANCE = ['none', 'mf', 'mm', 'ff', 'bi', 'any'];
const GENDERS = ['female', 'male', 'nonbinary'];

// Keep only known, sensible values from what the app sends.
export function cleanPrefs(p, langs, categories) {
  const arr = (v) => (Array.isArray(v) ? v : []);
  const main = langs.includes(p?.languages?.main) ? p.languages.main : 'en';
  return {
    categories: [...new Set(arr(p?.categories).filter((c) => categories.includes(c)))].slice(0, 5),
    languages: { main, extra: [...new Set(arr(p?.languages?.extra).filter((l) => langs.includes(l) && l !== main))].slice(0, 19) },
    romance: ROMANCE.includes(p?.romance) ? p.romance : 'any',
    genders: [...new Set(arr(p?.genders).filter((g) => GENDERS.includes(g)))],
    spicy: !!p?.spicy,
  };
}

export const isAdult = (birthYear) => Number.isInteger(birthYear) && new Date().getUTCFullYear() - birthYear >= 18;
