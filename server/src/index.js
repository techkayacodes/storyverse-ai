// Storyverse API (Cloudflare Worker).
//
//   GET  /api/me                      plan and today's usage
//   POST /api/stories                 write a new story with pictures and narration
//   POST /api/stories/:id/continue    add a scene to your own story
//   POST /api/stories/:id/report      flag a story for review
//   GET  /api/admin/reports           moderation queue (needs ADMIN_TOKEN)
//   GET  /media/:storyId/:file        pictures and audio
//
// The app sends its install ID in the X-User-Id header. RevenueCat uses the same ID,
// so a subscription bought on any platform unlocks premium here.

import { writeStory, writeNextScene, paintScene, narrateScene, ProviderBusyError, SUPPORTED_LANGS, newTrace } from './ai.js';
import { isPremium } from './billing.js';
export { UserState, StoryStore } from './state.js';

const GENRES = ['fantasy', 'scifi', 'romance', 'mystery', 'adventure', 'comedy'];
const STYLES = ['watercolor', 'anime', 'cinematic', 'storybook'];
const USER_ID = /^[A-Za-z0-9_-]{16,64}$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-User-Id',
  'Access-Control-Max-Age': '86400',
};

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra },
});
const timing = (trace) => ({ 'Server-Timing': trace.header(), 'Access-Control-Expose-Headers': 'Server-Timing' });
const fail = (status, error, extra = {}) => json({ error, ...extra }, status);
const today = () => new Date().toISOString().slice(0, 10);
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

const userStub = (env, name) => env.USERS.get(env.USERS.idFromName(name));
const storyStub = (env, id) => env.STORIES.get(env.STORIES.idFromName(id));

async function plan(env, userId, opts) {
  const user = userStub(env, `u:${userId}`);
  const premium = await isPremium(env, userId, user, opts);
  return {
    user, premium,
    limit: premium ? num(env.PREMIUM_DAILY_STORIES, 40) : num(env.FREE_DAILY_STORIES, 3),
    maxScenes: premium ? num(env.PREMIUM_MAX_SCENES, 8) : num(env.FREE_MAX_SCENES, 5),
  };
}

// Charge one story against the user's, the IP's and (for free users) the global allowance.
// Returns null when allowed, or an error Response.
async function takeAllowance(env, req, p, day, taken) {
  const r = await p.user.consume(day, p.limit);
  if (!r.ok) return fail(429, 'daily_limit', { used: r.used, limit: r.limit, premium: p.premium });
  taken.push(p.user);
  if (p.premium) return null;

  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const ipState = userStub(env, `ip:${ip}`);
  const ipR = await ipState.consume(day, num(env.FREE_DAILY_PER_IP, 10));
  if (!ipR.ok) return fail(429, 'daily_limit', { used: r.used, limit: r.limit, premium: false });
  taken.push(ipState);

  const global = userStub(env, '__global__');
  const gR = await global.consume(day, num(env.GLOBAL_FREE_DAILY_CAP, 300));
  if (!gR.ok) return fail(503, 'free_capacity', { premium: false });
  taken.push(global);
  return null;
}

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
  if (denied) { await Promise.all(taken.map((s) => s.refund(day))); return denied; }

  const trace = newTrace();
  try {
    const written = await writeStory(env, { prompt, lang, genre, scenes: sceneCount }, p.premium, trace);
    const id = 's-' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const origin = new URL(req.url).origin;
    const meta = { lang, genre, style };
    const media = [];
    const scenes = await Promise.all(written.scenes.map((s, i) => addMedia(env, origin, id, i, s, meta, p.premium, media, trace)));
    const story = {
      id, lang, genre, style, owner: userId, author: null, likes: 0, createdAt: Date.now(),
      title: written.title, titleEn: written.titleEn && written.titleEn !== written.title ? written.titleEn : undefined,
      scenes, visuals: written.scenes.map((s) => s.visual),
    };
    await storyStub(env, id).save(story, media);
    const { owner, visuals, ...publicStory } = story;
    return json({ story: { ...publicStory, mine: true }, usage: { used: (await p.user.used(day)), limit: p.limit, premium: p.premium } }, 200, timing(trace));
  } catch (err) {
    console.error('createStory failed', err.message);
    await Promise.all(taken.map((s) => s.refund(day)));
    return json({ error: err instanceof ProviderBusyError ? 'busy' : 'generation_failed' }, err instanceof ProviderBusyError ? 503 : 500, timing(trace));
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
  if (denied) { await Promise.all(taken.map((s) => s.refund(day))); return denied; }

  const trace = newTrace();
  try {
    const next = await writeNextScene(env, story, p.premium, trace);
    const media = [];
    const scene = await addMedia(env, new URL(req.url).origin, id, story.scenes.length, next, story, p.premium, media, trace);
    story.scenes.push(scene);
    story.visuals = [...(story.visuals || []), next.visual];
    await store.save(story, media);
    return json({ scene, usage: { used: (await p.user.used(day)), limit: p.limit, premium: p.premium } });
  } catch (err) {
    console.error('continueStory failed', err.message);
    await Promise.all(taken.map((s) => s.refund(day)));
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

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);

    try {
      if (parts[0] === 'media' && parts.length === 3 && req.method === 'GET') return await media(env, parts[1], parts[2]);
      if (url.pathname === '/api/health') return json({ ok: true });

      if (url.pathname === '/api/admin/reports') {
        if (!env.ADMIN_TOKEN || req.headers.get('Authorization') !== `Bearer ${env.ADMIN_TOKEN}`) return fail(401, 'unauthorized');
        return json({ reports: await userStub(env, '__reports__').listReports() });
      }

      const userId = req.headers.get('X-User-Id') || '';
      if (!USER_ID.test(userId)) return fail(400, 'missing_user_id');

      if (url.pathname === '/api/me' && req.method === 'GET') {
        const p = await plan(env, userId, { fresh: url.searchParams.has('refresh') });
        return json({ premium: p.premium, used: await p.user.used(today()), limit: p.limit, maxScenes: p.maxScenes });
      }
      if (url.pathname === '/api/stories' && req.method === 'POST') return await createStory(req, env, userId);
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
