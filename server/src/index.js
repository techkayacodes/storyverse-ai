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
//   POST /api/profile/avatar          profile picture: { image: base64 } upload, or { describe, style } to make one
//   GET  /api/users/:username         someone's public profile and public stories and dramas
//   GET  /api/username/:name          is this username free?
//   POST /api/account/claim           move a guest's stories and characters into the account
//   POST /api/account/delete          delete the account's profile and free its username
//   GET  /api/feed                    the community feed (?langs=en,es&before=<time>)
//   GET  /api/stories/:id             one story
//   POST /api/dramas                  start an AI drama: cast, episode plan and episode 1
//   GET  /api/dramas/:id              a drama with all its episodes so far
//   POST /api/dramas/:id/next         make the next episode (owner)
//   GET  /api/tts/:id/:line           a line spoken in a human-sounding voice (drama "e1-s0-l2", story "s0")
//   POST /api/dramas/:id/film         film a scene as real video ({ ep, scene }); ask again until it's ready
//   POST /api/items/:id/like          like or unlike a story or drama ({ on: true|false })
//   POST /api/items/:id/report        flag a story or drama for review
//   POST /api/items/:id/delete        delete your own story, drama or character
//   GET  /api/admin/reports           moderation queue (needs ADMIN_TOKEN)
//   POST /api/admin/remove|restore    take an item off the feed, or put it back ({ id })
//   GET  /media/:storyId/:file        pictures and audio
//
// The app sends its install ID in the X-User-Id header. RevenueCat uses the same ID,
// so a subscription bought on any platform unlocks premium here.

import { writeStory, writeNextScene, narrateScene, ProviderBusyError, SUPPORTED_LANGS, newTrace, paint, paintHeadshot, refNote, extFor, imageType, languageName, STYLE_PROMPTS } from './ai.js';
import { isPremium } from './billing.js';
import { verifyGoogleCallback } from './ads.js';
import { draftCharacter, cleanCharacter, replyAsCharacter, paintCharacter, paintChatScene, promptIdeas, chatSystem } from './characters.js';
import { generate } from './ai.js';
import { verifyFirebaseToken, accountUserId, USERNAME, ROMANCE, cleanPrefs, isAdult } from './auth.js';
import { CATEGORIES } from './characters.js';
import { writeDrama, writeEpisode, paintDramaScene, paintDramaClose, DRAMA_GENRES } from './drama.js';
import { speakLine, castVoices, actingStyle, NARRATOR_VOICE } from './voice.js';
import { startClip, checkClip, videoReady } from './video.js';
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

// ---------- pictures of the same people in every scene ----------
// A portrait per cast member (in parallel). Each keeps its picture bytes in `ref` for the scenes;
// `publicCast` drops those before saving.
async function paintCast(env, origin, id, cast, style, premium, media, trace) {
  return Promise.all((cast || []).map(async (c, i) => {
    const pic = await paintHeadshot(env, { name: c.name, look: c.look, style }, premium, trace);
    if (!pic) return { ...c };
    const name = `cast-${i}.${extFor(pic.type)}`;
    media.push({ name, ...pic });
    return { ...c, image: `${origin}/media/${id}/${name}`, ref: pic };
  }));
}
const publicCast = (cast) => (cast || []).map(({ ref, ...c }) => c);

// Load saved portraits back as references (for later scenes and episodes).
async function loadCastRefs(store, cast) {
  return Promise.all((cast || []).map(async (c) => {
    const file = c.image ? c.image.split('/').pop() : null;
    const item = file ? await store.getMedia(file) : null;
    return item ? { ...c, ref: { type: item.type, data: new Uint8Array(item.data) } } : { ...c };
  }));
}

// The prompt and reference portraits for a scene: only the cast members who appear in it.
function scenePicture(cast, text, describe) {
  const inScene = (cast || []).filter((c) => c.ref && text.includes(c.name)).slice(0, 4);
  return { prompt: `${refNote(inScene.map((c) => c.name))}${describe}`, refs: inScene.map((c) => c.ref) };
}

