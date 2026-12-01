# Launch checklist

✅ = done in the code. ☐ = a step only you can do (it needs your accounts or money).

## Already done
- ✅ App for Android, iPhone/iPad, Windows, Mac, Linux and the web, from one codebase
- ✅ AI stories, AI dramas (episodes, cast, voices, subtitles), characters and chat
- ✅ Community feed: public stories and dramas, likes, sharing links, report, block creator, delete your own
- ✅ Accounts (email and Google), welcome survey, personalised feed, account deletion
- ✅ Privacy policy, terms, account-deletion and child-safety pages
- ✅ Store screenshots, feature graphic and listing text ([STORE_LISTING.md](STORE_LISTING.md))
- ✅ Automatic tests on every push: API (33 checks) and the app in a real browser on 5 screen sizes
- ✅ Daily limits and a global cap so the free AI quota can't run out mid-day

## 1. Turn on sign-in
- ✅ Firebase project `storyverse-c732e` connected (email/password and Google).
- ☐ Firebase → Authentication → Settings → **Authorized domains** → **Add domain**: `storyverse.kayaswork.workers.dev` (needed for "Continue with Google" on the website).
- ☐ Later: Microsoft and Apple sign-in ([ACCOUNTS.md](../ACCOUNTS.md), parts 2 and 3). Apple is required before the iPhone app.

## 2. Put the website live (automatic)
- ☐ Merge the pull request. The **Website** workflow publishes https://storyverse.kayaswork.workers.dev and checks it in a browser. The **API** workflow updates the server.

## 3. Google Play (about 2–3 weeks, mostly waiting)
- ☐ Create a Google Play developer account (one-time $25) at https://play.google.com/console. Identity verification takes a few days.
- ☐ Create the upload key and add the 4 signing secrets to GitHub ([RELEASING.md](../RELEASING.md), "Publish to Google Play", steps 2–3). The next Android run produces `storyverse-release-aab`.
- ☐ In Play Console: **Create app** → name "Storyverse: AI Stories & Drama", app, free.
- ☐ Fill **App content** and **Main store listing** from [STORE_LISTING.md](STORE_LISTING.md).
- ☐ Upload the `.aab` to **Testing → Closed testing**. **New personal developer accounts must run a closed test with at least 12 testers for 14 days** before they can publish to everyone. Invite friends by email; they install from the Play link and keep it installed.
- ☐ After 14 days: **Apply for production**, then roll out.

## 4. Money (can come after launch)
- ☐ **AdMob:** create the app and a rewarded ad unit, then send the IDs. Until then the ad button stays hidden; test ads never ship.
- ☐ **RevenueCat + Play subscription:** create `premium_monthly` in Play Console, connect RevenueCat, then send the public SDK key ([BACKEND_SETUP.md](../BACKEND_SETUP.md), part 4). Until then the Premium page says "coming soon".

## 5. iPhone (later)
- ☐ Apple Developer Program ($99 a year), a Mac or a cloud Mac, Sign in with Apple, then TestFlight. See [RELEASING.md](../RELEASING.md).

## 6. Launch week
- ☐ Watch the moderation queue: `curl -H "Authorization: Bearer $ADMIN_TOKEN" https://storyverse-api.kayaswork.workers.dev/api/admin/reports` (needs the `ADMIN_TOKEN` GitHub secret).
- ☐ Remove an item: `curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' -d '{"id":"s-…"}' https://storyverse-api.kayaswork.workers.dev/api/admin/remove`
- ☐ If the free AI quota runs low, lower `GLOBAL_FREE_DAILY_CAP` in `server/wrangler.toml`, or add billing to the Gemini project.
