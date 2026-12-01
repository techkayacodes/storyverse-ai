// The user's install ID, plan (free or premium) and subscriptions.
//
// There are no sign-ins yet: each install gets a random ID. RevenueCat links purchases to the
// same ID, so the server can tell who is premium. Phones buy through Google Play / the App Store
// (required by both stores); the website and desktop app use RevenueCat's web checkout.
import { CONFIG } from './config.js';
import { isNative, platform } from './platform.js';
import { currentUser, idToken, onAuthChange } from './auth.js';

const ID_KEY = 'storyverse.uid';
let cachedId = null;

// The ID the server and RevenueCat know you by: your account when signed in, otherwise this
// install's random guest ID.
export function userId() {
  const u = currentUser();
  if (u) return 'fb-' + u.uid.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  return installId();
}

export function installId() {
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
  const token = currentUser() ? await idToken() : null;
  const res = await fetch(CONFIG.apiBase.replace(/\/$/, '') + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-User-Id': installId(), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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

// ---------- rewarded ads (phone apps) ----------
// Watching an ad to the end adds a story to today's allowance. Ads only exist in the
// Android and iOS apps: Google doesn't allow rewarded ads in websites or desktop apps.
const AdMob = isNative ? window.Capacitor.registerPlugin('AdMob') : null;
// Google's official test ad units, used until real ones are set in config.js.
const TEST_AD = { android: 'ca-app-pub-3940256099942544/5224354917', ios: 'ca-app-pub-3940256099942544/1712485313' };
let adsReady = null;

// Ads only appear once real ad units are set in config.js (or CONFIG.testAds is on, for testing),
// so a store build can never show Google's test ads to real people.
const adUnit = () => (platform === 'ios' ? CONFIG.admobRewardedIos : CONFIG.admobRewardedAndroid);
export const adsSupported = () => !!AdMob && hasBackend() && (!!adUnit() || CONFIG.testAds === true);

function initAds() {
  if (!adsReady) {
    adsReady = (async () => {
      await AdMob.initialize({});
      // Ask for consent where the law requires it (for example in the EU), using Google's form.
      try {
        const info = await AdMob.requestConsentInfo();
        if (info?.isConsentFormAvailable && info.status === 'REQUIRED') await AdMob.showConsentForm();
      } catch (err) { console.warn('consent form unavailable', err); }
    })().catch((err) => { adsReady = null; throw err; });
  }
  return adsReady;
}

// Shows one rewarded ad. Resolves with the new plan when a story was earned, or null if the
// ad was closed early. Throws if no ad could be loaded.
export async function watchAd() {
  await initAds();
  const before = await getPlan({ refresh: true });
  const configured = platform === 'ios' ? CONFIG.admobRewardedIos : CONFIG.admobRewardedAndroid;
  await AdMob.prepareRewardVideoAd({
    adId: configured || TEST_AD[platform] || TEST_AD.android,
    isTesting: !configured,
    ssv: { userId: userId(), customData: 'story' },
  });

  let dismissed;
  const closed = new Promise((resolve) => { dismissed = resolve; });
  const handle = await AdMob.addListener('onRewardedVideoAdDismissed', () => dismissed(null));
  let reward;
  try {
    // Resolves as soon as the reward is earned; "closed" wins if the user skips.
    reward = await Promise.race([AdMob.showRewardVideoAd(), closed]);
  } finally {
    handle?.remove?.();
  }
  if (!reward) return null;

  if ((before.ads?.mode || 'client') === 'client') {
    const { usage } = await api('/api/ads/claim', { method: 'POST', body: {} });
    updateUsage(usage);
    return getPlan();
  }
  // Server-side verification: Google tells our server directly; wait for it to arrive.
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const now = await getPlan({ refresh: true });
    if (now.limit > before.limit) return now;
  }
  return getPlan({ refresh: true });
}

// When someone signs in or out, forget the cached plan and tell RevenueCat who this is now.
onAuthChange(() => {
  plan = null;
  if (configured && Purchases) Purchases.logIn({ appUserID: userId() }).catch(() => {});
});
