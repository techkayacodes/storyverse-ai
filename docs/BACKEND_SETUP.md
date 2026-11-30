# Turning on real AI and subscriptions

The app works offline in demo mode until you do these steps. Parts 1–3 make stories real (free).
Part 4 adds paid Premium subscriptions. You can do part 4 later.

Everything here is done in web dashboards. You don't need to install anything.

## How it fits together

```
App (web, desktop, Android, iOS)
   │  sends the story idea + an anonymous install ID
   ▼
Storyverse API  (Cloudflare Worker, folder server/, free plan)
   ├─ story text ─────► Gemini API (free tier)        ← premium: a stronger model
   ├─ pictures ───────► Cloudflare Workers AI (free daily allowance)
   ├─ narration ──────► Premium, English: Workers AI (Aura 2). Others: the device's own voice
   └─ "is this user premium?" ─► RevenueCat (tracks Google Play, App Store and web subscriptions)
```

### Free plan vs Premium (change the numbers in `server/wrangler.toml`)

| | Free | Premium |
| --- | --- | --- |
| Stories per day | 50 (up to 100 with ads) | 200 |
| Scenes per story | up to 5 | up to 8 |
| Story writer | Gemini 3.5 Flash-Lite (free tier) | Gemini 3.5 Flash (paid key) or OpenAI, if you add those keys |
| Pictures | 4 render steps | 8 render steps (more detail) |

Two extra protections keep the free AI allowance from running out: at most 300 free stories a day across **all** users together (`GLOBAL_FREE_DAILY_CAP`) and 100 per IP address.

**Important:** each user may create 50–100 stories, but the free Gemini and Cloudflare allowances only cover a few hundred stories a day in total. That's what the global cap protects. Once it's reached, free users see "lots of people are creating stories, try again later" until midnight UTC. When you have more users, raise `GLOBAL_FREE_DAILY_CAP` after moving to paid plans: Cloudflare Workers Paid ($5 a month, plus usage) and a paid Gemini key. Premium revenue and ad revenue are meant to cover that. If a limit is hit, the app says so and points to Premium. Users are never charged a story when generation fails.

---

## Part 1: Get a free Gemini API key (2 minutes)

1. Go to https://aistudio.google.com and sign in with a Google account.
2. Click **Get API key**, then **Create API key**. Copy it.
3. Don't turn on billing for this project. That keeps it on the free tier.

On the free tier, Google may use what's sent to it to improve its products. The privacy page says so. Once you have paying users, consider using a paid key for everyone.

## Part 2: Create a free Cloudflare account (5 minutes)

1. Sign up at https://dash.cloudflare.com/sign-up.
2. Open **Workers & Pages** once. Cloudflare asks you to pick a free `workers.dev` subdomain (for example `kaya`). Your API will live at `https://storyverse-api.<subdomain>.workers.dev`.
3. Copy your **Account ID**. It's on the right of the Workers & Pages overview page.
4. Create an API token: click your profile icon, then **My Profile → API Tokens → Create Token**. Choose the **Edit Cloudflare Workers** template, then under **Permissions** click **+ Add more** and add **Account → Workers AI → Edit**. Create the token and copy it.

## Part 3: Deploy the API from GitHub (5 minutes)

1. In the GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret** and add:

   | Name | Value |
   | --- | --- |
   | `CLOUDFLARE_API_TOKEN` | the token from part 2 |
   | `CLOUDFLARE_ACCOUNT_ID` | the account ID from part 2 |
   | `GEMINI_API_KEY` | the key from part 1 |
   | `ADMIN_TOKEN` | any long random password; it's used to read user reports |

2. Go to **Actions → API → Run workflow**. It tests the server, then deploys it. Pushes to `main` redeploy automatically.
3. Open the finished run. Near the end of the **Deploy to Cloudflare** step there's a line like `https://storyverse-api.<subdomain>.workers.dev`. Check that `/api/health` on that address says `{"ok":true}`.
4. Put that address in `web/js/config.js` as `apiBase`, then commit. Or send it to me and I'll do it. The next app builds now make real stories.

**After the first real story, check:** that the text is in the right language, that each scene has a picture, and that Read aloud plays (device voice for free users, server voice for Premium English stories). If pictures are missing, the image model may need Cloudflare's paid plan. Its error appears in the Worker's logs (Cloudflare dashboard → Workers → storyverse-api → **Logs**). The app still works with its drawn art meanwhile. Model names are set in `server/wrangler.toml`, so new models need no code changes.

### Reviewing reports

Users can report stories (app stores require this for AI content). To see them:

```bash
curl -H "Authorization: Bearer YOUR_ADMIN_TOKEN" https://storyverse-api.<subdomain>.workers.dev/api/admin/reports
```

---

## Part 4: Premium subscriptions

Google and Apple require their own billing for in-app subscriptions. **RevenueCat** connects Google Play, the App Store and a web checkout (for the website and desktop app), and tells the API who is subscribed. It's free until about $2,500 a month in revenue.

### 4a. Create the subscription products

- **Google Play Console:** open your app, then **Monetize → Products → Subscriptions → Create subscription**. Use the product ID `premium_monthly` and add a monthly base plan with your price. The app must already be uploaded to a testing track; see RELEASING.md.
- **App Store Connect** (later, when iOS is ready): go to **Subscriptions**, create a group called "Premium", and add `premium_monthly`.

