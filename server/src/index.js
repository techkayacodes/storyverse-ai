// Storyverse API (Cloudflare Worker).
//
//   GET  /api/me                      plan and today's usage
//   POST /api/stories                 write a new story with pictures and narration
//   POST /api/stories/:id/continue    add a scene to your own story
//   POST /api/stories/:id/report      flag a story for review
//   POST /api/ads/claim               reward for a watched ad (AD_REWARD_MODE "client")
//   GET  /api/ads/ssv                 Google's signed ad-reward callback (AD_REWARD_MODE "ssv")
//   POST /api/ideas                   6 prompt ideas for a story or character, in the user's language
//   POST /api/characters/draft        fill in a character from a one-line idea or a story
//   POST /api/characters              create a character (portrait + opening message)
//   GET  /api/characters/:id          a character, and its chat if it's yours
//   POST /api/characters/:id/chat     send a message, get the character's reply
//   POST /api/characters/:id/picture  paint the current moment of the chat
//   POST /api/characters/:id/settings save your persona and the character's memory
//   POST /api/characters/:id/restart  clear the chat
//   GET  /api/profile                 your account profile (signed-in users)
//   POST /api/profile                 save name, username, birth year and preferences
//   GET  /api/username/:name          is this username free?
//   POST /api/account/claim           move a guest's stories and characters into the account
//   POST /api/account/delete          delete the account's profile and free its username
//   GET  /api/admin/reports           moderation queue (needs ADMIN_TOKEN)
//   GET  /media/:storyId/:file        pictures and audio
//
// The app sends its install ID in the X-User-Id header. RevenueCat uses the same ID,
// so a subscription bought on any platform unlocks premium here.

import { writeStory, writeNextScene, paintScene, narrateScene, ProviderBusyError, SUPPORTED_LANGS, newTrace } from './ai.js';
import { isPremium } from './billing.js';
import { verifyGoogleCallback } from './ads.js';
import { draftCharacter, cleanCharacter, replyAsCharacter, paintCharacter, paintChatScene, promptIdeas, chatSystem } from './characters.js';
import { generate } from './ai.js';
import { verifyFirebaseToken, accountUserId, USERNAME, ROMANCE, cleanPrefs, isAdult } from './auth.js';
import { CATEGORIES } from './characters.js';
export { UserState, StoryStore } from './state.js';

const GENRES = ['fantasy', 'scifi', 'romance', 'mystery', 'adventure', 'comedy'];
const STYLES = ['watercolor', 'anime', 'cinematic', 'storybook'];
const USER_ID = /^[A-Za-z0-9_-]{16,64}$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-User-Id, Authorization, X-Debug',
  'Access-Control-Max-Age': '86400',
};

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra },
});
const timing = (trace) => {
  try { return { 'Server-Timing': trace.header(), 'Access-Control-Expose-Headers': 'Server-Timing' }; } catch { return {}; }
};
// With the X-Debug header (used by the deploy check), step details are also returned in the body.
const debugInfo = (req, trace) => (req.headers.get('X-Debug') === '1' ? { debug: trace.marks } : {});
const fail = (status, error, extra = {}) => json({ error, ...extra }, status);
const today = () => new Date().toISOString().slice(0, 10);
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

const userStub = (env, name) => env.USERS.get(env.USERS.idFromName(name));
const storyStub = (env, id) => env.STORIES.get(env.STORIES.idFromName(id));

// Today's allowance: free stories, plus any earned by watching ads (free users), or the premium amount.
async function plan(env, userId, opts) {
  const user = userStub(env, `u:${userId}`);
  const premium = await isPremium(env, userId, user, opts);
  const bonus = premium ? 0 : await user.bonus(today());
  return {
    user, premium, bonus,
    limit: premium ? num(env.PREMIUM_DAILY_STORIES, 40) : num(env.FREE_DAILY_STORIES, 3) + bonus,
    msgLimit: premium ? num(env.PREMIUM_DAILY_MESSAGES, 3000) : num(env.FREE_DAILY_MESSAGES, 300),
    maxScenes: premium ? num(env.PREMIUM_MAX_SCENES, 8) : num(env.FREE_MAX_SCENES, 5),
  };
}

