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

  // Where people manage or cancel a web subscription (RevenueCat customer portal link, optional).
  webManageLink: '',
};