You choose the price in these consoles; it isn't in the code. The app shows the store's price in each user's own currency.

### 4b. Set up RevenueCat

1. Sign up at https://www.revenuecat.com and create a project called **Storyverse**.
2. **Add the apps:**
   - **Google Play:** package name `com.techkayacodes.storyverse`, plus a Google service account so RevenueCat can check purchases. RevenueCat's setup screen walks you through it.
   - **App Store** (later).
   - **Web Billing:** connect a Stripe account for website and desktop purchases.
3. Go to **Product catalog → Entitlements** and create one with the identifier **`premium`**. Attach the `premium_monthly` products to it.
4. Go to **Product catalog → Offerings**, make sure the **default** offering is current, and add a **Monthly** package with the products.
5. Under **Web → Web Purchase Links**, create a link for the default offering. The app adds the user's ID to the end of this link; check that matches the link format RevenueCat shows.

### 4c. Connect the keys

| Where | Key from RevenueCat (**Project settings → API keys**) |
| --- | --- |
| GitHub secret `REVENUECAT_SECRET_KEY` | the **secret** API key (`sk_…`); then run the API workflow again |
| `web/js/config.js` → `revenuecatAndroidKey` | the Google Play public SDK key (`goog_…`) |
| `web/js/config.js` → `revenuecatIosKey` | the App Store public SDK key (`appl_…`) |
| `web/js/config.js` → `webPurchaseLink` | the Web Purchase Link from 4b |

The public keys are safe to put in the app. The secret key must only be a GitHub secret.

### 4d. Optional: a better model for Premium users

Add either of these GitHub secrets, then run the API workflow again:
- `GEMINI_PREMIUM_API_KEY`: a key from a **separate** Google project with billing turned on. A separate project keeps free users on the free tier.
- `OPENAI_API_KEY`: also set `OPENAI_PREMIUM_MODEL` in `server/wrangler.toml` to a current OpenAI model name.

Without either, Premium users get the higher limits on the same free models.

### Testing purchases

- **Android:** add your Google account as a **license tester** (Play Console → **Settings → License testing**). Test purchases are then free and renew every few minutes.
- **Web:** use Stripe's test mode in RevenueCat Web Billing.
- After buying, the Premium screen should say "You're a Premium member" within a few seconds. On the web, return to the app tab or tap **I've subscribed, check again**.

### One subscription, several devices

There are no sign-ins yet. Each install has its own anonymous ID. To use Premium on a second device, open **Premium → Your account code** on the first device and enter that code on the second. Accounts with email or Google sign-in are a natural next step.

---

## Part 5: Rewarded ads (extra free stories, phone apps)

Free users get 50 stories a day. In the Android and iOS apps each short ad earns **5 more stories**, up to **10 ads a day** (100 stories in total). Change these numbers in `server/wrangler.toml`: `FREE_DAILY_STORIES`, `STORIES_PER_AD`, `ADS_PER_DAY`. Ads only appear in the phone apps, because Google doesn't allow rewarded ads in websites or desktop apps. Premium users never see ads.

Until you finish these steps, the apps show **Google's test ads**. They work for trying the feature but earn nothing.

1. Sign up at https://admob.google.com with your Google account.
2. **Apps → Add app → Android.** If the app isn't on Google Play yet, choose "No" for "Is the app listed?" and name it Storyverse. Copy the **App ID** (`ca-app-pub-…~…`).
3. In that app, go to **Ad units → Add ad unit → Rewarded**:
   - Name: "Extra story". Reward: amount **5**, item **story**.
   - Under **Server-side verification**, turn it on and set the callback URL to
     `https://storyverse-api.kayaswork.workers.dev/api/ads/ssv`
   - Copy the **ad unit ID** (`ca-app-pub-…/…`).
4. Repeat 2–3 for **iOS** when you're ready for the App Store.
5. Put the IDs in the app (or send them to me and I'll do it; they aren't secret):
   - App IDs: replace Google's test IDs in `android/app/src/main/AndroidManifest.xml` (`com.google.android.gms.ads.APPLICATION_ID`) and `ios/App/App/Info.plist` (`GADApplicationIdentifier`).
   - Ad unit IDs: `admobRewardedAndroid` and `admobRewardedIos` in `web/js/config.js`.
6. In `server/wrangler.toml`, set `AD_REWARD_MODE = "ssv"` and redeploy (**Actions → API → Run workflow**). From then on, Google tells the server directly when an ad was watched, so rewards can't be faked.
7. **Privacy:** in AdMob, open **Privacy & messaging** and create a **GDPR** message (and a US states message if offered). The app shows Google's consent form automatically where it's required.
8. In AdMob, **link the app to Google Play** once it's published, so ads can be served at full scale.

New AdMob apps often show few ads for the first days, until Google reviews the app. That's normal.

---

## What it costs

| Item | Cost |
| --- | --- |
| Cloudflare Workers, Workers AI daily allowance, storage | Free plan |
| Gemini free tier | Free, with daily limits Google sets per project (see AI Studio) |
| RevenueCat | Free until about $2,500 a month in revenue, then a small percentage |
| Google Play / App Store | They keep a share of each subscription (15% for most small developers) |
| Stripe (web purchases) | Per-transaction fees |
| Optional Premium AI keys | Pay per use; a story is a fraction of a cent of text |
| AdMob | Free. Google pays *you* for ads watched |
