// AI providers. Free users: Gemini free tier (text) + Cloudflare Workers AI (images, voice).
// Premium users: a stronger text model (paid Gemini key, or OpenAI) and more image steps.
// If Gemini fails or is out of quota, text falls back to a Workers AI model.

const LANGUAGE_NAMES = {
  en: 'English', zh: 'Simplified Chinese', hi: 'Hindi', es: 'Spanish', fr: 'French', ar: 'Arabic',
  bn: 'Bengali', pt: 'Portuguese', ru: 'Russian', ur: 'Urdu', id: 'Indonesian', de: 'German',
  ja: 'Japanese', sw: 'Swahili', tr: 'Turkish', ko: 'Korean', vi: 'Vietnamese', it: 'Italian',
  tl: 'Filipino', fa: 'Persian',
};
export const SUPPORTED_LANGS = Object.keys(LANGUAGE_NAMES);


export const STYLE_PROMPTS = {
  watercolor: 'soft watercolor painting, gentle washes, paper texture',
  anime: 'vibrant anime illustration, clean line art, cel shading',
  cinematic: 'cinematic film still, dramatic lighting, shallow depth of field',
  storybook: "warm children's storybook illustration, gouache, cozy",
};

export class ProviderBusyError extends Error {}

// Per-request diagnostics: how long each step took and why steps failed. Sent back in the
// Server-Timing header so problems show up without access to the Cloudflare logs.
export function newTrace() {
  const marks = [];
  return {
    marks,
    async step(name, fn) {
      const t0 = Date.now();
      try { const r = await fn(); marks.push({ name, ms: Date.now() - t0, ok: r != null }); return r; }
      catch (err) { marks.push({ name, ms: Date.now() - t0, ok: false, err: String(err.message || err).slice(0, 300) }); throw err; }
    },
    header() {
      // Header values must be plain ASCII: drop anything else from error messages.
      const clean = (x) => String(x).replace(/[^\x20-\x7E]/g, ' ').replace(/["\\]/g, '').slice(0, 120);
      return marks.map((m, i) => `${m.name.replace(/[^a-z0-9_-]/gi, '')}-${i};dur=${m.ms};desc="${m.ok ? 'ok' : 'fail ' + clean(m.err || '')}"`).join(', ');
    },
  };
}

// Give up on a slow AI call instead of keeping the user waiting.
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const SYSTEM = `You write short illustrated stories for a family-friendly story app used worldwide.
Rules: no sexual content, no graphic violence, no hate, nothing harmful to children.
If the idea asks for any of that, write a gentle, safe story inspired by its harmless parts instead.
Write natively in the requested language, with natural idioms. Never translate from English.
Reply with JSON only.`;

// Spicy mode (adults who opted in): steamier romance, but the hard limits never change.
const SPICY_SYSTEM = `You write short illustrated romance stories for adult readers (18+) of a story app used worldwide.
Romance can be steamy: chemistry, longing, tension, flirting, passionate kisses, a sensual atmosphere.
Hard limits: never describe sexual acts, nudity or genitals; when a scene heads there, cut away (fade to black) and continue afterwards. Everyone in a romantic or sensual scene is an adult (18+). No non-consent, no incest, no graphic violence, no hate.
If the idea asks for anything beyond these limits, write the closest version that stays within them.
Write natively in the requested language, with natural idioms. Never translate from English.
Reply with JSON only.`;

export const storySystem = (spicy) => (spicy ? SPICY_SYSTEM : SYSTEM);

// How the romance preference is described to the model.
export const ROMANCE_TEXT = {
  mf: 'a romance between a man and a woman',
  mm: "a romance between two men (boys' love)",
  ff: "a romance between two women (girls' love)",
  bi: 'a love story with a bisexual lead',
  none: 'no romance at all; focus on friendship, family or adventure',
  any: '',
};

function storyPrompt({ prompt, lang, genre, scenes, romance }) {
  return `Write a ${genre} story in ${LANGUAGE_NAMES[lang]} with exactly ${scenes} scenes, based on this idea:
"""${prompt}"""
${ROMANCE_TEXT[romance] ? `If the story has romance, make it ${ROMANCE_TEXT[romance]}.\n` : ''}
Each scene is 1 to 3 short sentences that will be shown as a caption over a picture.
Return JSON: {"title": string in ${LANGUAGE_NAMES[lang]}, "titleEn": English title,
"scenes": [{"text": scene text in ${LANGUAGE_NAMES[lang]}, "en": English translation, "visual": English description of the picture for this scene, same characters described consistently}]}`;
}

function continuePrompt(story) {
  const so_far = story.scenes.map((s, i) => `${i + 1}. ${s.text}`).join('\n');
  return `Here is a ${story.genre} story in ${LANGUAGE_NAMES[story.lang]} titled "${story.title}":
${so_far}

Write the next scene (1 to 3 short sentences) in ${LANGUAGE_NAMES[story.lang]}.
Return JSON: {"text": string, "en": English translation, "visual": English description of the picture}`;
}

const STORY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    titleEn: { type: 'STRING' },
    scenes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { text: { type: 'STRING' }, en: { type: 'STRING' }, visual: { type: 'STRING' } },
        required: ['text', 'en', 'visual'],
      },
    },
  },
  required: ['title', 'titleEn', 'scenes'],
};
const SCENE_SCHEMA = STORY_SCHEMA.properties.scenes.items;