const adsPerDay = (env) => num(env.ADS_PER_DAY, 5);
const storiesPerAd = (env) => num(env.STORIES_PER_AD, 1);

async function usageOf(env, p, day) {
  const watched = p.premium ? 0 : await p.user.adsWatched(day);
  return {
    used: await p.user.used(day), limit: p.limit, premium: p.premium,
    messages: { used: await p.user.used(day, 'msg'), limit: p.msgLimit },
    ads: p.premium ? null : { left: Math.max(0, adsPerDay(env) - watched), perAd: storiesPerAd(env), mode: env.AD_REWARD_MODE || 'client' },
  };
}

// The app reports a finished ad (only while AD_REWARD_MODE is "client").
async function claimAd(env, userId) {
  if ((env.AD_REWARD_MODE || 'client') !== 'client') return fail(403, 'use_ssv');
  const day = today();
  const p = await plan(env, userId);
  if (p.premium) return fail(400, 'premium_has_no_ads');
  const r = await p.user.addAdReward(day, storiesPerAd(env), adsPerDay(env));
  if (!r.ok) return fail(429, 'ad_limit');
  return json({ usage: await usageOf(env, await plan(env, userId), day) });
}

// Google calls this after a user finishes a rewarded ad. The user ID is the one the app
// passed to AdMob; the request is signed by Google, so it can be trusted.
async function adCallback(env, url) {
  const params = await verifyGoogleCallback(url.search);
  if (!params) return new Response('bad signature', { status: 400 });
  const userId = params.user_id || '';
  if (!USER_ID.test(userId)) return new Response('ok'); // test callbacks from the AdMob console have no user
  await userStub(env, `u:${userId}`).addAdReward(today(), storiesPerAd(env), adsPerDay(env), params.transaction_id);
  return new Response('ok');
}

// Charge one story against the user's, the IP's and (for free users) the global allowance.
// Returns null when allowed, or an error Response.
// `kind` is 'used' (stories and pictures) or 'msg' (chat messages, prompt ideas, drafts).
// Each entry in `taken` is [stub, kind] so a failure can be refunded.
async function takeAllowance(env, req, p, day, taken, kind = 'used') {
  const isMsg = kind === 'msg';
  const r = await p.user.consume(day, isMsg ? p.msgLimit : p.limit, kind);
  if (!r.ok) return fail(429, isMsg ? 'message_limit' : 'daily_limit', { used: r.used, limit: r.limit, premium: p.premium });
  taken.push([p.user, kind]);
  if (p.premium) return null;

  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const ipState = userStub(env, `ip:${ip}`);
  const ipR = await ipState.consume(day, isMsg ? num(env.FREE_MESSAGES_PER_IP, 600) : num(env.FREE_DAILY_PER_IP, 10), kind);
  if (!ipR.ok) return fail(429, isMsg ? 'message_limit' : 'daily_limit', { used: r.used, limit: r.limit, premium: false });
  taken.push([ipState, kind]);

  const global = userStub(env, '__global__');
  const gR = await global.consume(day, isMsg ? num(env.GLOBAL_FREE_DAILY_MESSAGES, 5000) : num(env.GLOBAL_FREE_DAILY_CAP, 300), kind);
  if (!gR.ok) return fail(503, 'free_capacity', { premium: false });
  taken.push([global, kind]);
  return null;
}
const refundAll = (taken, day) => Promise.all(taken.map(([stub, kind]) => stub.refund(day, kind)));

async function addMedia(env, origin, storyId, index, scene, meta, premium, media, trace) {
  const [image, audio] = await Promise.all([
    paintScene(env, { visual: scene.visual, style: meta.style, genre: meta.genre }, premium, trace),
    narrateScene(env, { text: scene.text, lang: meta.lang }, premium, trace),
  ]);
  const out = { text: scene.text };
  if (scene.en && meta.lang !== 'en') out.en = scene.en;
  if (image) {
    const name = `scene-${index}.${image.type === 'image/png' ? 'png' : 'jpg'}`;
    media.push({ name, ...image });
    out.image = `${origin}/media/${storyId}/${name}`;
  }
  if (audio) {
    const name = `scene-${index}.mp3`;
    media.push({ name, ...audio });
    out.audio = `${origin}/media/${storyId}/${name}`;
  }
  return out;
}

