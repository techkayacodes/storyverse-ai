// End-to-end test of the whole app in a real browser, against a local copy of the API in mock-AI
// mode (no keys needed). Two separate people use it, so sharing through the community feed is
// tested for real. Run from the repository root:
//   npm run test:e2e
// Screenshots land in tests/e2e/out/.
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');

const ROOT = path.resolve(__dirname, '../..');
// The app's sample content (real AI samples once made, else the hand-written ones).
const GEN = (() => { const src = fs.readFileSync(path.join(ROOT, 'web/js/samples-gen.js'), 'utf8'); return JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1)); })();
const SAMPLE_DRAMA = GEN.dramas[0]?.id || 'drama-tidewater';
const SAMPLE_DRAMA_2 = GEN.dramas[1]?.id || 'drama-cartas';
const SAMPLE_STORY = GEN.stories[0]?.id || 'europa';
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const API_PORT = 8798;
const WEB_PORT = 8766;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://localhost:${WEB_PORT}`;

// ---- the website, served from web/ ----
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const web = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, WEB).pathname);
  const file = path.join(ROOT, 'web', p === '/' ? 'index.html' : p);
  if (!file.startsWith(path.join(ROOT, 'web')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(WEB_PORT);

// ---- the API, in mock mode, with a test key standing in for Google's sign-in keys ----
let api;
let apiLog = '';
let signToken;
async function startApi() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'e2e', alg: 'RS256', use: 'sig' };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  signToken = async (uid, email) => {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'RS256', kid: 'e2e', typ: 'JWT' });
    const body = b64({ iss: 'https://securetoken.google.com/sv-e2e', aud: 'sv-e2e', sub: uid, iat: now, exp: now + 3600, email, email_verified: true, firebase: { sign_in_provider: 'password' } });
    const sig = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, Buffer.from(`${head}.${body}`))).toString('base64url');
    return `${head}.${body}.${sig}`;
  };
  const server = path.join(ROOT, 'server');
  fs.writeFileSync(path.join(server, 'wrangler.e2e.toml'), fs.readFileSync(path.join(server, 'wrangler.toml'), 'utf8').replace(/\[ai\]\s*binding = "AI"\s*/, ''));
  fs.rmSync(path.join(server, '.wrangler/e2e-state'), { recursive: true, force: true });
  api = spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.e2e.toml', '--port', String(API_PORT), '--ip', '127.0.0.1',
    '--var', 'MOCK_AI:1', '--var', 'MOCK_BILLING:1', '--var', 'FIREBASE_PROJECT_ID:sv-e2e', '--var', `FIREBASE_TEST_JWKS:${JSON.stringify({ keys: [jwk] })}`,
    '--persist-to', '.wrangler/e2e-state'], { cwd: server, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  api.stdout.on('data', (d) => { apiLog += d; });
  api.stderr.on('data', (d) => { apiLog += d; });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${API}/api/health`)).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('API did not start:\n' + apiLog);
}

// ---- browser helpers ----
let browser;
const pageErrors = [];
// A fake Firebase with the same functions the app uses; "signing in" gives a real test token.
function fakeFirebase(token, email) {
  return `let cbs=[]; let cur=null;
    const mk=()=>({ uid:'e2eUser', email:${JSON.stringify(email)}, emailVerified:true, providerData:[{providerId:'password'}], getIdToken: async()=>${JSON.stringify(token)}, reload: async()=>{} });
    const set=(u)=>{cur=u; cbs.forEach(f=>f(u));};
    export const browserLocalPersistence={}; export async function setPersistence(){}
    export function getAuth(){return {}}
    export function onAuthStateChanged(a,f){cbs.push(f); setTimeout(()=>f(cur),0); return ()=>{}}
    export async function createUserWithEmailAndPassword(){ const u=mk(); set(u); return {user:u}; }
    export async function signInWithEmailAndPassword(){ const u=mk(); set(u); return {user:u}; }
    export async function signInWithPopup(){ const u=mk(); set(u); return {user:u}; }
    export async function updateProfile(){} export async function sendEmailVerification(){} export async function sendPasswordResetEmail(){}
    export async function signOut(){ set(null); } export async function deleteUser(){ set(null); }
    export class GoogleAuthProvider{} export class OAuthProvider{ constructor(id){this.id=id} addScope(){} }`;
}

async function person(name, { device = 'Pixel 7', onboarded = true, account = null } = {}) {
  const ctx = await browser.newContext({ ...devices[device], serviceWorkers: 'block', locale: 'en-US' });
  const firebase = account ? `{ apiKey: 'e2e', authDomain: 'sv-e2e.firebaseapp.com', projectId: 'sv-e2e', appId: 'e2e' }` : `{ apiKey: '' }`;
  await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `export const CONFIG = { apiBase: '${API}', webPurchaseLink: '', firebase: ${firebase}, socialSignIn: ['google'] };` }));
  if (account) {
    const token = await signToken(account.uid, account.email);
    await ctx.route('https://www.gstatic.com/firebasejs/**/firebase-app.js', (r) => r.fulfill({ contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: 'export function initializeApp(c){return {c}}' }));
    await ctx.route('https://www.gstatic.com/firebasejs/**/firebase-auth.js', (r) => r.fulfill({ contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fakeFirebase(token, account.email) }));
  }
  if (onboarded) {
    await ctx.addInitScript(() => {
      if (!localStorage.getItem('storyverse.onboarded')) {
        localStorage.setItem('storyverse.onboarded', 'true');
        localStorage.setItem('storyverse.prefs', JSON.stringify({ categories: ['romance', 'mystery'], languages: { main: 'en', extra: ['es', 'ko'] }, romance: 'any', genders: [], birthYear: 1995 }));
      }
    });
  }
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_|Failed to load resource/.test(m.text())) pageErrors.push(`${name}: ${m.text()}`); });
  page.name = name;
  return page;
}

const shot = (page, label) => page.screenshot({ path: path.join(OUT, `${page.name}-${label}.png`) });
async function noSideScroll(page, label) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 1, `${page.name} ${label}: page scrolls sideways by ${over}px`);
}
const go = async (page, hash) => { await page.goto(`${WEB}/${hash}`); await page.waitForTimeout(600); };

let passed = 0;
async function test(name, fn) {
  const t0 = Date.now();
  await fn();
  passed++;
  console.log(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}

(async () => {
  try {
    await startApi();
    browser = await chromium.launch();
    console.log('Storyverse end-to-end tests');

    await test('first visit: welcome, survey, then a feed in the chosen languages', async () => {
      const p = await person('newcomer', { onboarded: false });
      await go(p, '#/');
      assert.equal(await p.evaluate(() => location.hash), '#/welcome');
      await shot(p, 'welcome');
      await p.click('[data-act=guest]');
      for (const c of ['romance', 'mystery', 'fantasy']) await p.click(`[data-cat=${c}]`);
      await p.click('[data-act=next]');
      await p.click('[data-extra=es]');
      await p.click('[data-act=next]');
      await p.click('[data-romance=mf]');
      await p.click('[data-act=next]');
      await p.fill('[data-act=year]', '1996');
      await p.click('[data-act=next]');
      await p.waitForTimeout(800);
      assert.equal(await p.evaluate(() => location.hash), '#/');
      const langs = await p.evaluate(() => [...new Set([...document.querySelectorAll('.card .badge:not(.drama-badge)')].map((b) => b.textContent))]);
      assert.ok(langs.every((l) => ['English', 'Español'].includes(l)), `only chosen languages, got ${langs}`);
      assert.ok(await p.locator('.drama-row .card').count() >= 1, 'sample dramas on Discover');
      await shot(p, 'discover');
      await noSideScroll(p, 'discover');
      await p.context().close();
    });

    let storyId;
    await test('make a story: it plays, and is shared to the community', async () => {
      const ana = await person('ana');
      await go(ana, '#/create');
      await ana.fill('textarea[name=prompt]', 'a lighthouse keeper who finds a message in a bottle');
      await ana.selectOption('select[name=lang]', 'es');
      await ana.click('button[type=submit]');
      await ana.waitForURL(/#\/story\/s-/, { timeout: 20000 });
      storyId = ana.url().split('/story/')[1];
      await ana.waitForTimeout(500);
      assert.ok((await ana.textContent('.caption-text')).length > 0);
      assert.ok(await ana.locator('[data-act=delete]').isVisible(), 'owner can delete');
      await shot(ana, 'story');
      await noSideScroll(ana, 'story');

      // Someone else, on another phone, sees it in their community feed.
      const ben = await person('ben', { device: 'iPhone SE' });
      await go(ben, '#/');
      await ben.waitForTimeout(1500);
      await go(ben, '#/explore?f=stories');
      assert.ok(await ben.locator(`.card[data-id="${storyId}"]`).count() === 1, 'ben sees ana\'s story');
      await ben.click(`.card[data-id="${storyId}"]`);
      await ben.waitForTimeout(500);
      assert.ok(await ben.locator('[data-act=report]').isVisible(), 'others can report');
      assert.equal(await ben.locator('[data-act=delete]').count(), 0, 'others cannot delete');
      await ben.click('[data-act=like]');
      await ben.waitForTimeout(500);
      assert.match(await ben.textContent('[data-act=like]'), /1/);
      await shot(ben, 'story-from-feed');
      // Blocking the creator hides their stories.
      ben.once('dialog', (d) => d.accept());
      await ben.click('[data-act=block]');
      await ben.waitForTimeout(400);
      await go(ben, '#/explore?f=stories');
      assert.equal(await ben.locator(`.card[data-id="${storyId}"]`).count(), 0, 'blocked creator hidden');
      await go(ben, '#/me');
      await ben.click('[data-act=unblock]');
      await go(ben, '#/explore?f=stories');
      assert.equal(await ben.locator(`.card[data-id="${storyId}"]`).count(), 1, 'unblocked again');
      await noSideScroll(ben, 'story');

      // A shared link opens the story directly.
      const cara = await person('cara', { device: 'Desktop Chrome' });
      await go(cara, `#/story/${storyId}`);
      await cara.waitForTimeout(800);
      assert.ok((await cara.textContent('.story-info h1')).length > 0, 'link opens the story');
      await cara.context().close();
      await ben.context().close();
      await ana.context().close();
    });

    let dramaId;
    await test('make an AI drama: subtitles with speakers, next episode, shared', async () => {
      const ana = await person('ana-drama');
      await go(ana, '#/drama/new');
      await shot(ana, 'drama-new');
      await noSideScroll(ana, 'drama form');
      const ttsCalls = [];
      ana.on('request', (r) => { if (r.url().includes('/api/tts/')) ttsCalls.push(r.url()); });
      await ana.fill('textarea[name=prompt]', 'a contract marriage between rival chefs');
      await ana.selectOption('select[name=lang]', 'ko');
      await ana.click('button[type=submit]');
      await ana.waitForURL(/#\/drama\/d-/, { timeout: 20000 });
      dramaId = ana.url().split('/drama/')[1].split('?')[0];
      await ana.waitForTimeout(800);
      assert.ok(await ana.locator('.intro-card .intro-person').count() >= 2, 'episode 1 introduces the cast');
      await shot(ana, 'drama-intro');
      await ana.click('[data-act=watch]');
      await ana.waitForTimeout(1500);
      assert.ok(ttsCalls.some((u) => u.includes('/e1-s0-l0')), 'drama lines use the human voice service');
      assert.ok((await ana.textContent('.subs .line')).length > 0, 'subtitle shown');
      assert.equal(await ana.locator('.episodes li').count(), 6, 'six planned episodes');
      assert.equal(await ana.locator('.episodes li.locked').count(), 5);
      await shot(ana, 'drama-player');
      await noSideScroll(ana, 'drama player');
      await ana.click('[data-act=next]');
      await ana.waitForFunction(() => document.querySelectorAll('.episodes li.locked').length === 4, null, { timeout: 20000 });
      assert.match(await ana.textContent('.ep-tag'), /EP 2/);

      const ben = await person('ben-drama', { device: 'iPhone SE' });
      await go(ben, `#/drama/${dramaId}`);
      await ben.waitForTimeout(1200);
      assert.equal(await ben.locator('.episodes li:not(.locked)').count(), 2, 'viewer sees both episodes');
      assert.equal(await ben.locator('[data-act=next]').count(), 0, 'only the owner makes episodes');
      await shot(ben, 'drama-viewer');
      await noSideScroll(ben, 'drama viewer');
      await ben.context().close();

      // The owner deletes it; it's gone for everyone.
      ana.once('dialog', (d) => d.accept());
      await ana.click('[data-act=delete]');
      await ana.waitForURL(/#\/me/);
      const r = await fetch(`${API}/api/dramas/${dramaId}`, { headers: { 'X-User-Id': 'someone-else-0000001' } });
      assert.equal(r.status, 404);
      await ana.context().close();
    });

    await test('Premium: film an episode; clips play with subtitles in step, then the next scene', async () => {
      const p = await person('film');
      await p.context().addInitScript(() => localStorage.setItem('storyverse.uid', 'premium-e2e-film-00001'));
      // The mock server's clip isn't a real video, so hand the browser a tiny one (3 seconds).
      await p.context().route('**/media/**/clip-*.mp4', (r) => r.fulfill({ contentType: 'video/webm', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(path.join(__dirname, 'clip.webm')) }));
      await go(p, '#/drama/new');
      await p.fill('textarea[name=prompt]', 'two strangers in a stuck elevator');
      await p.click('button[type=submit]');
      await p.waitForURL(/#\/drama\/d-/, { timeout: 20000 });
      await p.click('[data-act=film]');
      await p.waitForFunction(() => !document.querySelector('[data-act=film]') && /filmed/.test(document.querySelector('.owner-actions')?.textContent || ''), null, { timeout: 45000 });
      await p.click('[data-act=watch]');
      await p.waitForFunction(() => { const v = document.querySelector('.clip'); return !v.hidden && v.currentTime > 0.2; }, null, { timeout: 8000 });
      await shot(p, 'filmed-scene');
      const first = await p.textContent('.subs .line');
      await p.waitForFunction((x) => document.querySelector('.subs .line').textContent !== x, first, { timeout: 5000 });
      assert.ok(await p.evaluate(() => !document.querySelector('.clip').paused), 'same clip keeps playing while the subtitle changes');
      await p.waitForFunction(() => /1\.2/.test(document.querySelector('.subs .line').textContent), null, { timeout: 8000 });
      // Pause and resume in place.
      await p.click('[data-act=play]');
      assert.ok(await p.evaluate(() => document.querySelector('.clip').paused));
      await p.click('[data-act=play]');
      await p.waitForFunction(() => !document.querySelector('.clip').paused, null, { timeout: 3000 });
      await p.context().close();
    });

    await test('sample drama plays offline-style with character voices off', async () => {
      const p = await person('sample', { device: 'Desktop Chrome' });
      await go(p, `#/drama/${SAMPLE_DRAMA}`);
      await p.click('[data-act=watch]');
      await p.click('[data-act=voice]');
      const first = await p.textContent('.subs .line');
      await p.click('.tap.next');
      await p.waitForTimeout(200);
      assert.notEqual(await p.textContent('.subs .line'), first, 'tap moves to the next line');
      assert.ok(await p.locator('.subs .who').count() === 1);
      await shot(p, 'sample-drama');
      await p.context().close();
    });

    await test('accounts: sign up, survey, username, and Spicy only for adults', async () => {
      const p = await person('dee', { onboarded: false, account: { uid: 'e2eDee000000000000000001', email: 'dee@example.com' } });
      await go(p, '#/signup');
      await p.fill('input[name=username]', 'dee_writes');
      await p.fill('input[name=email]', 'dee@example.com');
      await p.fill('input[name=password]', 'correct-horse-battery');
      await p.click('button[type=submit]');
      await p.waitForURL(/#\/survey/, { timeout: 10000 });
      await p.click('[data-cat=romance]');
      await p.click('[data-act=next]');
      await p.click('[data-act=next]');
      await p.click('[data-act=next]');
      await p.fill('[data-act=year]', '1990');
      await p.waitForTimeout(200);
      await p.check('[data-act=spicy]');
      await p.click('[data-act=next]');
      await p.waitForTimeout(1200);
      const prof = await (await fetch(`${API}/api/profile`, { headers: { Authorization: `Bearer ${await signToken('e2eDee000000000000000001', 'dee@example.com')}` } })).json();
      assert.equal(prof.profile.username, 'dee_writes');
      assert.equal(prof.profile.prefs.spicy, true);
      // Profile: bio, link, socials, picture upload, public page.
      await go(p, '#/profile/edit');
      await p.fill('textarea[name=bio]', 'Midnight romances and cosy mysteries');
      await p.fill('input[name=link]', 'dee.example.com');
      await p.fill('input[name=tiktok]', '@dee.reads');
      await p.fill('input[name=instagram]', 'dee_ig');
      const png = path.join(OUT, 'avatar-src.png');
      await p.screenshot({ path: png, clip: { x: 0, y: 0, width: 200, height: 200 } });
      await p.setInputFiles('[data-act=upload]', png);
      await p.waitForFunction(() => document.querySelector('.avatar-now img'), null, { timeout: 10000 });
      await shot(p, 'profile-edit');
      await noSideScroll(p, 'profile edit');
      await p.click('#profile-form button[type=submit]');
      await p.waitForURL(/#\/me/);
      await p.waitForTimeout(400);
      assert.match(await p.textContent('.profile-head .bio'), /Midnight romances/);
      assert.equal(await p.getAttribute('.bio-link', 'href'), 'https://dee.example.com/');
      assert.equal(await p.locator('.profile-head a.social').count(), 2);
      assert.ok(await p.locator('.profile-head img.avatar-img').count() === 1, 'picture shows');
      await shot(p, 'me');
      const viewer = await person('viewer', { device: 'iPhone SE' });
      await go(viewer, '#/u/dee_writes');
      await viewer.waitForTimeout(800);
      assert.match(await viewer.textContent('.profile-head'), /dee_writes/);
      await shot(viewer, 'public-profile');
      await noSideScroll(viewer, 'public profile');
      await viewer.context().close();
      await go(p, '#/me');
      assert.ok(await p.locator('[data-act=delete]').count() === 1, 'account can be deleted in the app');
      await shot(p, 'me');
      await noSideScroll(p, 'me');
      await p.context().close();
    });

    await test('every main screen fits phones, tablets and desktops', async () => {
      for (const device of ['iPhone SE', 'Pixel 7', 'Galaxy S9+', 'iPad Mini', 'Desktop Chrome']) {
        const p = await person(`fit-${device.replace(/\W+/g, '')}`, { device });
        for (const hash of ['#/', '#/foryou', '#/explore', '#/create', '#/drama/new', '#/chats', '#/me', '#/premium', `#/drama/${SAMPLE_DRAMA_2}`, `#/story/${SAMPLE_STORY}`, '#/profile/edit']) {
          await go(p, hash);
          await noSideScroll(p, hash);
        }
        await go(p, '#/');
        await shot(p, 'home');
        await p.context().close();
      }
    });

    assert.deepEqual(pageErrors, [], 'no errors in the browser console');
    console.log(`\n${passed} passed. Screenshots: tests/e2e/out/`);
  } catch (err) {
    console.error('\nFAILED:', err.message);
    if (pageErrors.length) console.error('Browser errors:\n' + pageErrors.join('\n'));
    if (process.env.DEBUG) console.error(apiLog);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    web.close();
    if (api) try { process.kill(-api.pid); } catch { /* already stopped */ }
    fs.rmSync(path.join(ROOT, 'server/wrangler.e2e.toml'), { force: true });
  }
})();
