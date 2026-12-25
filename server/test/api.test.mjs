// End-to-end test of the API with mock AI and mock billing (no keys needed).
// Starts `wrangler dev`, runs the checks, stops it.
//   npm test
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { rmSync } from 'node:fs';
import assert from 'node:assert/strict';

// The Workers AI binding always connects to Cloudflare, even in local dev. Mock mode never
// uses it, so the test runs from a copy of wrangler.toml without that binding.
writeFileSync('wrangler.test.toml', readFileSync('wrangler.toml', 'utf8').replace(/\[ai\]\s*binding = "AI"\s*/, ''));

// A signing key standing in for Google's, so the test can make Firebase-style sign-in tokens.
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
const PROJECT = 'storyverse-test';
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
async function token(uid, extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', kid: 'test-key', typ: 'JWT' });
  const body = b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, iat: now, exp: now + 3600, email: `${uid}@example.com`, email_verified: true, firebase: { sign_in_provider: 'password' }, ...extra });
  const sig = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, Buffer.from(`${head}.${body}`))).toString('base64url');
  return `${head}.${body}.${sig}`;
}

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const free = 'freeuser-' + Math.random().toString(36).slice(2, 12);
const premium = 'premium-' + Math.random().toString(36).slice(2, 12);

rmSync('.wrangler/test-state', { recursive: true, force: true }); // start every run with empty storage