async function createStory(req, env, userId) {
  const body = await req.json().catch(() => null);
  if (!body) return fail(400, 'bad_json');
  const prompt = String(body.prompt || '').trim().slice(0, 400);
  const lang = SUPPORTED_LANGS.includes(body.lang) ? body.lang : null;
  const genre = GENRES.includes(body.genre) ? body.genre : 'fantasy';
  const style = STYLES.includes(body.style) ? body.style : 'storybook';
  if (!prompt || !lang) return fail(400, 'bad_input');

  const p = await plan(env, userId);
  const sceneCount = Math.max(3, Math.min(p.maxScenes, Math.round(num(body.scenes, 3))));
  const day = today();
  const taken = [];
  const denied = await takeAllowance(env, req, p, day, taken);
  if (denied) { await refundAll(taken, day); return denied; }

  const trace = newTrace();
  try {
    const romance = romanceOf(body.romance);
    const spicy = body.spicy === true && (await spicyAllowed(env, userId));
    const written = await writeStory(env, { prompt, lang, genre, scenes: sceneCount, romance, spicy }, p.premium, trace);
    const id = 's-' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const origin = new URL(req.url).origin;
    const meta = { lang, genre, style };
    const media = [];
    const scenes = await Promise.all(written.scenes.map((s, i) => addMedia(env, origin, id, i, s, meta, p.premium, media, trace)));
    const story = {
      id, lang, genre, style, prompt, romance, spicy, owner: userId, author: null, likes: 0, createdAt: Date.now(),
      title: written.title, titleEn: written.titleEn && written.titleEn !== written.title ? written.titleEn : undefined,
      scenes, visuals: written.scenes.map((s) => s.visual),
    };
    await storyStub(env, id).save(story, media);
    const { owner, visuals, ...publicStory } = story;
    return json({ story: { ...publicStory, mine: true }, usage: await usageOf(env, p, day), ...debugInfo(req, trace) }, 200, timing(trace));
  } catch (err) {
    console.error('createStory failed', err.message);
    await refundAll(taken, day);
    return json({ error: err instanceof ProviderBusyError ? 'busy' : 'generation_failed', ...debugInfo(req, trace) }, err instanceof ProviderBusyError ? 503 : 500, timing(trace));
  }
}

async function continueStory(req, env, userId, id) {
  const store = storyStub(env, id);
  const story = await store.getStory();
  if (!story) return fail(404, 'not_found');
  if (story.owner !== userId) return fail(403, 'not_owner');

  const p = await plan(env, userId);
  if (story.scenes.length >= p.maxScenes * 2) return fail(400, 'too_long', { premium: p.premium });
  const day = today();
  const taken = [];
  const denied = await takeAllowance(env, req, p, day, taken);
  if (denied) { await refundAll(taken, day); return denied; }

  const trace = newTrace();
  try {
    const next = await writeNextScene(env, story, p.premium, trace);
    const media = [];
    const scene = await addMedia(env, new URL(req.url).origin, id, story.scenes.length, next, story, p.premium, media, trace);
    story.scenes.push(scene);
    story.visuals = [...(story.visuals || []), next.visual];
    await store.save(story, media);
    return json({ scene, usage: await usageOf(env, p, day), ...debugInfo(req, trace) });
  } catch (err) {
    console.error('continueStory failed', err.message);
    await refundAll(taken, day);
    return err instanceof ProviderBusyError ? fail(503, 'busy') : fail(500, 'generation_failed');
  }
}

async function report(req, env, userId, id) {
  const body = await req.json().catch(() => ({}));
  await userStub(env, '__reports__').addReport({
    storyId: id, reason: String(body.reason || 'inappropriate').slice(0, 200), by: userId, at: Date.now(),
  });
  return json({ ok: true });
}

