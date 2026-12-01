// App settings. Fill these in once (see docs/BACKEND_SETUP.md). They are public values:
// API keys that must stay secret live on the server, never here.
export const CONFIG = {
  // Address of the Storyverse API after you deploy it, e.g.
  // 'https://storyverse-api.your-name.workers.dev'. Leave empty for offline demo mode.
  apiBase: 'https://storyverse-api.kayaswork.workers.dev',

  // RevenueCat *public* SDK keys (Project settings > API keys in RevenueCat).
  revenuecatAndroidKey: '',   // starts with goog_
  revenuecatIosKey: '',       // starts with appl_

  // RevenueCat Web Purchase Link, used by the website and the desktop app.
  // The app adds the user's ID to the end of this link.
  webPurchaseLink: '',

  // AdMob rewarded ad unit IDs (phone apps only). Leave empty to show Google's test ads.
  // The AdMob *app* IDs go in android/app/src/main/AndroidManifest.xml and ios/App/App/Info.plist.
  admobRewardedAndroid: '',   // ca-app-pub-xxxxxxxxxxxxxxxx/yyyyyyyyyy
  admobRewardedIos: '',
  // Show Google's test ads while the IDs above are empty (for trying the ad flow on a test phone).
  // Keep false for store builds: with no real IDs, the ad button is simply hidden.
  testAds: false,

  // Firebase project settings for accounts (Firebase console > Project settings > Your apps >
  // Web app > SDK setup and configuration). These are public values, not secrets.
  // Leave apiKey empty to run with guest accounts only.
  firebase: {
    apiKey: 'AIzaSyDX6QXk6ZGxx50QBVStYf7cuzBdlaU1P2I',
    authDomain: 'storyverse-c732e.firebaseapp.com',
    projectId: 'storyverse-c732e',
    appId: '1:807581963618:web:23535768d509a6e8bac83b',
  },
  // Which "Continue with…" buttons to show (each must be enabled in Firebase > Authentication).
  // Add 'microsoft' and 'apple' once they're set up (docs/ACCOUNTS.md, parts 2 and 3).
  socialSignIn: ['google'],

  // Where people manage or cancel a web subscription (RevenueCat customer portal link, optional).
  webManageLink: '',
};
