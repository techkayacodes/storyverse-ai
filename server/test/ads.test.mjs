// Checks the AdMob signature verification with a key pair made here (same format as Google's).
import assert from 'node:assert/strict';
import { verifySsv, derToRaw } from '../src/ads.js';

const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const spki = Buffer.from(await crypto.subtle.exportKey('spki', publicKey)).toString('base64');
const keys = [{ keyId: 3335741209, base64: spki }];

// Web Crypto signs in raw r||s; AdMob sends DER. Convert raw to DER the way AdMob would.
function rawToDer(raw) {
  const part = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.slice(i); if (b[0] & 0x80) b = Uint8Array.from([0, ...b]); return [0x02, b.length, ...b]; };
  const body = [...part(raw.slice(0, 32)), ...part(raw.slice(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}
async function sign(message) {
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(message)));
  assert.deepEqual(derToRaw(rawToDer(raw)), raw);
  return Buffer.from(rawToDer(raw)).toString('base64url');
}

const message = 'ad_network=5450213213286189855&ad_unit=1234&reward_amount=1&reward_item=story&timestamp=1700000000000&transaction_id=abc123&user_id=sv-0123456789abcdef';
const sig = await sign(message);

const good = await verifySsv(`?${message}&signature=${sig}&key_id=3335741209`, keys);
assert.equal(good.user_id, 'sv-0123456789abcdef');
assert.equal(good.transaction_id, 'abc123');
assert.equal(await verifySsv(`?${message.replace('abc123', 'evil')}&signature=${sig}&key_id=3335741209`, keys), null, 'tampered message');
assert.equal(await verifySsv(`?${message}&signature=${sig}&key_id=999`, keys), null, 'unknown key');
assert.equal(await verifySsv(`?${message}`, keys), null, 'no signature');
console.log('  ✓ ad reward signatures verified (valid, tampered, unknown key, unsigned)');
