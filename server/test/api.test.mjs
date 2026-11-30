// End-to-end test of the API with mock AI and mock billing (no keys needed).
// Starts `wrangler dev`, runs the checks, stops it.
//   npm test
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// The Workers AI binding always connects to Cloudflare, even in local dev. Mock mode never
// uses it, so the test runs from a copy of wrangler.toml without that binding.
writeFileSync('wrangler.test.toml', readFileSync('wrangler.toml', 'utf8').replace(/\[ai\]\s*binding = "AI"\s*/, ''));

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const free = 'freeuser-' + Math.random().toString(36).slice(2, 12);
const premium = 'premium-' + Math.random().toString(36).slice(2, 12);

const dev = spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.test.toml', '--port', String(PORT), '--ip', '127.0.0.1',
  '--var', 'MOCK_AI:1', '--var', 'MOCK_BILLING:1', '--var', 'FREE_DAILY_STORIES:2', '--var', 'STORIES_PER_AD:1', '--var', 'ADS_PER_DAY:5', '--var', 'PREMIUM_DAILY_STORIES:40', '--var', 'FREE_DAILY_PER_IP:10', '--persist-to', '.wrangler/test-state'],
  { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
let log = '';
dev.stdout.on('data', (d) => { log += d; });
dev.stderr.on('data', (d) => { log += d; });

// Reads the whole body up front so connections are always released, then hands back
// a Response-like object that still supports .json().
async function call(path, { user, body, method } = {}) {
  const res = await fetch(BASE + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(user ? { 'X-User-Id': user } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: async () => JSON.parse(text) };
}

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + '/api/health')).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start:\n' + log);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log('  ✓', name);
}

try {
  await waitForServer();

  await test('rejects requests without a user ID', async () => {
    assert.equal((await call('/api/me')).status, 400);
  });

  await test('free user plan', async () => {
    const me = await (await call('/api/me', { user: free })).json();
    assert.deepEqual(me, { premium: false, used: 0, limit: 2, maxScenes: 5, ads: { left: 5, perAd: 1, mode: 'client' } });
  });

  let story;
  await test('creates a story with a picture per scene', async () => {
    const res = await call('/api/stories', { user: free, body: { prompt: 'a brave snail', lang: 'es', genre: 'comedy', style: 'anime', scenes: 4 } });
    assert.equal(res.status, 200);
    const data = await res.json();
    story = data.story;
    assert.equal(story.scenes.length, 4);
    assert.equal(story.lang, 'es');
    assert.equal(story.owner, undefined, 'owner must not leak');
    assert.ok(story.scenes.every((s) => s.image?.startsWith(BASE + '/media/')));
    assert.equal(data.usage.used, 1);
  });

  await test('serves the pictures', async () => {
    const res = await fetch(story.scenes[0].image);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.ok((await res.arrayBuffer()).byteLength > 20);
  });

  await test('caps scenes at the plan maximum', async () => {
    const res = await call('/api/stories', { user: free, body: { prompt: 'x', lang: 'en', scenes: 50 } });
    assert.equal((await res.json()).story.scenes.length, 5);
  });

  await test('enforces the free daily limit', async () => {
    const res = await call('/api/stories', { user: free, body: { prompt: 'third', lang: 'en' } });
    assert.equal(res.status, 429);
    assert.equal((await res.json()).error, 'daily_limit');
  });

  await test('watching an ad adds a story', async () => {
    const claim = await call('/api/ads/claim', { user: free, body: {} });
    assert.equal(claim.status, 200);
    const { usage } = await claim.json();
    assert.equal(usage.limit, 3);
    assert.equal(usage.ads.left, 4);
    const res = await call('/api/stories', { user: free, body: { prompt: 'earned by an ad', lang: 'en' } });
    assert.equal(res.status, 200);
    assert.equal((await call('/api/stories', { user: free, body: { prompt: 'no more', lang: 'en' } })).status, 429);
  });

  await test('ads are capped per day', async () => {
    for (let i = 0; i < 4; i++) assert.equal((await call('/api/ads/claim', { user: free, body: {} })).status, 200);
    assert.equal((await call('/api/ads/claim', { user: free, body: {} })).status, 429);
  });

  await test('premium users have no ads', async () => {
    assert.equal((await call('/api/ads/claim', { user: premium, body: {} })).status, 400);
  });

  await test('the ad callback rejects unsigned requests', async () => {
    assert.equal((await call('/api/ads/ssv?user_id=' + free + '&transaction_id=1')).status, 400);
  });

  await test('owner can continue the story; others cannot', async () => {
    const other = await call(`/api/stories/${story.id}/continue`, { user: premium, body: {} });
    assert.equal(other.status, 403);
    const own = await call(`/api/stories/${story.id}/continue`, { user: 'someone-else-' + free, body: {} });
    assert.equal(own.status, 403);
  });

  await test('premium user gets the bigger plan', async () => {
    const me = await (await call('/api/me', { user: premium })).json();
    assert.equal(me.premium, true);
    assert.equal(me.limit, 40);
    const res = await call('/api/stories', { user: premium, body: { prompt: 'long tale', lang: 'ja', scenes: 8 } });
    const data = await res.json();
    assert.equal(data.story.scenes.length, 8);
    const next = await call(`/api/stories/${data.story.id}/continue`, { user: premium, body: {} });
    assert.equal(next.status, 200);
    assert.ok((await next.json()).scene.image);
  });

  await test('reports go to the moderation queue', async () => {
    assert.equal((await call(`/api/stories/${story.id}/report`, { user: premium, body: { reason: 'test' } })).status, 200);
    assert.equal((await call('/api/admin/reports')).status, 401);
  });

  await test('rejects bad input', async () => {
    assert.equal((await call('/api/stories', { user: premium, body: { prompt: '', lang: 'en' } })).status, 400);
    assert.equal((await call('/api/stories', { user: premium, body: { prompt: 'x', lang: 'xx' } })).status, 400);
    assert.equal((await call('/media/x/..%2F..%2Fetc')).status, 404);
  });

  console.log(`\n${passed} passed`);
} catch (err) {
  console.error('\nFAILED:', err.message);
  if (process.env.DEBUG) console.error(log);
  process.exitCode = 1;
} finally {
  // Stop wrangler and the workerd processes it started (they share a process group).
  try { process.kill(-dev.pid, 'SIGTERM'); } catch { dev.kill('SIGTERM'); }
  setTimeout(() => process.exit(process.exitCode || 0), 500);
}
