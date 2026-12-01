# Storyverse for developers

Everything technical lives here. The main [README](../README.md) is for people who just want to use the app.

## How it works

The app works in two modes:
- **Demo mode** (default): stories are assembled from templates on the device, with drawn, animated scenes. No accounts needed.
- **Live mode**: once the API in `server/` is deployed and its address is in `web/js/config.js`, stories are written by AI (Gemini), and each scene gets an AI picture (Cloudflare Workers AI) that plays with a slow zoom like a short clip, plus narration. Free users get 3 stories a day. **Premium** subscribers (monthly, through Google Play, the App Store or web checkout via RevenueCat) get more, longer stories and a stronger model. Setup: [BACKEND_SETUP.md](BACKEND_SETUP.md).

## Where it runs

| Platform | Status |
| --- | --- |
| Website | Works, including offline, and installs from Chrome or Edge |
| Windows, macOS, Linux | Electron desktop app. Installers are built by GitHub Actions and attached to each release |
| Android | Native project in `android/`. GitHub Actions builds a test APK, plus a signed Play Store bundle once the signing key is added |
| iPhone and iPad | Native project in `ios/`. GitHub Actions checks it compiles. App Store upload needs a Mac and an Apple Developer account |

Steps for each store: [RELEASING.md](RELEASING.md).

## Publishing a new version

1. Raise `version` in `package.json` (for example to `0.2.0`).
2. Either push a tag with the same number (`git tag v0.2.0`, then `git push origin v0.2.0`), or open **Actions → Desktop → Run workflow** and type the version (`0.2.0`) in the release box.
3. GitHub builds the installers and attaches them to a new release. The download links in the README always point to the newest release, because the file names stay the same.

## Run it locally

You need Node.js 22 or newer.

```bash
npm install
```

```bash
npm run desktop
```

That opens the desktop app. To run it as a website instead, use `npm run web` and open http://localhost:8000.

## Project layout

```
web/                 the app itself (shared by every platform)
  index.html         app shell
  css/styles.css     styles (logical properties, so RTL mirrors automatically)
  js/app.js          routing, views, story player
  js/i18n.js         language registry, translation loader, number/language-name formatting
  js/platform.js     differences between web, desktop and mobile (speech, back button, offline)
  js/providers.js    AI provider layer (demo generator now, backend API later)
  js/scene.js        procedural scene art and clip animation (placeholder for AI images/video)
  js/stories.js      sample Discover stories
  locales/*.json     one file per interface language
  sw.js, manifest.webmanifest   offline support and install
  privacy.html       draft privacy policy (required by the app stores)
  js/config.js       API address and public subscription keys (fill in after setup)
  js/account.js      install ID, plan and usage, subscriptions
server/              Storyverse API (Cloudflare Worker): AI text, pictures, voice, limits, premium
desktop/             Electron shell for Windows, macOS and Linux
android/             Android Studio project (Capacitor)
ios/                 Xcode project (Capacitor)
assets/              icon and splash source images
.github/workflows/   automatic builds for desktop, Android and iOS
docs/                product spec, AI pipeline, localization, releasing
```

## Docs

- [Product spec and roadmap](PRODUCT_SPEC.md)
- [AI pipeline: text, image, video and voice](AI_PIPELINE.md)
- [Adding and reviewing languages](LOCALIZATION.md)
- [Building and releasing: desktop, Google Play, App Store](RELEASING.md)
- [Turning on real AI and Premium subscriptions](BACKEND_SETUP.md)
- [Turning on accounts (Firebase)](ACCOUNTS.md)

## Protecting the main branch

`.github/rulesets/protect-main.json` is a ready-made GitHub ruleset for `main`:

- Changes reach `main` only through pull requests.
- The Android, iOS and desktop (Windows, Mac, Linux) builds must pass before merging.
- Comment threads must be resolved before merging.
- Force-pushes and deleting `main` are blocked.
- Repository admins can bypass these rules, but only when merging a pull request, for emergencies.

To turn it on: **Settings → Rules → Rulesets → New ruleset → Import a ruleset**, choose the file, then click **Create**.