async function addMedia(env, origin, storyId, index, scene, meta, premium, media, trace) {
  const looks = (meta.cast || []).filter((c) => scene.visual.includes(c.name)).map((c) => `${c.name}: ${c.look}`).join('; ');
  const pic = scenePicture(meta.cast, scene.visual,
    `${scene.visual}. ${looks ? `Characters: ${looks}. ` : ''}${meta.genre} mood. ${STYLE_PROMPTS[meta.style] || ''}. Vertical composition. Characters fully clothed. No text, no letters, no watermark.`);
  const [image, audio] = await Promise.all([
    paint(env, pic, premium, trace),
    narrateScene(env, { text: scene.text, lang: meta.lang }, premium, trace),
  ]);
  const out = { text: scene.text };
  if (scene.en && meta.lang !== 'en') out.en = scene.en;
  if (image) {
    const name = `scene-${index}.${extFor(image.type)}`;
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
    const media = [];
    const cast = await paintCast(env, origin, id, written.cast, style, p.premium, media, trace);
    const meta = { lang, genre, style, cast };
    const scenes = await Promise.all(written.scenes.map((s, i) => addMedia(env, origin, id, i, s, meta, p.premium, media, trace)));
    const story = {
      id, lang, genre, style, prompt, romance, spicy, owner: userId, author: await authorOf(env, userId), creator: await creatorTag(userId), likes: 0, createdAt: Date.now(),
      title: written.title, titleEn: written.titleEn && written.titleEn !== written.title ? written.titleEn : undefined,
      scenes, visuals: written.scenes.map((s) => s.visual), public: body.public !== false, cast: publicCast(cast),
    };
    await storyStub(env, id).save(story, media);
    await userStub(env, `u:${userId}`).addOwned(id);
    if (story.public) await feed(env).feedAdd(storySummary(story));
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
    const cast = await loadCastRefs(store, story.cast);
    const scene = await addMedia(env, new URL(req.url).origin, id, story.scenes.length, next, { ...story, cast }, p.premium, media, trace);
    story.scenes.push(scene);
    story.visuals = [...(story.visuals || []), next.visual];
    await store.save(story, media);
    if (story.public) await feed(env).feedUpdate(id, { scenes: story.scenes });
    return json({ scene, usage: await usageOf(env, p, day), ...debugInfo(req, trace) });
  } catch (err) {
    console.error('continueStory failed', err.message);
    await refundAll(taken, day);
    return err instanceof ProviderBusyError ? fail(503, 'busy') : fail(500, 'generation_failed');
  }
}

async function report(req, env, userId, id) {
  const body = await req.json().catch(() => ({}));
  if (!ITEM_ID.test(id)) return json({ ok: true }); // sample stories live in the app
  await userStub(env, '__reports__').addReport({
    storyId: id, reason: String(body.reason || 'inappropriate').slice(0, 200), by: userId, at: Date.now(),
  });
  const hidden = await feed(env).feedReport(id, userId, num(env.REPORTS_TO_HIDE, 3));
  return json({ ok: true, hidden });
}

// ---------- community feed ----------
const ITEM_ID = /^[scd]-[a-f0-9]{20}$/;
const feed = (env) => userStub(env, '__feed__');

