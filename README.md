# Storyverse

AI-powered multilingual story app. Write an idea in your own language and get a short illustrated story. Each scene has a picture, a short video clip, captions and narration.

The app works in two modes:
- **Demo mode** (default): stories are assembled from templates on the device, with drawn, animated scenes. No accounts needed.
- **Live mode**: once the API in `server/` is deployed and its address is in `web/js/config.js`, stories are written by AI (Gemini), and each scene gets an AI picture (Cloudflare Workers AI) that plays with a slow zoom like a short clip, plus narration. Free users get 3 stories a day; **Premium** subscribers (monthly, through Google Play, the App Store or web checkout via RevenueCat) get more, longer stories and a stronger model. Setup: [docs/BACKEND_SETUP.md](docs/BACKEND_SETUP.md).

## What's in it

- **Discover feed.** Community stories written in their own languages (Spanish, Japanese, Arabic, Hindi, English, Portuguese, Swahili, Korean). Cards play a short looping clip on hover. Filter by "All languages" or "In my language".
- **Create flow.** Prompt, story language, length (3 or 5 scenes), genre and art style, with live style previews.
- **Story player.** Vertical 9:16 clips, one per scene, with progress segments, tap to go back or forward, captions, an English translation toggle, and read-aloud in the story's language (browser speech).
- **Continue the story.** Adds a new scene to your own stories.
- **20 interface languages.** English, Chinese, Hindi, Spanish, French, Arabic, Bengali, Portuguese, Russian, Urdu, Indonesian, German, Japanese, Swahili, Turkish, Korean, Vietnamese, Italian, Filipino and Persian. Right-to-left layout works for Arabic, Urdu and Persian. The app picks your browser's language automatically.
- **My stories.** Saved in your browser until accounts exist.

## Where it runs

| Platform | Status |
| --- | --- |
| Website | Works, including offline, and installs from Chrome or Edge |
| Windows, macOS, Linux | Desktop app built with Electron. Installers are built by GitHub Actions |
| Android | Native project in `android/`. GitHub Actions builds a test APK, plus a signed Play Store bundle once the signing key is added |
| iPhone and iPad | Native project in `ios/`. GitHub Actions checks it compiles. App Store upload needs a Mac and an Apple Developer account |

**Full steps for each store: [docs/RELEASING.md](docs/RELEASING.md).**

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

- [Product spec and roadmap](docs/PRODUCT_SPEC.md)
- [AI pipeline: text, image, video and voice](docs/AI_PIPELINE.md)
- [Adding and reviewing languages](docs/LOCALIZATION.md)
- [Building and releasing: desktop, Google Play, App Store](docs/RELEASING.md)
- [Turning on real AI and Premium subscriptions](docs/BACKEND_SETUP.md)
