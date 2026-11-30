# Building and releasing Storyverse

One codebase in `web/` runs everywhere:

| Platform | How | Where the project lives |
| --- | --- | --- |
| Website (installable from Chrome/Edge) | Static files plus a service worker | `web/` |
| Windows, macOS, Linux | Electron | `desktop/` |
| Android (Google Play) | Capacitor | `android/` |
| iPhone and iPad (App Store) | Capacitor | `ios/` |

After changing anything in `web/`, run `npx cap sync` so the Android and iOS projects get the new files. The GitHub Actions workflows do this for you.

The app ID is `com.techkayacodes.storyverse` (in `capacitor.config.json` and `package.json`). **It can't be changed after the first Play Store or App Store upload**, so change it now if you want a different one.

---

## Desktop

### Get the installers (no setup needed)

Every push builds them on GitHub. Open the repo's **Actions** tab, then the latest **Desktop** run, and download from **Artifacts**:

- `storyverse-desktop-Windows`: the `.exe` installer
- `storyverse-desktop-macOS`: the `.dmg`
- `storyverse-desktop-Linux`: the `.AppImage` and `.deb`

To publish a version, push a tag such as `v0.1.0`. The installers are then attached to a GitHub Release.

The installers aren't code-signed yet, so the system will warn the first time:
- **Windows:** "Windows protected your PC". Click **More info**, then **Run anyway**.
- **macOS:** right-click the app, choose **Open**, then **Open** again.

To remove the warnings you need a Windows code-signing certificate and an Apple Developer ID. Both plug into electron-builder through the `CSC_LINK` and `CSC_KEY_PASSWORD` secrets.

### Run or build it yourself

You need Node.js 22 or newer.

```bash
npm install
```

```bash
npm run desktop
```

```bash
npm run desktop:build
```

The installer for your system lands in `dist/`.

### The website version

```bash
npm run web
```

Open http://localhost:8000. In Chrome or Edge, the install icon in the address bar installs it as a desktop app.

---

## Android and Google Play

### Test on your phone

1. Open **Actions**, then the latest **Android** run, and download `storyverse-debug-apk`.
2. Copy the `.apk` to an Android phone, open it, and allow installing from that source when asked.

To work on it locally instead, install Android Studio, then run `npx cap sync android` and `npm run android:open`.

### Publish to Google Play

1. **Create a Google Play developer account** at https://play.google.com/console (one-time fee).
2. **Create an upload key** once and keep it safe. If you lose it, you have to ask Google to reset it.
   ```bash
   keytool -genkey -v -keystore storyverse-upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload
   ```
3. **Add four repository secrets** in GitHub: **Settings → Secrets and variables → Actions**:
   - `ANDROID_KEYSTORE_BASE64`: the output of `base64 -w0 storyverse-upload.jks` (on macOS: `base64 -i storyverse-upload.jks`)
   - `ANDROID_KEYSTORE_PASSWORD`
   - `ANDROID_KEY_ALIAS`: `upload`
   - `ANDROID_KEY_PASSWORD`
4. Push again. The Android run now also produces `storyverse-release-aab`, a signed `.aab` file. Its version code is the run number, so each build can be uploaded.
5. In Play Console, create the app, turn on **Play App Signing**, and upload the `.aab` to **Internal testing** first.
6. Fill in the store listing and policy forms. Play won't accept the app without them:
   - **Privacy policy URL.** Host `web/privacy.html` (for example with GitHub Pages) and fill in its contact email first.
   - **Data safety.** With the API turned on, declare: story text you type (sent to the server and AI providers, used for app functionality); an app-generated install ID; purchase history (through Google Play and RevenueCat). Also declare **Ads: yes** and the **Advertising ID** (used by Google AdMob for rewarded ads). `web/privacy.html` lists the same items. In **App content → Ads**, answer "Yes, my app contains ads".
   - **Subscriptions.** Create the `premium_monthly` subscription and connect RevenueCat; see [BACKEND_SETUP.md](BACKEND_SETUP.md), part 4.
   - **Content rating** questionnaire, and **target audience**.
   - **AI-generated content.** Play requires a way for users to report offensive AI output. The **Report** button on each story sends reports to the API's moderation queue. BACKEND_SETUP.md shows how to read it.

---

## iPhone, iPad and the App Store

The `ios/` project is ready, and the **iOS** workflow checks that it compiles on every push. Building for a real device or the App Store needs:

1. **A Mac with Xcode** (Apple only allows iOS builds on macOS). A cloud Mac also works.
2. **An Apple Developer Program membership** (yearly fee) at https://developer.apple.com/programs/.
3. On the Mac, run:
   ```bash
   npm install
   ```
   ```bash
   npx cap sync ios
   ```
   ```bash
   npm run ios:open
   ```
4. In Xcode, select the **App** target. Under **Signing & Capabilities**, choose your team. The bundle ID is `com.techkayacodes.storyverse`.
5. Choose **Product → Archive**, then **Distribute App** to send it to TestFlight and then the App Store.
6. In App Store Connect, add the privacy policy URL and the privacy "nutrition label", and say that the app uses AI-generated content.

Later, signing and uploading can be automated on the macOS GitHub runner with fastlane, using an App Store Connect API key stored as a secret.

---

## Icons and splash screens

The source art is in `assets/`. The same star is in `web/icons/icon.svg` and `desktop/build/icon.png`. After changing it, regenerate the Android and iOS sizes:

```bash
npm run mobile:icons
```