async function media(env, storyId, name) {
  if (!/^[A-Za-z0-9-]{1,40}$/.test(storyId) || !/^[a-z0-9.-]{1,40}$/.test(name)) return new Response('Not found', { status: 404, headers: CORS });
  const item = await storyStub(env, storyId).getMedia(name);
  if (!item) return new Response('Not found', { status: 404, headers: CORS });
  return new Response(item.data, {
    headers: { 'Content-Type': item.type, 'Cache-Control': 'public, max-age=31536000, immutable', ...CORS },
  });
}

// ---------- accounts ----------
const profileStub = (env, userId) => userStub(env, `u:${userId}`);
const isAccount = (userId) => userId.startsWith('fb-');

// Spicy (18+) content only for signed-in adults who switched it on.
async function spicyAllowed(env, userId) {
  if (!isAccount(userId)) return false;
  const prof = await profileStub(env, userId).getProfile();
  return !!(prof && prof.adult && prof.prefs?.spicy);
}
const romanceOf = (v) => (ROMANCE.includes(v) ? v : 'any');

async function getProfile(env, userId, account) {
  if (!isAccount(userId)) return json({ profile: null, account: null });
  const prof = await profileStub(env, userId).getProfile();
  return json({ profile: prof, account: { email: account?.email || '', emailVerified: !!account?.emailVerified, provider: account?.provider || '' } });
}

async function saveProfile(req, env, userId) {
  if (!isAccount(userId)) return fail(403, 'account_required');
  const body = await req.json().catch(() => null);
  if (!body) return fail(400, 'bad_json');
  const store = profileStub(env, userId);
  const old = (await store.getProfile()) || {};
  const username = String(body.username ?? old.username ?? '').trim().toLowerCase();
  if (!USERNAME.test(username)) return fail(400, 'bad_username');
  if (username !== old.username) {
    const ok = await userStub(env, '__usernames__').claimUsername(username, userId, old.username);
    if (!ok) return fail(409, 'username_taken');
  }
  const birthYear = Number.isInteger(body.birthYear) && body.birthYear > 1900 && body.birthYear <= new Date().getUTCFullYear() ? body.birthYear : old.birthYear ?? null;
  const adult = isAdult(birthYear);
  const prefs = cleanPrefs(body.prefs ?? old.prefs, SUPPORTED_LANGS, CATEGORIES);
  if (!adult) prefs.spicy = false;
  const profile = { ...old, name: String(body.name ?? old.name ?? '').trim().slice(0, 60), username, birthYear, adult, prefs, updatedAt: Date.now() };
  await store.setProfile(profile);
  return json({ profile });
}

async function usernameFree(env, userId, name) {
  const n = String(name || '').toLowerCase();
  if (!USERNAME.test(n)) return json({ available: false, reason: 'bad_username' });
  const owner = await userStub(env, '__usernames__').usernameOwner(n);
  return json({ available: !owner || owner === userId });
}

// Deleting an account removes the profile and frees the username. (The app also deletes the
// Firebase sign-in itself.) Required by the App Store for apps that let people sign up.
async function deleteAccount(env, userId) {
  if (!isAccount(userId)) return fail(403, 'account_required');
  const store = profileStub(env, userId);
  const prof = await store.getProfile();
  if (prof?.username) await userStub(env, '__usernames__').releaseUsername(prof.username, userId);
  await store.deleteProfile();
  return json({ ok: true });
}

// After signing up, the app hands over what the person made as a guest.
async function claim(req, env, userId) {
  if (!isAccount(userId)) return fail(403, 'account_required');
  const body = await req.json().catch(() => ({}));
  const from = String(body.installId || '');
  if (!USER_ID.test(from) || isAccount(from)) return fail(400, 'bad_input');
  const ids = [...(Array.isArray(body.stories) ? body.stories : []), ...(Array.isArray(body.characters) ? body.characters : [])]
    .filter((x) => typeof x === 'string' && /^[sc]-[a-f0-9]{20}$/.test(x)).slice(0, 500);
  let moved = 0;
  for (const id of ids) if (await storyStub(env, id).transferOwner(from, userId)) moved++;
  return json({ moved });
}

// ---------- characters ----------
const charStub = (env, id) => env.STORIES.get(env.STORIES.idFromName(id));
const CHAR_ID = /^c-[a-f0-9]{20}$/;

