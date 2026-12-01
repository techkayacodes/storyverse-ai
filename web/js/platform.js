// Platform layer: the same web code runs in a browser, in the desktop app (Electron)
// and in the Android / iOS apps (Capacitor). Anything that differs between them lives here.

const cap = window.Capacitor;
export const isNative = !!cap?.isNativePlatform?.();
export const isDesktopApp = !!window.storyverseDesktop;
export const platform = isNative ? cap.getPlatform() : isDesktopApp ? 'desktop' : 'web';

// Text-to-speech. Android's WebView has no speechSynthesis, so native apps use the
// device's own voice engine through the @capacitor-community/text-to-speech plugin.
const nativeTts = isNative ? cap.registerPlugin('TextToSpeech') : null;

// Resolves when the line has been spoken (or straight away if there's no voice).
// `opts`: { pitch, rate, voice } where `voice` picks one of the device's voices for the language,
// so each character in a drama can sound different.
export async function speak(text, langTag, opts = {}) {
  stopSpeaking();
  const pitch = opts.pitch ?? 1;
  const rate = opts.rate ?? 1;
  if (nativeTts) {
    try { await nativeTts.speak({ text, lang: langTag, rate, pitch }); } catch (err) { console.warn('TTS unavailable for', langTag, err); }
    return;
  }
  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = langTag;
  u.pitch = pitch;
  u.rate = rate;
  const base = langTag.split('-')[0];
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(base));
  if (voices.length) u.voice = voices[(opts.voice || 0) % voices.length];
  await new Promise((resolve) => {
    u.onend = resolve;
    u.onerror = resolve;
    speechSynthesis.speak(u);
    // Some browsers never fire onend; don't wait forever.
    setTimeout(resolve, 2000 + text.length * 120);
  });
}

export function stopSpeaking() {
  if (nativeTts) nativeTts.stop().catch(() => {});
  else if (window.speechSynthesis) speechSynthesis.cancel();
}

// Offline support and "Install app" in Chrome/Edge. Only for the website: the desktop and
// mobile apps already ship their files inside the app.
export function registerServiceWorker() {
  if (platform !== 'web' || !('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed', err));
}

// Native-feeling touches for the phone apps: status bar colour, and the Android back
// button going back through the app's pages before leaving the app.
export function setupNativeShell() {
  if (!isNative) return;
  document.documentElement.classList.add('native', `native-${platform}`);
  const App = cap.registerPlugin('App');
  App.addListener('backButton', ({ canGoBack }) => {
    if (location.hash && location.hash !== '#/') history.back();
    else if (canGoBack) history.back();
    else App.exitApp();
  });
}
