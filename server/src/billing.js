// Who is premium? RevenueCat tracks subscriptions bought through Google Play, the App Store
// and its web checkout, all under one user ID (the ID the app generates for each install).

const CACHE_MS = 10 * 60 * 1000;

// `fresh` skips the cache: the app asks for that right after a purchase.
export async function isPremium(env, userId, userState, { fresh = false } = {}) {
  if (env.MOCK_BILLING) return userId.startsWith('premium-');
  if (!env.REVENUECAT_SECRET_KEY) return false;

  if (!fresh) {
    const cached = await userState.getPremium(CACHE_MS);
    if (cached !== undefined) return cached;
  }

  let premium = false;
  try {
    const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${env.REVENUECAT_SECRET_KEY}` },
    });
    if (res.ok) {
      const data = await res.json();
      const ent = data.subscriber?.entitlements?.[env.PREMIUM_ENTITLEMENT];
      premium = !!ent && (!ent.expires_date || new Date(ent.expires_date).getTime() > Date.now());
    } else {
      console.warn('RevenueCat', res.status);
      return false; // don't cache errors
    }
  } catch (err) {
    console.warn('RevenueCat failed', err.message);
    return false;
  }
  await userState.setPremium(premium);
  return premium;
}