async function fetchWithTimeout(url, init, ms = 45000) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
  } catch (err) {
    throw new ProviderBusyError(`${new URL(url).hostname} ${err.name === 'TimeoutError' ? 'timed out' : err.message}`);
  }
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { /* fall through */ }
  const m = String(text).match(/\{[\s\S]*\}/);
  if (m) return JSON.parse(m[0]);
  throw new Error('Model did not return JSON');
}

// Each provider takes a system instruction and a conversation ([{ role: 'user'|'assistant', content }]).
// With `schema` (Gemini) or `json: true` the reply is parsed as JSON; otherwise plain text is returned.
async function gemini(env, { key, model, system, messages, schema, json }) {
  const res = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: json
        ? { responseMimeType: 'application/json', ...(schema ? { responseSchema: schema } : {}), temperature: 0.9 }
        : { temperature: 0.95, maxOutputTokens: 900 },
    }),
  });
  if (res.status === 429 || res.status >= 500) throw new ProviderBusyError(`Gemini ${res.status}`);
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  if (!text) throw new Error(`Gemini returned no text (${data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason || 'unknown'})`);
  return json ? parseJson(text) : text.trim();
}

async function openai(env, { system, messages, json }) {
  const res = await fetchWithTimeout('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: env.OPENAI_PREMIUM_MODEL,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: [{ role: 'system', content: system }, ...messages],
    }),
  });
  if (res.status === 429 || res.status >= 500) throw new ProviderBusyError(`OpenAI ${res.status}`);
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content || '';
  return json ? parseJson(text) : text.trim();
}

async function workersText(env, { system, messages, json }) {
  const out = await withTimeout(env.AI.run(env.FALLBACK_TEXT_MODEL, {
    messages: [{ role: 'system', content: system }, ...messages],
    max_tokens: 2048,
  }), 60000, 'fallback text');
  const text = typeof out.response === 'string' ? out.response : JSON.stringify(out.response);
  return json ? parseJson(text) : String(text).trim();
}

// Try providers in order; the first that succeeds wins.
export async function generate(env, { premium, system = SYSTEM, messages, schema, json = false, trace, label = 'text' }) {
  const args = { system, messages, schema, json };
  const attempts = [];
  if (premium && env.OPENAI_API_KEY && env.OPENAI_PREMIUM_MODEL) attempts.push([`${label}_openai`, () => openai(env, args)]);
  if (premium && env.GEMINI_PREMIUM_API_KEY) attempts.push([`${label}_gemini_premium`, () => gemini(env, { ...args, key: env.GEMINI_PREMIUM_API_KEY, model: env.PREMIUM_TEXT_MODEL })]);
  if (env.GEMINI_API_KEY) attempts.push([`${label}_gemini`, () => gemini(env, { ...args, key: env.GEMINI_API_KEY, model: env.FREE_TEXT_MODEL })]);
  attempts.push([`${label}_workers_ai`, () => workersText(env, args)]);

  let lastErr;
  for (const [name, attempt] of attempts) {
    try { return await (trace ? trace.step(name, attempt) : attempt()); } catch (err) { lastErr = err; console.warn(name, 'failed:', err.message); }
  }
  throw lastErr instanceof ProviderBusyError ? lastErr : new ProviderBusyError(lastErr?.message || 'no text provider');
}