function publicCharacter(c) {
  const { owner, ...rest } = c;
  return rest;
}

// Small text jobs (ideas, drafts) count as one chat message.
async function withMessage(req, env, userId, fn) {
  const p = await plan(env, userId);
  const day = today();
  const taken = [];
  const denied = await takeAllowance(env, req, p, day, taken, 'msg');
  if (denied) { await refundAll(taken, day); return denied; }
  const trace = newTrace();
  try {
    return json({ ...(await fn(p, trace)), usage: await usageOf(env, p, day), ...debugInfo(req, trace) }, 200, timing(trace));
  } catch (err) {
    console.error('text job failed', err.message);
    await refundAll(taken, day);
    return json({ error: err instanceof ProviderBusyError ? 'busy' : 'generation_failed', ...debugInfo(req, trace) }, err instanceof ProviderBusyError ? 503 : 500, timing(trace));
  }
}

async function ideas(req, env, userId) {
  const body = await req.json().catch(() => ({}));
  const lang = SUPPORTED_LANGS.includes(body.lang) ? body.lang : 'en';
  const kind = body.kind === 'character' ? 'character' : 'story';
  const genre = GENRES.includes(body.genre) ? body.genre : '';
  const romance = romanceOf(body.romance);
  const spicy = body.spicy === true && (await spicyAllowed(env, userId));
  return withMessage(req, env, userId, async (p, trace) => ({ ideas: await promptIdeas(env, { lang, kind, genre, romance, spicy }, p.premium, trace) }));
}

async function draft(req, env, userId) {
  const body = await req.json().catch(() => ({}));
  const lang = SUPPORTED_LANGS.includes(body.lang) ? body.lang : 'en';
  const idea = String(body.idea || '').trim().slice(0, 500);
  const story = body.story && Array.isArray(body.story.scenes)
    ? { title: String(body.story.title || '').slice(0, 120), scenes: body.story.scenes.slice(0, 10).map((x) => ({ text: String(x.text || '').slice(0, 600) })) }
    : null;
  if (!idea && !story) return fail(400, 'bad_input');
  const romance = romanceOf(body.romance);
  const spicy = body.spicy === true && (await spicyAllowed(env, userId));
  return withMessage(req, env, userId, async (p, trace) => ({ character: await draftCharacter(env, { idea, lang, story, romance, spicy }, p.premium, trace) }));
}

async function createCharacter(req, env, userId) {
  const body = await req.json().catch(() => null);
  if (!body) return fail(400, 'bad_json');
  const lang = SUPPORTED_LANGS.includes(body.lang) ? body.lang : 'en';
  const style = STYLES.includes(body.style) ? body.style : 'anime';
  const c = cleanCharacter(body);
  if (!body.name || (!c.personality && !c.tagline)) return fail(400, 'bad_input');
  c.spicy = body.spicy === true && (await spicyAllowed(env, userId));

  // Starting a chat with one of the app's sample characters makes a private copy without
  // a portrait (the app has its own art for those), so it costs nothing.
  const seed = typeof body.seedId === 'string' && /^[a-z0-9-]{1,40}$/.test(body.seedId) ? body.seedId : null;
  const p = await plan(env, userId);
  const day = today();
  const taken = [];
  if (!seed) {
    const denied = await takeAllowance(env, req, p, day, taken);
    if (denied) { await refundAll(taken, day); return denied; }
  }
  const trace = newTrace();
  try {
    const id = 'c-' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    if (!c.greeting) {
      c.greeting = await generate(env, {
        premium: p.premium, system: chatSystem(c, { lang }), trace, label: 'greeting',
        messages: [{ role: 'user', content: `(Begin the story. Scenario: ${c.scenario || c.tagline}. Write your opening message.)` }],
      });
    }
    const media = [];
    let image = null;
    if (!seed) {
      const pic = await paintCharacter(env, c, style, p.premium, trace);
      if (pic) {
        const name = `portrait.${pic.type === 'image/png' ? 'png' : 'jpg'}`;
        media.push({ name, ...pic });
        image = `${new URL(req.url).origin}/media/${id}/${name}`;
      }
    }
    const character = { id, ...c, lang, style, image, seedId: seed, owner: userId, createdAt: Date.now() };
    const store = charStub(env, id);
    await store.save(character, media);
    await store.saveChat({ messages: [], persona: '', memory: '' });
    return json({ character: { ...publicCharacter(character), mine: true }, usage: await usageOf(env, p, day), ...debugInfo(req, trace) }, 200, timing(trace));
  } catch (err) {
    console.error('createCharacter failed', err.message);
    await refundAll(taken, day);
    return json({ error: err instanceof ProviderBusyError ? 'busy' : 'generation_failed', ...debugInfo(req, trace) }, err instanceof ProviderBusyError ? 503 : 500, timing(trace));
  }
}