// A stable, anonymous tag for whoever made an item, so people can block a creator
// without the server revealing anyone's ID.
async function creatorTag(userId) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('creator:' + userId));
  return [...new Uint8Array(hash).slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function authorOf(env, userId) {
  if (!isAccount(userId)) return null;
  return (await profileStub(env, userId).getProfile())?.username || null;
}

// What the feed keeps about a story: everything needed to show and play it.
function storySummary(story) {
  const { owner, visuals, prompt, ...rest } = story;
  return { ...rest, kind: 'story', prompt };
}

function dramaSummary(d) {
  const first = d.episodes[0];
  return {
    id: d.id, kind: 'drama', lang: d.lang, genre: d.genre, style: d.style, romance: d.romance, spicy: d.spicy, author: d.author, creator: d.creator, likes: d.likes || 0,
    createdAt: d.createdAt, title: d.title, titleEn: d.titleEn, logline: d.logline, loglineEn: d.loglineEn, cast: d.cast,
    episodesMade: d.episodes.length, episodesTotal: d.plan.length,
    // The first episode's scenes, for the card's moving preview.
    scenes: first.scenes.map((s) => ({ text: s.lines.map((l) => l.text).join(' '), image: s.image })),
  };
}

async function getFeed(env, userId, url) {
  const langs = (url.searchParams.get('langs') || '').split(',').filter((l) => SUPPORTED_LANGS.includes(l));
  const before = Math.max(0, num(url.searchParams.get('before'), 0));
  const spicy = await spicyAllowed(env, userId);
  const all = await feed(env).feedList({ before });
  const items = all
    .filter((x) => (spicy || !x.spicy) && (!langs.length || langs.includes(x.lang)))
    .slice(0, 60)
    .map(({ reports, ...x }) => x);
  const liked = await userStub(env, `u:${userId}`).likedOf(items.map((x) => x.id));
  return json({ items, liked, next: all.length ? all[all.length - 1].createdAt : null }, 200, { 'Cache-Control': 'no-store' });
}

async function getStory(env, userId, id) {
  if (!/^s-[a-f0-9]{20}$/.test(id)) return fail(404, 'not_found');
  const story = await storyStub(env, id).getStory();
  if (!story) return fail(404, 'not_found');
  const mine = story.owner === userId;
  if (story.spicy && !mine && !(await spicyAllowed(env, userId))) return fail(403, 'spicy_only');
  const { owner, visuals, ...pub } = story;
  return json({ story: { ...pub, mine, likes: (await feed(env).feedGet(id))?.likes || 0 } });
}

async function like(req, env, userId, id) {
  if (!ITEM_ID.test(id)) return fail(404, 'not_found');
  const body = await req.json().catch(() => ({}));
  const on = body.on !== false;
  const changed = await userStub(env, `u:${userId}`).setLike(id, on);
  const likes = changed ? await feed(env).feedLike(id, on ? 1 : -1) : (await feed(env).feedGet(id))?.likes || 0;
  return json({ likes, on });
}

async function removeItem(env, id) {
  const store = storyStub(env, id);
  await feed(env).feedRemove(id);
  await store.deleteAll();
}

async function deleteItem(env, userId, id) {
  if (!ITEM_ID.test(id)) return fail(404, 'not_found');
  const item = await storyStub(env, id).getStory();
  if (!item) return json({ ok: true });
  if (item.owner !== userId) return fail(403, 'not_owner');
  await removeItem(env, id);
  await userStub(env, `u:${userId}`).removeOwned(id);
  return json({ ok: true });
}

// ---------- voices ----------
// Each line is spoken once, the first time anyone plays it, then saved with the story or drama.
// A daily cap keeps the voice service inside its quota; past it the app uses the device's voice.
async function tts(req, env, userId, id, key) {
  if (!ITEM_ID.test(id) || !/^(e\d{1,2}-s\d{1,2}-l\d{1,2}|s\d{1,2})$/.test(key)) return fail(404, 'not_found');
  const store = storyStub(env, id);
  // "v3": earlier recordings had the acting directions spoken out loud, so they're never reused.
  const file = `v3-${key}.wav`;
  const audioHeaders = { 'Content-Type': 'audio/wav', 'Cache-Control': 'public, max-age=31536000, immutable', ...CORS };
  const saved = await store.getMedia(file);
  if (saved) return new Response(saved.data, { headers: audioHeaders });

  const item = await store.getStory();
  if (!item) return fail(404, 'not_found');
  if (item.spicy && item.owner !== userId && !(await spicyAllowed(env, userId))) return fail(403, 'spicy_only');
  let text = '';
  let voice = NARRATOR_VOICE;
  const language = languageName(item.lang);
  let style = `Warm, intimate audiobook narrator. Native ${language} speaker. Natural, unhurried, expressive.`;
  if (key.startsWith('e')) {
    const [, e, sc, l] = key.match(/^e(\d+)-s(\d+)-l(\d+)$/).map(Number);
    const line = item.episodes?.[e - 1]?.scenes?.[sc]?.lines?.[l];
    if (!line) return fail(404, 'not_found');
    text = line.text;
    const i = (item.cast || []).findIndex((c) => c.name === line.who);
    if (i >= 0) {
      voice = item.cast[i].voice || castVoices(item.cast, item.id)[i];
    }
    style = actingStyle({ person: item.cast?.[i], line, scene: item.episodes[e - 1].scenes[sc], language });
  } else {
    text = item.scenes?.[Number(key.slice(1))]?.text || '';
    if (!text) return fail(404, 'not_found');
  }

  const day = today();
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const g = await userStub(env, '__voice__').consume(day, num(env.VOICE_DAILY_CAP, 1500), 'voice');
  if (!g.ok) return fail(429, 'voice_limit');
  const ipR = await userStub(env, `ip:${ip}`).consume(day, num(env.VOICE_PER_IP, 400), 'voice');
  if (!ipR.ok) { await userStub(env, '__voice__').refund(day, 'voice'); return fail(429, 'voice_limit'); }
  try {
    const audio = await speakLine(env, { text: text.slice(0, 600), voice, style });
    await store.putMedia(file, audio.type, audio.data);
    return new Response(audio.data, { headers: audioHeaders });
  } catch (err) {
    console.warn('voice failed', err.message);
    await userStub(env, '__voice__').refund(day, 'voice');
    await userStub(env, `ip:${ip}`).refund(day, 'voice');
    return fail(503, 'busy');
  }
}

// ---------- AI dramas ----------
const DRAMA_ID = /^d-[a-f0-9]{20}$/;

function publicDrama(d, userId) {
  const { owner, ...rest } = d;
  return { ...rest, mine: d.owner === userId };
}

async function addEpisodeMedia(env, origin, drama, n, episode, premium, media, trace) {
  const scenes = await Promise.all(episode.scenes.map(async (s, i) => {
    // Two shots per scene: the scene itself, and a close-up for its most emotional line.
    const [pic, close] = await Promise.all([paintDramaScene(env, drama, s, premium, trace), paintDramaClose(env, drama, s, premium, trace)]);
    const out = { ...s };
    if (close) {
      const name = `e${n}-s${i}-close.${extFor(close.type)}`;
      media.push({ name, ...close });
      out.close = `${origin}/media/${drama.id}/${name}`;
    }
    if (pic) {
      const name = `e${n}-s${i}.${extFor(pic.type)}`;
      media.push({ name, ...pic });
      out.image = `${origin}/media/${drama.id}/${name}`;
    }
    return out;
  }));
  return { n, title: episode.title, scenes };
}

async function createDrama(req, env, userId) {
  const body = await req.json().catch(() => null);
  if (!body) return fail(400, 'bad_json');
  const prompt = String(body.prompt || '').trim().slice(0, 400);
  const lang = SUPPORTED_LANGS.includes(body.lang) ? body.lang : null;
  const genre = DRAMA_GENRES.includes(body.genre) ? body.genre : 'romance';
  const style = STYLES.includes(body.style) ? body.style : 'cinematic';
  if (!prompt || !lang) return fail(400, 'bad_input');

  const p = await plan(env, userId);
  const day = today();
  const taken = [];
  const denied = await takeAllowance(env, req, p, day, taken);
  if (denied) { await refundAll(taken, day); return denied; }
  const trace = newTrace();
  try {
    const romance = romanceOf(body.romance);
    const spicy = body.spicy === true && (await spicyAllowed(env, userId));
    const episodes = p.premium ? num(env.PREMIUM_DRAMA_EPISODES, 10) : num(env.FREE_DRAMA_EPISODES, 6);
    const written = await writeDrama(env, { prompt, lang, genre, romance, spicy, episodes }, p.premium, trace);
    const id = 'd-' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const drama = {
      id, kind: 'drama', lang, genre, style, prompt, romance, spicy, owner: userId, author: await authorOf(env, userId), creator: await creatorTag(userId), likes: 0, createdAt: Date.now(),
      title: written.title, titleEn: written.titleEn, logline: written.logline, loglineEn: written.loglineEn,
      cast: written.cast, plan: written.plan, episodes: [], public: body.public !== false,
    };
    const media = [];
    const origin = new URL(req.url).origin;
    const best = p.premium || (await isMaker(req, env)); // official samples use the best picture model
    const cast = await paintCast(env, origin, id, written.cast, style, best, media, trace);
    drama.episodes.push(await addEpisodeMedia(env, origin, { ...drama, cast }, 1, written.episode, best, media, trace));
    const voices = castVoices(cast, id);
    drama.cast = publicCast(cast).map((c, i) => ({ ...c, voice: voices[i] }));
    await storyStub(env, id).save(drama, media);
    await userStub(env, `u:${userId}`).addOwned(id);
    if (drama.public) await feed(env).feedAdd(dramaSummary(drama));
    return json({ drama: publicDrama(drama, userId), usage: await usageOf(env, p, day), ...debugInfo(req, trace) }, 200, timing(trace));
  } catch (err) {
    console.error('createDrama failed', err.message);
    await refundAll(taken, day);
    return json({ error: err instanceof ProviderBusyError ? 'busy' : 'generation_failed', ...debugInfo(req, trace) }, err instanceof ProviderBusyError ? 503 : 500, timing(trace));
  }
}

// The repository's own tools (the Samples workflow) prove who they are with a hash of the Gemini
// key, which only the server and the repository's secrets know.
async function isMaker(req, env) {
  const sent = req.headers.get('X-Maker') || '';
  if (!/^[a-f0-9]{64}$/.test(sent) || !env.GEMINI_API_KEY) return false;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`storyverse-maker:${env.GEMINI_API_KEY}`));
  return sent === [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Film one scene as real video. The app calls this again every few seconds until it's ready.
// Clips cost real money, so they're for Premium members, with a daily limit each and in total.
async function filmScene(req, env, userId, id) {
  if (!DRAMA_ID.test(id)) return fail(404, 'not_found');
  const body = await req.json().catch(() => ({}));
  const ep = Number(body.ep);
  const n = Number(body.scene);
  const store = storyStub(env, id);
  const d = await store.getStory();
  const scene = Number.isInteger(ep) && Number.isInteger(n) ? d?.episodes?.[ep - 1]?.scenes?.[n] : null;
  if (!scene) return fail(404, 'not_found');
  if (d.owner !== userId) return fail(403, 'not_owner');
  if (scene.video) return json({ status: 'ready', video: scene.video });
  if (!videoReady(env)) return fail(503, 'video_unavailable');
  const maker = await isMaker(req, env);
  const p = await plan(env, userId);
  if (!p.premium && !maker) return fail(403, 'premium_only');

  const key = `e${ep}-s${n}`;
  const { mine, job } = await store.claimClip(key);
  if (!mine) {
    if (!job.id) return json({ status: 'filming' });
    const r = await checkClip(env, job.id);
    if (!r.done) return json({ status: 'filming' });
    if (!r.video) {
      console.warn('clip failed', r.error);
      // Only the request that clears the job gives the allowance back.
      if (await store.clearClip(key)) await refundClip(env, job.by, maker);
      return json({ error: 'video_failed', ...(maker ? { detail: r.error } : {}) }, 502);
    }
    const file = `clip-${key}.mp4`;
    await store.putLargeMedia(file, 'video/mp4', r.video.data);
    const url = `${new URL(req.url).origin}/media/${id}/${file}`;
    await store.finishClip(ep, n, url);
    await store.clearClip(key);
    return json({ status: 'ready', video: url });
  }

  const day = today();
  const user = p.user;
  if (!maker) {
    const own = await user.consume(day, num(env.PREMIUM_DAILY_CLIPS, 5), 'clip');
    if (!own.ok) { await store.clearClip(key); return fail(429, 'clip_limit'); }
  }
  const all = await userStub(env, '__video__').consume(day, num(env.VIDEO_DAILY_CAP, 60), 'clip');
  if (!all.ok) { await store.clearClip(key); if (!maker) await user.refund(day, 'clip'); return fail(429, 'clip_limit'); }
  try {
    const picture = scene.image ? await store.getMedia(scene.image.split('/').pop()) : null;
    if (!picture) throw Object.assign(new Error('scene has no picture'), { code: 'video_failed' });
    const { job: jobId, seconds } = await startClip(env, { drama: d, scene, picture: { type: picture.type, data: new Uint8Array(picture.data) } });
    await store.setClipJob(key, jobId, { userId, day });
    return json({ status: 'filming', seconds });
  } catch (err) {
    console.error('filmScene failed', err.message);
    await store.clearClip(key);
    await refundClip(env, { userId, day }, maker);
    return json({ error: err.code || 'video_failed', ...(maker ? { detail: err.message } : {}) }, 503);
  }
}
async function refundClip(env, by, maker) {
  if (!by) return;
  await userStub(env, '__video__').refund(by.day, 'clip');
  if (!maker) await userStub(env, `u:${by.userId}`).refund(by.day, 'clip');
}

async function getDrama(env, userId, id) {
  if (!DRAMA_ID.test(id)) return fail(404, 'not_found');
  const d = await storyStub(env, id).getStory();
  if (!d) return fail(404, 'not_found');
  if (d.spicy && d.owner !== userId && !(await spicyAllowed(env, userId))) return fail(403, 'spicy_only');
  return json({ drama: { ...publicDrama(d, userId), likes: (await feed(env).feedGet(id))?.likes || 0 } });
}

async function nextEpisode(req, env, userId, id) {
  if (!DRAMA_ID.test(id)) return fail(404, 'not_found');
  const store = storyStub(env, id);
  const d = await store.getStory();
  if (!d) return fail(404, 'not_found');
  if (d.owner !== userId) return fail(403, 'not_owner');
  if (d.episodes.length >= d.plan.length) return fail(400, 'finished');
  const p = await plan(env, userId);
  const day = today();
  const taken = [];
  const denied = await takeAllowance(env, req, p, day, taken);
  if (denied) { await refundAll(taken, day); return denied; }
  const trace = newTrace();
  try {
    if (d.spicy && !(await spicyAllowed(env, userId))) d.spicy = false;
    const n = d.episodes.length + 1;
    const written = await writeEpisode(env, d, n, p.premium, trace);
    const media = [];
    const cast = await loadCastRefs(store, d.cast);
    const episode = await addEpisodeMedia(env, new URL(req.url).origin, { ...d, cast }, n, written, p.premium || (await isMaker(req, env)), media, trace);
    d.episodes.push(episode);
    await store.save(d, media);
    if (d.public) await feed(env).feedUpdate(id, { episodesMade: d.episodes.length, updatedAt: Date.now() });
    return json({ episode, usage: await usageOf(env, p, day), ...debugInfo(req, trace) }, 200, timing(trace));
  } catch (err) {
    console.error('nextEpisode failed', err.message);
    await refundAll(taken, day);
    return json({ error: err instanceof ProviderBusyError ? 'busy' : 'generation_failed', ...debugInfo(req, trace) }, err instanceof ProviderBusyError ? 503 : 500, timing(trace));
  }
}

async function media(req, env, storyId, name) {
  if (!/^[A-Za-z0-9-]{1,40}$/.test(storyId) || !/^[a-z0-9.-]{1,40}$/.test(name)) return new Response('Not found', { status: 404, headers: CORS });
  const item = await storyStub(env, storyId).getMedia(name);
  if (!item) return new Response('Not found', { status: 404, headers: CORS });
  const headers = { 'Content-Type': item.type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Accept-Ranges': 'bytes', ...CORS };
  // iPhones only play video when the server can send part of a file.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('Range') || '');
  if (range && (range[1] || range[2])) {
    const bytes = new Uint8Array(item.data);
    const size = bytes.length;
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
    return new Response(bytes.slice(start, end + 1), { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}` } });
  }
  return new Response(item.data, { headers });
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
  const profile = {
    ...old, name: String(body.name ?? old.name ?? '').trim().slice(0, 60), username, birthYear, adult, prefs, updatedAt: Date.now(),
    bio: String(body.bio ?? old.bio ?? '').trim().slice(0, 160),
    link: body.link !== undefined ? cleanLink(body.link) : old.link || '',
    socials: body.socials !== undefined ? cleanSocials(body.socials) : old.socials || {},
  };
  if (body.link && !profile.link) return fail(400, 'bad_link');
  await store.setProfile(profile);
  return json({ profile });
}

// A link in the bio: http(s) only, so it can't run code when tapped.
function cleanLink(v) {
  const raw = String(v || '').trim().slice(0, 200);
  if (!raw) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return ['http:', 'https:'].includes(u.protocol) && u.hostname.includes('.') ? u.href : '';
  } catch { return ''; }
}
const HANDLE = /^[A-Za-z0-9_.]{1,30}$/;
function cleanSocials(v) {
  const out = {};
  for (const k of ['tiktok', 'instagram', 'x']) {
    const h = String(v?.[k] || '').trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?(tiktok\.com\/@?|instagram\.com\/|x\.com\/|twitter\.com\/)/i, '').replace(/\/.*$/, '');
    if (HANDLE.test(h)) out[k] = h;
  }
  return out;
}

// Profile picture: an uploaded image (the app shrinks it to 512x512 first) or one made by AI.
async function setAvatar(req, env, userId) {
  if (!isAccount(userId)) return fail(403, 'account_required');
  const body = await req.json().catch(() => null);
  if (!body) return fail(400, 'bad_json');
  const store = profileStub(env, userId);
  const prof = await store.getProfile();
  if (!prof) return fail(400, 'no_profile');
  let pic = null;
  const p = await plan(env, userId);
  const day = today();
  const taken = [];
  if (typeof body.image === 'string') {
    const b64 = body.image.replace(/^data:image\/[a-z]+;base64,/, '');
    if (b64.length > 600000) return fail(413, 'too_big');
    let data;
    try { data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); } catch { return fail(400, 'bad_image'); }
    const type = imageType(data);
    const ok = (data[0] === 0xff && data[1] === 0xd8) || type !== 'image/jpeg';
    if (!ok || data.length < 100) return fail(400, 'bad_image');
    pic = { type, data };
  } else if (typeof body.describe === 'string' && body.describe.trim()) {
    const denied = await takeAllowance(env, req, p, day, taken);
    if (denied) { await refundAll(taken, day); return denied; }
    const style = STYLES.includes(body.style) ? body.style : 'anime';
    pic = await paintHeadshot(env, { name: 'a profile picture', look: `an adult, ${String(body.describe).slice(0, 300)}`, style }, p.premium);
    if (!pic) { await refundAll(taken, day); return fail(503, 'busy'); }
  } else return fail(400, 'bad_input');
  const id = `p-${await creatorTag(userId)}`;
  const name = `avatar-${Date.now()}.${extFor(pic.type)}`;
  await storyStub(env, id).putMedia(name, pic.type, pic.data);
  const profile = { ...prof, avatar: `${new URL(req.url).origin}/media/${id}/${name}`, updatedAt: Date.now() };
  await store.setProfile(profile);
  return json({ profile, usage: await usageOf(env, p, day) });
}

// Someone's public page: their profile and their public stories and dramas.
async function publicProfile(env, userId, name) {
  const n = String(name || '').toLowerCase();
  if (!USERNAME.test(n)) return fail(404, 'not_found');
  const owner = await userStub(env, '__usernames__').usernameOwner(n);
  if (!owner) return fail(404, 'not_found');
  const ownerState = profileStub(env, owner);
  const prof = await ownerState.getProfile();
  if (!prof) return fail(404, 'not_found');
  const spicy = await spicyAllowed(env, userId);
  const ids = (await ownerState.listOwned()).filter((id) => /^[sd]-/.test(id)).slice(-120);
  const items = [];
  for (const id of ids) {
    const it = await feed(env).feedGet(id);
    if (it && !it.hidden && (spicy || !it.spicy)) { const { reports, ...x } = it; items.push(x); }
  }
  items.sort((a, b) => b.createdAt - a.createdAt);
  return json({
    user: { username: prof.username, name: prof.name || '', bio: prof.bio || '', link: prof.link || '', socials: prof.socials || {}, avatar: prof.avatar || null, me: owner === userId },
    items: items.slice(0, 60),
    likes: items.reduce((n2, x) => n2 + (x.likes || 0), 0),
  });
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
  await storyStub(env, `p-${await creatorTag(userId)}`).deleteAll();
  // Everything they made goes too: stories, dramas, characters and chats.
  const owned = await store.listOwned();
  for (const id of owned) { await removeItem(env, id); await store.removeOwned(id); }
  return json({ ok: true, deleted: owned.length });
}

// After signing up, the app hands over what the person made as a guest.
async function claim(req, env, userId) {
  if (!isAccount(userId)) return fail(403, 'account_required');
  const body = await req.json().catch(() => ({}));
  const from = String(body.installId || '');
  if (!USER_ID.test(from) || isAccount(from)) return fail(400, 'bad_input');
  const ids = [...(Array.isArray(body.stories) ? body.stories : []), ...(Array.isArray(body.characters) ? body.characters : []), ...(Array.isArray(body.dramas) ? body.dramas : [])]
    .filter((x) => typeof x === 'string' && ITEM_ID.test(x)).slice(0, 500);
  let moved = 0;
  const me = userStub(env, `u:${userId}`);
  const guest = userStub(env, `u:${from}`);
  for (const id of ids) {
    if (await storyStub(env, id).transferOwner(from, userId)) { moved++; await me.addOwned(id); await guest.removeOwned(id); }
  }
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
    let face = null;
    if (!seed) {
      const origin = new URL(req.url).origin;
      // A face first, then the full portrait drawn from it, so later chat pictures match.
      const head = await paintHeadshot(env, { name: c.name, look: `an adult, ${c.appearance}`, style }, p.premium, trace);
      if (head) {
        const name = `face.${extFor(head.type)}`;
        media.push({ name, ...head });
        face = `${origin}/media/${id}/${name}`;
      }
      const pic = await paintCharacter(env, c, style, p.premium, trace, head);
      if (pic) {
        const name = `portrait.${extFor(pic.type)}`;
        media.push({ name, ...pic });
        image = `${origin}/media/${id}/${name}`;
      }
    }
    const character = { id, ...c, lang, style, image, face, seedId: seed, owner: userId, createdAt: Date.now() };
    const store = charStub(env, id);
    await store.save(character, media);
    await store.saveChat({ messages: [], persona: '', memory: '' });
    await userStub(env, `u:${userId}`).addOwned(id);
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
    const faceFile = owned.c.face ? owned.c.face.split('/').pop() : null;
    const faceItem = faceFile ? await owned.store.getMedia(faceFile) : null;
    const ref = faceItem ? { type: faceItem.type, data: new Uint8Array(faceItem.data) } : null;
    const pic = await paintChatScene(env, owned.c, last, owned.c.style, p.premium, trace, ref);
    if (!pic) throw new ProviderBusyError('no picture');
    const name = `chat-${Date.now()}.${extFor(pic.type)}`;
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
      if (parts[0] === 'media' && parts.length === 3 && req.method === 'GET') return await media(req, env, parts[1], parts[2]);
      // `features` lets tools check what this server can do (scripts/make-samples.mjs needs cast portraits).
      if (url.pathname === '/api/health') return json({ ok: true, features: ['cast-portraits', 'profiles', 'acting-v3', ...(videoReady(env) ? ['video'] : [])] });
      if (url.pathname === '/api/ads/ssv' && req.method === 'GET') return await adCallback(env, url);

      if (url.pathname === '/api/admin/reports') {
        if (!env.ADMIN_TOKEN || req.headers.get('Authorization') !== `Bearer ${env.ADMIN_TOKEN}`) return fail(401, 'unauthorized');
        return json({ reports: await userStub(env, '__reports__').listReports() });
      }
      if ((url.pathname === '/api/admin/remove' || url.pathname === '/api/admin/restore') && req.method === 'POST') {
        if (!env.ADMIN_TOKEN || req.headers.get('Authorization') !== `Bearer ${env.ADMIN_TOKEN}`) return fail(401, 'unauthorized');
        const { id } = await req.json().catch(() => ({}));
        if (!ITEM_ID.test(String(id))) return fail(400, 'bad_input');
        if (url.pathname.endsWith('remove')) await removeItem(env, id); else await feed(env).feedRestore(id);
        return json({ ok: true });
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
      if (url.pathname === '/api/profile/avatar' && req.method === 'POST') return await setAvatar(req, env, userId);
      if (parts[0] === 'api' && parts[1] === 'users' && parts.length === 3 && req.method === 'GET') return await publicProfile(env, userId, decodeURIComponent(parts[2]));
      if (parts[0] === 'api' && parts[1] === 'username' && parts.length === 3 && req.method === 'GET') return await usernameFree(env, userId, decodeURIComponent(parts[2]));
      if (url.pathname === '/api/account/claim' && req.method === 'POST') return await claim(req, env, userId);
      if (url.pathname === '/api/account/delete' && req.method === 'POST') return await deleteAccount(env, userId);

      if (url.pathname === '/api/me' && req.method === 'GET') {
        const p = await plan(env, userId, { fresh: url.searchParams.has('refresh') });
        return json({ ...(await usageOf(env, p, today())), maxScenes: p.maxScenes });
      }
      if (url.pathname === '/api/ads/claim' && req.method === 'POST') return await claimAd(env, userId);
      if (url.pathname === '/api/stories' && req.method === 'POST') return await createStory(req, env, userId);
      if (url.pathname === '/api/feed' && req.method === 'GET') return await getFeed(env, userId, url);
      if (url.pathname === '/api/dramas' && req.method === 'POST') return await createDrama(req, env, userId);
      if (parts[0] === 'api' && parts[1] === 'dramas' && parts.length === 3 && req.method === 'GET') return await getDrama(env, userId, parts[2]);
      if (parts[0] === 'api' && parts[1] === 'dramas' && parts[3] === 'next' && parts.length === 4 && req.method === 'POST') return await nextEpisode(req, env, userId, parts[2]);
      if (parts[0] === 'api' && parts[1] === 'stories' && parts.length === 3 && req.method === 'GET') return await getStory(env, userId, parts[2]);
      if (parts[0] === 'api' && parts[1] === 'dramas' && parts[3] === 'film' && parts.length === 4 && req.method === 'POST') return await filmScene(req, env, userId, parts[2]);
      if (parts[0] === 'api' && parts[1] === 'tts' && parts.length === 4 && req.method === 'GET') return await tts(req, env, userId, parts[2], parts[3]);
      if (parts[0] === 'api' && parts[1] === 'items' && parts.length === 4 && req.method === 'POST') {
        if (parts[3] === 'like') return await like(req, env, userId, parts[2]);
        if (parts[3] === 'report') return await report(req, env, userId, parts[2]);
        if (parts[3] === 'delete') return await deleteItem(env, userId, parts[2]);
      }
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
