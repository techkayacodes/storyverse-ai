// The user's install ID, plan (free or premium) and subscriptions.
//
// There are no sign-ins yet: each install gets a random ID. RevenueCat links purchases to the
// same ID, so the server can tell who is premium. Phones buy through Google Play / the App Store
// (required by both stores); the website and desktop app use RevenueCat's web checkout.
import { CONFIG } from './config.js';
import { isNative, platform } from './platform.js';

const ID_KEY = 'storyverse.uid';
let cachedId = null;

export function userId() {
  if (cachedId) return cachedId;
  try { cachedId = localStorage.getItem(ID_KEY); } catch { /* storage blocked */ }
  if (!cachedId || !/^[A-Za-z0-9_-]{16,64}$/.test(cachedId)) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    cachedId = 'sv-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem(ID_KEY, cachedId); } catch { /* ignore */ }
  }
  return cachedId;
}

// Use the account code from another device, so a subscription works on both.
// The code works like a password: whoever has it shares the subscription.
export function setUserId(code) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) return false;
  cachedId = code;
  try { localStorage.setItem(ID_KEY, code); } catch { /* ignore */ }
  plan = null;
  if (configured && Purchases) Purchases.logIn({ appUserID: code }).catch(() => {});
  return true;
}

export const hasBackend = () => !!CONFIG.apiBase;

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(CONFIG.apiBase.replace(/\/$/, '') + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-User-Id': userId() },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.code = data.error || 'network';
    err.data = data;
    throw err;
  }
  return data;
}

// { premium, used, limit, maxScenes } or a demo-mode default.
let plan = null;
export async function getPlan({ refresh = false } = {}) {
  if (!hasBackend()) return { premium: false, used: 0, limit: Infinity, maxScenes: 5, demo: true };
  if (plan && !refresh) return plan;
  plan = await api('/api/me' + (refresh ? '?refresh=1' : ''));
  return plan;
}
export function updateUsage(usage) {
  if (plan && usage) plan = { ...plan, ...usage };
}

// ---------- purchases ----------
const Purchases = isNative ? window.Capacitor.registerPlugin('Purchases') : null;
let configured = false;

async function ensureConfigured() {
  if (!Purchases || configured) return !!Purchases;
  const apiKey = platform === 'ios' ? CONFIG.revenuecatIosKey : CONFIG.revenuecatAndroidKey;
  if (!apiKey) return false;
  await Purchases.configure({ apiKey, appUserID: userId() });
  configured = true;
  return true;
}

// What can be bought here. Native: the store's packages with localised prices.
// Web/desktop: a single checkout link.
export async function getOffers() {
  if (isNative) {
    if (!(await ensureConfigured())) return { kind: 'none' };
    const offerings = await Purchases.getOfferings();
    const pkgs = offerings?.current?.availablePackages || [];
    return { kind: 'store', packages: pkgs.map((p) => ({ id: p.identifier, price: p.product.priceString, title: p.product.title, raw: p })) };
  }
  return CONFIG.webPurchaseLink ? { kind: 'web' } : { kind: 'none' };
}

export async function buy(offer) {
  if (offer?.raw) {
    await Purchases.purchasePackage({ aPackage: offer.raw });
    return getPlan({ refresh: true });
  }
  const link = CONFIG.webPurchaseLink.replace(/\/$/, '') + '/' + encodeURIComponent(userId());
  window.open(link, '_blank', 'noopener');
  return null; // the user finishes in the browser, then taps "I've subscribed" / reopens the app
}

export async function restore() {
  if (await ensureConfigured()) await Purchases.restorePurchases();
  return getPlan({ refresh: true });
}

export function manageLink() {
  if (platform === 'android') return 'https://play.google.com/store/account/subscriptions';
  if (platform === 'ios') return 'https://apps.apple.com/account/subscriptions';
  return CONFIG.webManageLink || '';
}