async function loadOwned(env, userId, id) {
  if (!CHAR_ID.test(id)) return [null, fail(404, 'not_found')];
  const store = charStub(env, id);
  const c = await store.getStory();
  if (!c) return [null, fail(404, 'not_found')];
  if (c.owner !== userId) return [null, fail(403, 'not_owner')];
  return [{ store, c }, null];
}

async function getCharacter(env, userId, id) {
  if (!CHAR_ID.test(id)) return fail(404, 'not_found');
  const store = charStub(env, id);
  const c = await store.getStory();
  if (!c) return fail(404, 'not_found');
  const mine = c.owner === userId;
  return json({ character: { ...publicCharacter(c), mine }, chat: mine ? await store.getChat() : null });
}

async function chat(req, env, userId, id) {
  const [owned, err] = await loadOwned(env, userId, id);
  if (err) return err;
  const body = await req.json().catch(() => ({}));
  const message = String(body.message || '').trim().slice(0, 2000);
  if (!message) return fail(400, 'bad_input');
  const lang = SUPPORTED_LANGS.includes(body.lang) ? body.lang : owned.c.lang;
  return withMessage(req, env, userId, async (p, trace) => {
    const state = await owned.store.getChat();
    // A spicy character only stays spicy while the user is still allowed to see that.
    const c = owned.c.spicy && !(await spicyAllowed(env, userId)) ? { ...owned.c, spicy: false } : owned.c;
    const reply = await replyAsCharacter(env, c, { history: state.messages, message, persona: state.persona, memory: state.memory, lang }, p.premium, trace);
    const now = Date.now();
    state.messages.push({ role: 'user', text: message, at: now }, { role: 'character', text: reply, at: now + 1 });
    await owned.store.saveChat(state);
    return { reply, count: state.messages.length };
  });
}

async function chatPicture(req, env, userId, id) {
  const [owned, err] = await loadOwned(env, userId, id);
  if (err) return err;
  const p = await plan(env, userId);
  const day = today();
  const taken = [];
  const denied = await takeAllowance(env, req, p, day, taken);
  if (denied) { await refundAll(taken, day); return denied; }
  const trace = newTrace();
  try {
    const state = await owned.store.getChat();
    const last = [...state.messages].reverse().find((m) => m.role === 'character')?.text || owned.c.greeting;
    const pic = await paintChatScene(env, owned.c, last, owned.c.style, p.premium, trace);
    if (!pic) throw new ProviderBusyError('no picture');
    const name = `chat-${Date.now()}.${pic.type === 'image/png' ? 'png' : 'jpg'}`;
    await owned.store.putMedia(name, pic.type, pic.data);
    const url = `${new URL(req.url).origin}/media/${id}/${name}`;
    const target = [...state.messages].reverse().find((m) => m.role === 'character');
    if (target) { target.image = url; await owned.store.saveChat(state); }
    return json({ image: url, usage: await usageOf(env, p, day), ...debugInfo(req, trace) }, 200, timing(trace));
  } catch (e) {
    await refundAll(taken, day);
    return json({ error: 'busy', ...debugInfo(req, trace) }, 503, timing(trace));
  }
}

