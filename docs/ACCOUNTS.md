# Turning on accounts (Firebase)

Until these steps are done, Storyverse runs with **guest accounts**. The welcome screen offers "Continue without an account", and the survey and personalised feed still work, stored on the device. Spicy (18+) mode needs a real account.

It's free for this size of app. You only need a Google account.

## 1. Create the Firebase project (5 minutes)

1. Go to https://console.firebase.google.com and click **Create a project**. Name it `storyverse`. You can turn Google Analytics off.
2. In the left menu open **Build → Authentication**, then click **Get started**.
3. Open the **Sign-in method** tab and enable:
   - **Email/Password.** Turn on the first switch; leave "Email link" off.
   - **Google.** Choose your support email, then save.
4. Click the ⚙ gear → **Project settings**. Under **Your apps**, click the **</>** (Web) icon, name it `Storyverse web` and register it. You'll see a block like this:

   ```js
   const firebaseConfig = {
     apiKey: "AIza…",
     authDomain: "storyverse-xxxx.firebaseapp.com",
     projectId: "storyverse-xxxx",
     appId: "1:123…:web:abc…"
   };
   ```

5. **Send me those four values, or paste them yourself into `web/js/config.js` under `firebase`.** They aren't secret: every website that uses Firebase includes them. Also send the **projectId**, which goes into `server/wrangler.toml` as `FIREBASE_PROJECT_ID` so the server can check sign-ins.

## 2. Microsoft sign-in (optional, 10 minutes)

1. In Firebase **Sign-in method**, click **Add new provider → Microsoft**. Keep the page open; it shows a **redirect URL**.
2. Go to https://portal.azure.com and open **App registrations → New registration**.
   - Name: Storyverse.
   - Supported accounts: **Accounts in any organizational directory and personal Microsoft accounts**.
   - Redirect URI: **Web**, pasting Firebase's redirect URL.
3. Copy the **Application (client) ID**. Then go to **Certificates & secrets → New client secret** and copy the secret's **Value**.
4. Paste both into Firebase's Microsoft provider and save.

## 3. Apple sign-in (when you're ready for the App Store)

This needs the Apple Developer Program ($99 a year). In Apple's developer site:
1. Create a **Services ID** with "Sign in with Apple" enabled, using Firebase's redirect URL.
2. Create a **key** with Sign in with Apple enabled.
3. In Firebase, add the **Apple** provider with the Services ID, Team ID, key ID and key file.

Apple requires that iPhone apps offering Google or Microsoft sign-in also offer Sign in with Apple, so turn this on before submitting to the App Store.

## 4. Where sign-in works today

| | Email + password | Google / Microsoft / Apple |
| --- | --- | --- |
| Website | ✓ | ✓ (add the site's domain under Authentication → **Settings → Authorized domains**) |
| Desktop app | ✓ | Coming next |
| Android / iPhone apps | ✓ | Coming next: needs `google-services.json` and `GoogleService-Info.plist` from Firebase **Project settings → Your apps → Add app (Android / iOS)**. Send them when you're ready and I'll wire up native sign-in |

The "Continue with…" buttons only appear where they work.

## What happens on sign-up

1. Email accounts get a confirmation email. The app waits on "Confirm your email" until the link is clicked. Google, Apple and Microsoft accounts skip this.
2. Stories and characters made as a guest move into the new account automatically.
3. The welcome survey asks for:
   - top 5 categories
   - main language and extra languages (only those languages are shown)
   - romance preference
   - preferred character genders
   - birth year
4. Spicy (18+) can be switched on by adults with an account, in the survey or later under **Me**.
5. Preferences are saved to the account, so they follow you to other devices.
6. **Me → Delete account** removes the profile and frees the username (Apple requires this in-app option).

## Customise the emails

In Firebase, **Authentication → Templates** lets you change the sender name, the subject and the text of the confirmation and password-reset emails. You can set them per language.
