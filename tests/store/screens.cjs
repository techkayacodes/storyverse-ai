// Makes the app-store screenshots and the Play Store feature graphic from the real app.
//   node tests/store/screens.cjs
// Output: docs/launch/screenshots/{play,appstore}/*.png and docs/launch/feature-graphic.png
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../..');
const GEN = (() => { const src = fs.readFileSync(path.join(ROOT, 'web/js/samples-gen.js'), 'utf8'); return JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1)); })();
const byKey = (list, key, fallback) => list.find((x) => x.key === key)?.id || fallback;
const OUT = path.join(ROOT, 'docs/launch');
const PORT = 8767;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, 'web', p === '/' ? 'index.html' : p);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT);

// Google Play: 9:16 phone screenshots. App Store: 6.9" iPhone (1320x2868) and 13" iPad.
const SIZES = {
  play: { viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  appstore: { viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  ipad: { viewport: { width: 1032, height: 1376 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const SHOTS = [
  ['1-discover', '#/', async (p) => {}],
  ['2-drama', `#/drama/${byKey(GEN.dramas, 'd-en', 'drama-tidewater')}`, async (p) => { await p.click('[data-act=watch]'); await p.click('[data-act=voice]'); await p.click('.tap.next'); await p.click('[data-act=play]'); }],
  ['3-foryou', '#/foryou', async (p) => {}],
  ['4-story', `#/story/${byKey(GEN.stories, 'ja-1', 'tsuki')}`, async (p) => { await p.click('[data-act=translate]'); await p.click('.tap.next'); await p.click('[data-act=play]'); }],
  ['5-create-drama', '#/drama/new', async (p) => { await p.fill('textarea[name=prompt]', 'A bodyguard falls for the heiress he was hired to spy on'); }],
  ['6-characters', '#/explore?f=characters', async (p) => {}],
  ['7-mystery-drama', `#/drama/${byKey(GEN.dramas, 'd-ko', 'drama-cartas')}`, async (p) => { await p.click('[data-act=watch]'); await p.click('[data-act=voice]'); await p.click('[data-act=translate]'); await p.click('.tap.next'); await p.click('.tap.next'); await p.click('[data-act=play]'); }],
];

(async () => {
  const b = await chromium.launch();
  for (const [set, opts] of Object.entries(SIZES)) {
    const dir = path.join(OUT, 'screenshots', set);
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await b.newContext({ ...opts, locale: 'en-US', serviceWorkers: 'block' });
    await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "export const CONFIG = { apiBase: '', firebase: { apiKey: '' }, socialSignIn: [] };" }));
    await ctx.addInitScript(() => {
      localStorage.setItem('storyverse.onboarded', 'true');
      localStorage.setItem('storyverse.prefs', JSON.stringify({ categories: ['romance', 'mystery', 'fantasy'], languages: { main: 'en', extra: ['es', 'ko', 'ja', 'ar', 'pt', 'hi', 'sw'] }, romance: 'any', genders: [], birthYear: 1995 }));
    });
    const p = await ctx.newPage();
    for (const [name, hash, act] of SHOTS) {
      await p.goto(`http://localhost:${PORT}/${hash}`);
      await p.waitForTimeout(900);
      await act(p);
      await p.waitForTimeout(1200);
      await p.screenshot({ path: path.join(dir, `${name}.png`) });
    }
    await ctx.close();
    console.log('made', set);
  }

  // Feature graphic, 1024x500.
  const ctx = await b.newContext({ viewport: { width: 1024, height: 500 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.goto(`http://localhost:${PORT}/index.html`);
  await p.setContent(`<!doctype html><html><head><style>
    body{margin:0;width:1024px;height:500px;overflow:hidden;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;
      background:radial-gradient(circle at 78% 30%,#ff7ab6 0,transparent 42%),radial-gradient(circle at 20% 90%,#7c5cff 0,transparent 50%),#0f0b1e}
    .wrap{display:flex;align-items:center;height:100%;padding:0 64px;gap:48px}
    .logo{width:120px;height:120px;border-radius:30px;background:linear-gradient(135deg,#7c5cff,#ff7ab6);display:grid;place-items:center;font-size:72px;box-shadow:0 20px 60px rgba(0,0,0,.4)}
    h1{font-size:76px;margin:0;letter-spacing:-1px}
    p{font-size:30px;margin:12px 0 0;color:#efe8ff;max-width:640px;line-height:1.25}
    .tags{margin-top:22px;display:flex;gap:10px}.tags span{padding:8px 16px;border-radius:999px;background:rgba(255,255,255,.14);font-size:20px}
  </style></head><body><div class="wrap"><div class="logo">✦</div><div><h1>Storyverse</h1>
    <p>AI stories, dramas and characters, in your language.</p>
    <div class="tags"><span>🎬 AI Dramas</span><span>💬 Characters</span><span>🌐 20 languages</span></div></div></div></body></html>`);
  await p.screenshot({ path: path.join(OUT, 'feature-graphic.png') });
  await b.close();
  server.close();
  console.log('made feature graphic');
})();