async function chatSettings(req, env, userId, id) {
  const [owned, err] = await loadOwned(env, userId, id);
  if (err) return err;
  const body = await req.json().catch(() => ({}));
  const state = await owned.store.getChat();
  if (typeof body.persona === 'string') state.persona = body.persona.trim().slice(0, 400);
  if (typeof body.memory === 'string') state.memory = body.memory.trim().slice(0, 1500);
  await owned.store.saveChat(state);
  return json({ ok: true, persona: state.persona, memory: state.memory });
}

async function chatRestart(env, userId, id) {
  const [owned, err] = await loadOwned(env, userId, id);
  if (err) return err;
  const state = await owned.store.getChat();
  state.messages = [];
  await owned.store.saveChat(state);
  return json({ ok: true });
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);

    try {
      if (parts[0] === 'media' && parts.length === 3 && req.method === 'GET') return await media(env, parts[1], parts[2]);
      if (url.pathname === '/api/health') return json({ ok: true });
      if (url.pathname === '/api/ads/ssv' && req.method === 'GET') return await adCallback(env, url);

      if (url.pathname === '/api/admin/reports') {
        if (!env.ADMIN_TOKEN || req.headers.get('Authorization') !== `Bearer ${env.ADMIN_TOKEN}`) return fail(401, 'unauthorized');
        return json({ reports: await userStub(env, '__reports__').listReports() });
      }

      // Signed-in users send a Firebase ID token; guests send their install ID.
      let userId = req.headers.get('X-User-Id') || '';
      let account = null;
      const authz = req.headers.get('Authorization') || '';
      if (authz.startsWith('Bearer ')) {
        account = await verifyFirebaseToken(env, authz.slice(7));
        if (!account) return fail(401, 'bad_token');
        userId = accountUserId(account.uid);
      }
      if (!USER_ID.test(userId)) return fail(400, 'missing_user_id');

      if (url.pathname === '/api/profile' && req.method === 'GET') return await getProfile(env, userId, account);
      if (url.pathname === '/api/profile' && req.method === 'POST') return await saveProfile(req, env, userId);
      if (parts[0] === 'api' && parts[1] === 'username' && parts.length === 3 && req.method === 'GET') return await usernameFree(env, userId, decodeURIComponent(parts[2]));
      if (url.pathname === '/api/account/claim' && req.method === 'POST') return await claim(req, env, userId);
      if (url.pathname === '/api/account/delete' && req.method === 'POST') return await deleteAccount(env, userId);

      if (url.pathname === '/api/me' && req.method === 'GET') {
        const p = await plan(env, userId, { fresh: url.searchParams.has('refresh') });
        return json({ ...(await usageOf(env, p, today())), maxScenes: p.maxScenes });
      }
      if (url.pathname === '/api/ads/claim' && req.method === 'POST') return await claimAd(env, userId);
      if (url.pathname === '/api/stories' && req.method === 'POST') return await createStory(req, env, userId);
      if (url.pathname === '/api/ideas' && req.method === 'POST') return await ideas(req, env, userId);
      if (url.pathname === '/api/characters/draft' && req.method === 'POST') return await draft(req, env, userId);
      if (url.pathname === '/api/characters' && req.method === 'POST') return await createCharacter(req, env, userId);
      if (parts[0] === 'api' && parts[1] === 'characters' && parts.length === 3 && req.method === 'GET') return await getCharacter(env, userId, parts[2]);
      if (parts[0] === 'api' && parts[1] === 'characters' && parts.length === 4 && req.method === 'POST') {
        if (parts[3] === 'chat') return await chat(req, env, userId, parts[2]);
        if (parts[3] === 'picture') return await chatPicture(req, env, userId, parts[2]);
        if (parts[3] === 'settings') return await chatSettings(req, env, userId, parts[2]);
        if (parts[3] === 'restart') return await chatRestart(env, userId, parts[2]);
      }
      if (parts[0] === 'api' && parts[1] === 'stories' && parts.length === 4 && req.method === 'POST') {
        if (parts[3] === 'continue') return await continueStory(req, env, userId, parts[2]);
        if (parts[3] === 'report') return await report(req, env, userId, parts[2]);
      }
      return fail(404, 'not_found');
    } catch (err) {
      console.error('unhandled', err.stack || err.message);
      return fail(500, 'server_error');
    }
  },
};
