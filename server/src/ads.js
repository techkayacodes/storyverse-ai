// Rewarded ads (AdMob, phone apps only).
//
// Two modes, set with AD_REWARD_MODE in wrangler.toml:
//   "ssv"    (production) Google calls GET /api/ads/ssv after a user finishes an ad. The
//            request is signed; we check the signature with Google's public keys, so rewards
//            can't be faked.
//   "client" (until AdMob is set up) the app reports the reward itself. Easy to test, but a
//            determined person could claim rewards without watching; the daily cap limits that.
// See docs/BACKEND_SETUP.md, part 5.

const KEYS_URL = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
let keyCache = { at: 0, keys: [] };

function b64ToBytes(b64) {
  const s = b64.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// AdMob signatures are DER-encoded; Web Crypto wants the raw 64-byte r||s form.
export function derToRaw(der) {
  if (der[0] !== 0x30) throw new Error('bad signature');
  let i = 2;
  if (der[1] & 0x80) i = 2 + (der[1] & 0x7f);
  const read = () => {
    if (der[i++] !== 0x02) throw new Error('bad signature');
    const len = der[i++];
    let v = der.slice(i, i + len);
    i += len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = read();
  const s = read();
  const raw = new Uint8Array(64);
  raw.set(r, 0);
  raw.set(s, 32);
  return raw;
}

async function googleKeys() {
  if (Date.now() - keyCache.at < 6 * 3600 * 1000 && keyCache.keys.length) return keyCache.keys;
  const res = await fetch(KEYS_URL);
  if (!res.ok) throw new Error(`verifier keys ${res.status}`);
  const data = await res.json();
  keyCache = { at: Date.now(), keys: data.keys || [] };
  return keyCache.keys;
}

// Checks a callback query string. `keys` is [{ keyId, base64 }] (Google's format).
// Returns the parsed parameters when the signature is valid, otherwise null.
export async function verifySsv(queryString, keys) {
  const q = queryString.replace(/^\?/, '');
  const at = q.indexOf('&signature=');
  if (at < 0) return null;
  const message = q.slice(0, at);
  const tail = new URLSearchParams(q.slice(at + 1));
  const signature = tail.get('signature');
  const keyId = tail.get('key_id');
  const entry = keys.find((k) => String(k.keyId) === String(keyId));
  if (!signature || !entry) return null;
  const key = await crypto.subtle.importKey('spki', b64ToBytes(entry.base64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(b64ToBytes(signature)), new TextEncoder().encode(message));
  return ok ? Object.fromEntries(new URLSearchParams(message)) : null;
}

export async function verifyGoogleCallback(queryString) {
  if (!queryString.includes('&signature=')) return null; // don't fetch keys for obviously unsigned requests
  let keys;
  try { keys = await googleKeys(); } catch (err) { console.warn('AdMob keys unavailable:', err.message); return null; }
  return verifySsv(queryString, keys);
}