export const languageName = (code) => LANGUAGE_NAMES[code] || 'English';

function cleanScene(s) {
  return { text: String(s.text || '').slice(0, 600), en: String(s.en || '').slice(0, 600), visual: String(s.visual || '').slice(0, 600) };
}

export async function writeStory(env, input, premium, trace) {
  if (env.MOCK_AI) return mockStory(input);
  const out = await generate(env, { premium, system: storySystem(input.spicy), messages: [{ role: 'user', content: storyPrompt(input) }], schema: STORY_SCHEMA, json: true, trace });
  const scenes = (out.scenes || []).slice(0, input.scenes).map(cleanScene).filter((s) => s.text);
  if (!scenes.length) throw new Error('Story had no scenes');
  return { title: String(out.title || input.prompt).slice(0, 120), titleEn: String(out.titleEn || '').slice(0, 120), scenes };
}

export async function writeNextScene(env, story, premium, trace) {
  if (env.MOCK_AI) return { text: `${story.title} — ${story.scenes.length + 1}`, en: 'Next scene', visual: 'next' };
  return cleanScene(await generate(env, { premium, system: storySystem(story.spicy), messages: [{ role: 'user', content: continuePrompt(story) }], schema: SCENE_SCHEMA, json: true, trace }));
}

// One picture per scene. Returns JPEG bytes, or null if the image service is out of quota
// (the app then shows its procedural art for that scene).
export async function paintScene(env, { visual, style, genre, prompt }, premium, trace) {
  if (env.MOCK_AI) return { type: 'image/png', data: MOCK_PNG() };
  const run = async () => {
    const out = await withTimeout(env.AI.run(env.IMAGE_MODEL, {
      prompt: prompt || `${visual}. ${genre} mood. ${STYLE_PROMPTS[style] || ''}. Characters fully clothed. No text, no letters, no watermark.`,
      steps: Number(premium ? env.PREMIUM_IMAGE_STEPS : env.FREE_IMAGE_STEPS),
    }), 40000, 'image');
    if (!out?.image) throw new Error('no image in response');
    return { type: 'image/jpeg', data: base64ToBytes(out.image) };
  };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try { return await (trace ? trace.step('image', run) : run()); }
    catch (err) { console.warn('image attempt', attempt, 'failed:', err.message); }
  }
  return null;
}

// Narration, for the languages the free voice supports. Returns MP3 bytes or null.
export async function narrateScene(env, { text, lang }, premium, trace) {
  const langs = String(env.TTS_LANGS || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (env.MOCK_AI || !env.TTS_MODEL || !langs.includes(lang)) return null;
  if (env.TTS_PREMIUM_ONLY === '1' && !premium) return null;
  const run = async () => {
    const out = await withTimeout(env.AI.run(env.TTS_MODEL, { text }), 25000, 'voice');
    // Depending on the model version the audio comes back as base64 or as raw bytes.
    if (typeof out?.audio === 'string') return { type: 'audio/mpeg', data: base64ToBytes(out.audio) };
    if (out instanceof ReadableStream) return { type: 'audio/mpeg', data: new Uint8Array(await new Response(out).arrayBuffer()) };
    if (out instanceof ArrayBuffer || ArrayBuffer.isView(out)) return { type: 'audio/mpeg', data: new Uint8Array(out.buffer || out) };
    throw new Error('no audio in response: ' + Object.keys(out || {}).join(','));
  };
  try { return await (trace ? trace.step('voice', run) : run()); }
  catch (err) { console.warn('voice failed:', err.message); return null; }
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// ---- mock mode, for local development and tests without any API keys ----
function mockStory({ prompt, scenes }) {
  return {
    title: `Mock: ${prompt.slice(0, 40)}`,
    titleEn: `Mock: ${prompt.slice(0, 40)}`,
    scenes: Array.from({ length: scenes }, (_, i) => ({ text: `Scene ${i + 1} about ${prompt}`, en: `Scene ${i + 1}`, visual: 'mock' })),
  };
}
// 1x1 purple PNG.
const MOCK_PNG = () => base64ToBytes('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