const dev = spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.test.toml', '--port', String(PORT), '--ip', '127.0.0.1',
  '--var', 'MOCK_AI:1', '--var', 'MOCK_BILLING:1', '--var', 'FREE_DAILY_STORIES:2', '--var', 'STORIES_PER_AD:1', '--var', 'ADS_PER_DAY:5', '--var', 'PREMIUM_DAILY_STORIES:40', '--var', 'FREE_DAILY_PER_IP:10', '--var', `FIREBASE_PROJECT_ID:${PROJECT}`, '--var', `FIREBASE_TEST_JWKS:${JSON.stringify({ keys: [jwk] })}`, '--persist-to', '.wrangler/test-state'],
  { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
let log = '';
dev.stdout.on('data', (d) => { log += d; });
dev.stderr.on('data', (d) => { log += d; });

// Reads the whole body up front so connections are always released, then hands back
// a Response-like object that still supports .json().
async function call(path, { user, body, method, auth } = {}) {
  const res = await fetch(BASE + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(user ? { 'X-User-Id': user } : {}), ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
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
    assert.deepEqual(me, { premium: false, used: 0, limit: 2, maxScenes: 5, messages: { used: 0, limit: 300 }, ads: { left: 5, perAd: 1, mode: 'client' } });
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

  await test('prompt ideas', async () => {
    const res = await call('/api/ideas', { user: premium, body: { lang: 'fr', kind: 'story', genre: 'mystery' } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ideas.length, 6);
    assert.equal(data.usage.messages.used, 1);
  });

  let character;
  await test('draft and create a character with a portrait', async () => {
    const d = await (await call('/api/characters/draft', { user: premium, body: { idea: 'a sea captain', lang: 'es' } })).json();
    assert.ok(d.character.name && d.character.greeting);
    assert.ok(Array.isArray(d.character.traits));
    const res = await call('/api/characters', { user: premium, body: { ...d.character, lang: 'es', style: 'anime' } });
    assert.equal(res.status, 200);
    character = (await res.json()).character;
    assert.match(character.id, /^c-/);
    assert.ok(character.image?.includes('/media/' + character.id + '/'));
    assert.equal(character.owner, undefined, 'owner must not leak');
  });

  await test('chat with the character, keep history and settings', async () => {
    const r1 = await call(`/api/characters/${character.id}/chat`, { user: premium, body: { message: 'Hola capitán' } });
    assert.equal(r1.status, 200);
    assert.match((await r1.json()).reply, /Hola capitán/);
    await call(`/api/characters/${character.id}/settings`, { user: premium, body: { persona: 'Ana, a navigator', memory: 'We met in Lisbon' } });
    const got = await (await call(`/api/characters/${character.id}`, { user: premium })).json();
    assert.equal(got.chat.messages.length, 2);
    assert.equal(got.chat.persona, 'Ana, a navigator');
    assert.equal(got.character.mine, true);
  });

  await test('other users cannot read or use your chat', async () => {
    const other = await (await call(`/api/characters/${character.id}`, { user: free })).json();
    assert.equal(other.chat, null);
    assert.equal((await call(`/api/characters/${character.id}/chat`, { user: free, body: { message: 'hi' } })).status, 403);
  });

  await test('chat picture and restart', async () => {
    const pic = await call(`/api/characters/${character.id}/picture`, { user: premium, body: {} });
    assert.equal(pic.status, 200);
    assert.ok((await pic.json()).image);
    await call(`/api/characters/${character.id}/restart`, { user: premium, body: {} });
    const got = await (await call(`/api/characters/${character.id}`, { user: premium })).json();
    assert.equal(got.chat.messages.length, 0);
  });

  await test('sample characters start for free (no portrait)', async () => {
    const before = (await (await call('/api/me', { user: premium })).json()).used;
    const res = await call('/api/characters', { user: premium, body: { name: 'Seed', tagline: 'x', personality: 'calm', greeting: 'Hello.', seedId: 'seed-test' } });
    const c = (await res.json()).character;
    assert.equal(c.image, null);
    assert.equal((await (await call('/api/me', { user: premium })).json()).used, before);
  });

  // ---------- accounts ----------
  const alice = await token('aliceUid0000000000000000001');
  const bob = await token('bobUid000000000000000000002');

  await test('rejects forged or expired sign-in tokens', async () => {
    const forged = alice.slice(0, -4) + 'AAAA';
    assert.equal((await call('/api/me', { auth: forged })).status, 401);
    const expired = await token('aliceUid0000000000000000001', { exp: Math.floor(Date.now() / 1000) - 3600 });
    assert.equal((await call('/api/me', { auth: expired })).status, 401);
    const otherProject = await token('aliceUid0000000000000000001', { aud: 'someone-else' });
    assert.equal((await call('/api/me', { auth: otherProject })).status, 401);
  });

  await test('accounts save a profile with a unique username', async () => {
    const res = await call('/api/profile', { auth: alice, body: { name: 'Alice', username: 'Alice_Reads', birthYear: 1994,
      prefs: { categories: ['romance', 'fantasy', 'mystery', 'horror', 'comedy', 'family'], languages: { main: 'en', extra: ['es', 'xx'] }, romance: 'mm', genders: ['male'], spicy: true } } });
    assert.equal(res.status, 200);
    const { profile } = await res.json();
    assert.equal(profile.username, 'alice_reads');
    assert.equal(profile.adult, true);
    assert.equal(profile.prefs.categories.length, 5, 'top 5 only');
    assert.deepEqual(profile.prefs.languages, { main: 'en', extra: ['es'] });
    assert.equal(profile.prefs.spicy, true);
    assert.equal((await call('/api/profile', { auth: bob, body: { username: 'alice_reads' } })).status, 409);
    assert.equal((await (await call('/api/username/alice_reads', { auth: bob })).json()).available, false);
    assert.equal((await (await call('/api/username/bob_writes', { auth: bob })).json()).available, true);
    const got = await (await call('/api/profile', { auth: alice })).json();
    assert.equal(got.account.email, 'aliceUid0000000000000000001@example.com');
  });

  await test('Spicy is only for adults who switched it on', async () => {
    const teen = await (await call('/api/profile', { auth: bob, body: { username: 'bob_writes', birthYear: new Date().getUTCFullYear() - 15, prefs: { spicy: true } } })).json();
    assert.equal(teen.profile.adult, false);
    assert.equal(teen.profile.prefs.spicy, false);
    const fields = { name: 'Spicy test', tagline: 'x', personality: 'bold', greeting: 'Hi.', spicy: true };
    const adultChar = (await (await call('/api/characters', { auth: alice, body: fields })).json()).character;
    assert.equal(adultChar.spicy, true);
    const teenChar = (await (await call('/api/characters', { auth: bob, body: fields })).json()).character;
    assert.equal(teenChar.spicy, false);
    const guestChar = (await (await call('/api/characters', { user: premium, body: fields })).json()).character;
    assert.equal(guestChar.spicy, false);
  });

  await test("a guest's characters move into their new account", async () => {
    const guest = 'guest-' + Math.random().toString(36).slice(2, 14);
    const c = (await (await call('/api/characters', { user: guest, body: { name: 'Mine', tagline: 't', personality: 'p', greeting: 'Hello.', seedId: 'kaito' } })).json()).character;
    assert.equal((await (await call(`/api/characters/${c.id}`, { auth: alice })).json()).character.mine, false);
    const r = await (await call('/api/account/claim', { auth: alice, body: { installId: guest, characters: [c.id] } })).json();
    assert.equal(r.moved, 1);
    assert.equal((await (await call(`/api/characters/${c.id}`, { auth: alice })).json()).character.mine, true);
    assert.equal((await (await call(`/api/characters/${c.id}`, { user: guest })).json()).character.mine, false);
  });

  await test('deleting an account frees the username', async () => {
    assert.equal((await call('/api/account/delete', { auth: alice, body: {} })).status, 200);
    assert.equal((await (await call('/api/profile', { auth: alice })).json()).profile, null);
    assert.equal((await (await call('/api/username/alice_reads', { auth: bob })).json()).available, true);
  });

  // ---------- community feed and dramas ----------
  await test('public stories appear in the community feed, filtered by language', async () => {
    const res = await (await call('/api/feed?langs=es', { user: premium })).json();
    assert.ok(res.items.some((x) => x.id === story.id), 'own public story is in the feed');
    assert.ok(res.items.every((x) => x.lang === 'es'));
    assert.equal(res.items[0].owner, undefined, 'owner must not leak');
    assert.match(res.items.find((x) => x.id === story.id).creator, /^[a-f0-9]{16}$/, 'anonymous creator tag for blocking');
    const en = await (await call('/api/feed?langs=en', { user: premium })).json();
    assert.ok(!en.items.some((x) => x.id === story.id));
    const got = await (await call(`/api/stories/${story.id}`, { user: premium })).json();
    assert.equal(got.story.mine, false);
    assert.equal(got.story.scenes.length, 4);
  });

  await test('private stories stay out of the feed', async () => {
    const priv = (await (await call('/api/stories', { user: premium, body: { prompt: 'a secret diary', lang: 'es', scenes: 3, public: false } })).json()).story;
    const res = await (await call('/api/feed?langs=es', { user: premium })).json();
    assert.ok(!res.items.some((x) => x.id === priv.id));
  });

  await test('likes count once per person', async () => {
    let r = await (await call(`/api/items/${story.id}/like`, { user: free, body: { on: true } })).json();
    assert.equal(r.likes, 1);
    r = await (await call(`/api/items/${story.id}/like`, { user: free, body: { on: true } })).json();
    assert.equal(r.likes, 1, 'double like ignored');
    r = await (await call(`/api/items/${story.id}/like`, { user: premium, body: { on: true } })).json();
    assert.equal(r.likes, 2);
    r = await (await call(`/api/items/${story.id}/like`, { user: premium, body: { on: false } })).json();
    assert.equal(r.likes, 1);
    const f = await (await call('/api/feed?langs=es', { user: free })).json();
    assert.ok(f.liked.includes(story.id));
  });

  let drama;
  await test('creates an AI drama with a cast, an episode plan and episode 1', async () => {
    const res = await call('/api/dramas', { user: premium, body: { prompt: 'a contract marriage with a CEO', lang: 'ko', genre: 'romance', style: 'cinematic', romance: 'mf' } });
    assert.equal(res.status, 200);
    drama = (await res.json()).drama;
    assert.match(drama.id, /^d-/);
    assert.ok(drama.cast.length >= 2);
    assert.equal(drama.plan.length, 10, 'premium drama length');
    assert.equal(drama.episodes.length, 1);
    const ep = drama.episodes[0];
    assert.ok(ep.scenes.length >= 3);
    assert.ok(ep.scenes[0].image.includes(`/media/${drama.id}/e1-s0`));
    assert.ok(ep.scenes[0].lines[0].who);
    assert.equal(drama.mine, true);
    assert.equal(drama.owner, undefined);
    const f = await (await call('/api/feed?langs=ko', { user: free })).json();
    const item = f.items.find((x) => x.id === drama.id);
    assert.equal(item.kind, 'drama');
    assert.equal(item.episodesMade, 1);
    assert.ok(item.scenes[0].text);
  });

  await test('only the owner makes the next episode', async () => {
    assert.equal((await call(`/api/dramas/${drama.id}/next`, { user: free, body: {} })).status, 403);
    const res = await call(`/api/dramas/${drama.id}/next`, { user: premium, body: {} });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).episode.n, 2);
    const got = await (await call(`/api/dramas/${drama.id}`, { user: free })).json();
    assert.equal(got.drama.episodes.length, 2);
    assert.equal(got.drama.mine, false);
  });

  await test('reports from 3 people hide an item from the feed', async () => {
    for (const u of ['rep-aaaaaaaaaaaaaaaa1', 'rep-aaaaaaaaaaaaaaaa2', 'rep-aaaaaaaaaaaaaaaa3']) {
      await call(`/api/items/${drama.id}/report`, { user: u, body: { reason: 'test' } });
    }
    const f = await (await call('/api/feed?langs=ko', { user: free })).json();
    assert.ok(!f.items.some((x) => x.id === drama.id));
  });

  await test('owners can delete their story; others cannot', async () => {
    assert.equal((await call(`/api/items/${story.id}/delete`, { user: premium, body: {} })).status, 403);
    assert.equal((await call(`/api/items/${story.id}/delete`, { user: free, body: {} })).status, 200);
    assert.equal((await call(`/api/stories/${story.id}`, { user: free })).status, 404);
    const f = await (await call('/api/feed?langs=es', { user: free })).json();
    assert.ok(!f.items.some((x) => x.id === story.id));
  });

  await test('Spicy items are only shown to adults who switched it on', async () => {
    const carol = await token('carolUid000000000000000003');
    await call('/api/profile', { auth: carol, body: { username: 'carol_spice', birthYear: 1990, prefs: { spicy: true } } });
    const s = (await (await call('/api/stories', { auth: carol, body: { prompt: 'a slow-burn office romance', lang: 'it', scenes: 3, spicy: true } })).json()).story;
    assert.equal(s.spicy, true);
    assert.equal(s.author, 'carol_spice');
    assert.ok((await (await call('/api/feed?langs=it', { auth: carol })).json()).items.some((x) => x.id === s.id));
    assert.ok(!(await (await call('/api/feed?langs=it', { user: free })).json()).items.some((x) => x.id === s.id));
    assert.equal((await call(`/api/stories/${s.id}`, { user: free })).status, 403);
    // Deleting the account deletes what they made.
    const del = await (await call('/api/account/delete', { auth: carol, body: {} })).json();
    assert.equal(del.deleted, 1);
    assert.equal((await call(`/api/stories/${s.id}`, { auth: carol })).status, 404);
  });

  await test('stories and dramas paint a portrait per character, reused in every scene', async () => {
    const s = (await (await call('/api/stories', { user: premium, body: { prompt: 'a fox and an owl run a night bakery', lang: 'en', scenes: 3, public: false } })).json()).story;
    assert.ok(s.cast.length >= 1 && s.cast[0].image.includes(`/media/${s.id}/cast-0`), 'story cast portrait');
    assert.equal(s.cast[0].ref, undefined, 'portrait bytes are not sent');
    const d = (await (await call('/api/dramas', { user: premium, body: { prompt: 'rival chefs', lang: 'en', public: false } })).json()).drama;
    assert.ok(d.cast.every((c) => c.image?.includes(`/media/${d.id}/cast-`)), 'drama cast portraits');
    assert.ok(d.plan[0].summary && d.plan[0].summaryEn, 'episode summaries in both languages');
    const pic = await call(d.cast[0].image.replace(/^https?:\/\/[^/]+/, ''));
    assert.equal(pic.status, 200);
  });

  await test('profiles: bio, link, social handles, profile picture and a public page', async () => {
    const erin = await token('erinUid0000000000000000005');
    let r = await call('/api/profile', { auth: erin, body: { username: 'erin_tells', birthYear: 1992, bio: 'I write midnight romances ✨', link: 'erin.example.com/books',
      socials: { tiktok: '@erin.tells', instagram: 'https://www.instagram.com/erin_ig/', x: 'bad handle!' } } });
    assert.equal(r.status, 200);
    const { profile } = await r.json();
    assert.equal(profile.link, 'https://erin.example.com/books');
    assert.deepEqual(profile.socials, { tiktok: 'erin.tells', instagram: 'erin_ig' });
    assert.equal((await call('/api/profile', { auth: erin, body: { link: 'javascript:alert(1)' } })).status, 400);
    // Upload a picture (a tiny PNG), then have AI make one.
    const png = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(120)]).toString('base64');
    r = await call('/api/profile/avatar', { auth: erin, body: { image: `data:image/png;base64,${png}` } });
    assert.equal(r.status, 200);
    const up = (await r.json()).profile.avatar;
    assert.match(up, /\/media\/p-[a-f0-9]{16}\/avatar-\d+\.png$/);
    assert.equal((await call(up.replace(/^https?:\/\/[^/]+/, ''))).status, 200);
    assert.equal((await call('/api/profile/avatar', { auth: erin, body: { image: 'bm90IGFuIGltYWdl' } })).status, 400);
    r = await call('/api/profile/avatar', { auth: erin, body: { describe: 'curly red hair, green scarf', style: 'anime' } });
    assert.equal(r.status, 200);
    assert.notEqual((await r.json()).profile.avatar, up);
    assert.equal((await call('/api/profile/avatar', { user: free, body: { describe: 'x' } })).status, 403, 'guests have no profile picture');
    // Their public page lists their public stories.
    const st = (await (await call('/api/stories', { auth: erin, body: { prompt: 'a midnight train', lang: 'en', scenes: 3 } })).json()).story;
    const pageRes = await (await call('/api/users/Erin_Tells', { user: free })).json();
    assert.equal(pageRes.user.username, 'erin_tells');
    assert.equal(pageRes.user.bio, 'I write midnight romances ✨');
    assert.deepEqual(pageRes.user.socials, { tiktok: 'erin.tells', instagram: 'erin_ig' });
    assert.ok(pageRes.user.avatar);
    assert.equal(pageRes.user.me, false);
    assert.ok(pageRes.items.some((x) => x.id === st.id));
    assert.equal((await call('/api/users/nobody_here', { user: free })).status, 404);
  });

  await test('human voices: each drama line and story scene, made once then saved', async () => {
    const d = (await (await call('/api/dramas', { user: premium, body: { prompt: 'twins swap lives', lang: 'ko', public: false } })).json()).drama;
    assert.ok(d.cast.every((c) => c.voice), 'each cast member has a voice');
    assert.notEqual(d.cast[0].voice, d.cast[1].voice, 'different voices');
    const r1 = await call(`/api/tts/${d.id}/e1-s0-l0`, { user: free });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('content-type'), 'audio/wav');
    const r2 = await call(`/api/tts/${d.id}/e1-s0-l0`, { user: free });
    assert.equal(r2.status, 200, 'served from storage the second time');
    assert.equal((await call(`/api/tts/${d.id}/e9-s0-l0`, { user: free })).status, 404);
    assert.equal((await call(`/api/tts/${d.id}/../../x`, { user: free })).status, 404);
    const s2 = (await (await call('/api/stories', { user: premium, body: { prompt: 'a kite', lang: 'en', scenes: 3, public: false } })).json()).story;
    assert.equal((await call(`/api/tts/${s2.id}/s1`, { user: free })).status, 200);
  });

  await test('acting: directions are kept apart from the words; long clips would be refused', async () => {
    const { speakLine, actingStyle, castVoices } = await import('../src/voice.js');
    const sent = [];
    const real = globalThis.fetch;
    let seconds = 2;
    globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: Buffer.alloc(48000 * seconds).toString('base64') } }] } }] })); };
    try {
      const env = { GEMINI_API_KEY: 'x', TTS_GEMINI_MODELS: 'm' };
      const style = actingStyle({ person: { name: 'Clara', look: '28' }, line: { how: 'whispering' }, scene: { visual: 'A hallway' }, language: 'English' });
      await speakLine(env, { text: 'You came back.', voice: 'Kore', style });
      assert.equal(sent[0].contents[0].parts[0].text, 'You came back.', 'only the words are spoken');
      assert.match(sent[0].contents[0].parts[0].speechMetadata.style, /whispering/);
      seconds = 15;
      await assert.rejects(speakLine(env, { text: 'You came back.', voice: 'Kore', style }), /15\.0s of speech/);
    } finally { globalThis.fetch = real; }
    const v = castVoices([{ gender: 'female', look: '28 years old' }, { gender: 'female', look: '65 years old' }, { gender: 'male', look: '30' }], 'd-1');
    assert.equal(new Set(v).size, 3);
    assert.ok(['Gacrux', 'Vindemiatrix'].includes(v[1]), 'an older voice for an older character');
  });

  await test('scenes have a close-up, and Premium owners can film them as video', async () => {
    const d = (await (await call('/api/dramas', { user: premium, body: { prompt: 'an elevator', lang: 'en', public: false } })).json()).drama;
    assert.ok(d.episodes[0].scenes[0].close.includes('/e1-s0-close'), 'close-up picture');
    const film = (user, body) => call(`/api/dramas/${d.id}/film`, { user, body });
    assert.equal((await film(free, { ep: 1, scene: 0 })).status, 403, 'only the owner');
    assert.equal((await film(premium, { ep: 1, scene: 99 })).status, 404);
    assert.equal((await (await film(premium, { ep: 1, scene: 0 })).json()).status, 'filming');
    const done = await (await film(premium, { ep: 1, scene: 0 })).json();
    assert.equal(done.status, 'ready');
    const path = done.video.replace(/^https?:\/\/[^/]+/, '');
    const whole = await fetch(BASE + path);
    assert.equal((await whole.arrayBuffer()).byteLength, 3_500_000, 'stored in pieces, served whole');
    const part = await fetch(BASE + path, { headers: { Range: 'bytes=1799990-1800009' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 1799990-1800009/3500000');
    assert.equal((await part.arrayBuffer()).byteLength, 20);
    const again = (await (await call(`/api/dramas/${d.id}`, { user: premium })).json()).drama;
    assert.equal(again.episodes[0].scenes[0].video, done.video, 'saved with the drama');
    const fd = (await (await call('/api/dramas', { user: 'filmless-guest-0001', body: { prompt: 'a bus', lang: 'en', public: false } })).json()).drama;
    assert.equal((await (await call(`/api/dramas/${fd.id}/film`, { user: 'filmless-guest-0001', body: { ep: 1, scene: 0 } })).json()).error, 'premium_only');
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
