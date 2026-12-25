// AI Dramas: short vertical drama series. A drama has a cast, a plan for every episode, and
// episodes made one at a time. Each episode is a few scenes, each with a picture and spoken lines.
import { generate, storySystem, ROMANCE_TEXT, STYLE_PROMPTS, paint, refNote, languageName } from './ai.js';

export const DRAMA_GENRES = ['romance', 'mystery', 'fantasy', 'scifi', 'thriller', 'comedy', 'family', 'revenge'];

const LINE = {
  type: 'OBJECT',
  properties: { who: { type: 'STRING' }, text: { type: 'STRING' }, en: { type: 'STRING' }, how: { type: 'STRING' } },
  required: ['who', 'text', 'en', 'how'],
};
const SCENE = {
  type: 'OBJECT',
  properties: { visual: { type: 'STRING' }, lines: { type: 'ARRAY', items: LINE }, closeLine: { type: 'INTEGER' }, closeVisual: { type: 'STRING' } },
  required: ['visual', 'lines', 'closeLine', 'closeVisual'],
};
const EPISODE = {
  type: 'OBJECT',
  properties: { title: { type: 'STRING' }, scenes: { type: 'ARRAY', items: SCENE } },
  required: ['title', 'scenes'],
};
const DRAMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' }, titleEn: { type: 'STRING' }, logline: { type: 'STRING' }, loglineEn: { type: 'STRING' },
    cast: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { name: { type: 'STRING' }, gender: { type: 'STRING' }, role: { type: 'STRING' }, look: { type: 'STRING' } },
        required: ['name', 'gender', 'role', 'look'],
      },
    },
    plan: { type: 'ARRAY', items: { type: 'OBJECT', properties: { title: { type: 'STRING' }, summary: { type: 'STRING' }, summaryEn: { type: 'STRING' } }, required: ['title', 'summary', 'summaryEn'] } },
    episode: EPISODE,
  },
  required: ['title', 'titleEn', 'logline', 'loglineEn', 'cast', 'plan', 'episode'],
};

const RULES = `This is a short vertical drama for a phone screen, like the hit mobile short dramas: big emotions, a strong hook, twists, and every episode except the last ends on a cliffhanger.
Make it believable and easy to follow for someone who knows nothing about it:
- The first scene of episode 1 opens with a short Narrator line that sets up who, where and what is at stake (for example "Seoul. Mina has 30 days to save her family's bakery.").
- People talk like real people in that place and time: natural, specific, with clear motives. No vague mystery talk, no speeches.
- Every scene shows one clear event, and the viewer always knows who wants what and why.
- Use names in dialogue now and then, so viewers learn who is who.
All characters are original and fictional (no real people, no characters from existing books, films, games or anime) and every romantic character is an adult.
"lines" are what is heard in the scene: dialogue spoken by cast members (use their exact names in "who"), or "Narrator" for a short line of narration. 2 to 4 lines per scene, each under 25 words.
Each line's "how" is a short English note for the actor: the feeling and delivery, for example "trying not to cry, almost a whisper" or "amused, teasing, quick". Never put directions in "text".
"visual" is an English description of one film shot, caught mid-action: the place and light, which characters are in it by name (at most 2 people when possible), what each one is physically doing with their hands and body, who they are looking at, and the feeling on their faces. Nobody poses or looks at the camera.
"closeLine" is the number (starting at 0) of the most emotional line spoken by a cast member, and "closeVisual" describes a tight close-up of that person at that moment: their expression, eyes and gesture, with the same place softly out of focus behind them.
Characters are fully clothed.`;

function castText(cast) {
  return cast.map((c) => `- ${c.name} (${c.gender}, ${c.role}): ${c.look}`).join('\n');
}

export async function writeDrama(env, { prompt, lang, genre, romance, spicy, episodes }, premium, trace) {
  if (env.MOCK_AI) return mockDrama({ prompt, episodes });
  const L = languageName(lang);
  const content = `Create an original ${genre} drama series in ${L}, based on this idea:
"""${prompt}"""
${ROMANCE_TEXT[romance] ? `If it has romance, make it ${ROMANCE_TEXT[romance]}.\n` : ''}${RULES}

Return JSON:
- "title" in ${L} and "titleEn" in English
- "logline": one gripping sentence in ${L}, and "loglineEn" in English
- "cast": 2 to 4 main characters; "gender" is male, female or nonbinary; "role" is a few words in ${L} (for example their job or relation, like "Mina's sister"); "look" is a detailed, distinctive English visual description (age, ethnicity fitting the setting, face, hair, typical clothes) used for every picture
- "plan": exactly ${episodes} episodes, each with a "title" in ${L}, a one-sentence "summary" in ${L} saying what happens, and the same in English as "summaryEn"
- "episode": the full first episode: "title" in ${L} and 4 to 5 "scenes", each with "visual" and "lines" ("text" in ${L}, "en" English translation)`;
  const out = await generate(env, { premium, system: storySystem(spicy), messages: [{ role: 'user', content }], schema: DRAMA, json: true, trace, label: 'drama' });
  const cast = (out.cast || []).slice(0, 4).map(cleanCast).filter((c) => c.name);
  if (!cast.length) throw new Error('drama had no cast');
  const plan = (out.plan || []).slice(0, episodes).map((p) => ({ title: String(p.title || '').slice(0, 120), summary: String(p.summary || '').slice(0, 400), summaryEn: String(p.summaryEn || '').slice(0, 400) }));
  while (plan.length < episodes) plan.push({ title: `${plan.length + 1}`, summary: '' });
  const episode = cleanEpisode(out.episode, cast);
  if (!episode.scenes.length) throw new Error('episode had no scenes');
  return {
    title: String(out.title || prompt).slice(0, 120), titleEn: String(out.titleEn || '').slice(0, 120),
    logline: String(out.logline || '').slice(0, 300), loglineEn: String(out.loglineEn || '').slice(0, 300),
    cast, plan, episode: { ...episode, title: episode.title || plan[0].title },
  };
}

export async function writeEpisode(env, drama, n, premium, trace) {
  if (env.MOCK_AI) return mockEpisode(drama, n);
  const L = languageName(drama.lang);
  const previous = drama.episodes.map((e) => `Episode ${e.n}: ${e.title}\n${e.scenes.map((s) => s.lines.map((l) => `${l.who}: ${l.en || l.text}`).join('\n')).join('\n')}`).join('\n\n');
  const content = `Write episode ${n} of ${drama.plan.length} of the ${drama.genre} drama "${drama.titleEn || drama.title}" in ${L}.
Premise: ${drama.loglineEn || drama.logline}
Cast:
${castText(drama.cast)}
Plan for this episode: ${drama.plan[n - 1]?.summaryEn || drama.plan[n - 1]?.summary || 'continue the story'}
${n === drama.plan.length ? 'This is the final episode: resolve the main conflict with a satisfying ending.' : ''}
The story so far (last part):
${previous.slice(-6000)}

${RULES}
Return JSON: {"title": episode title in ${L}, "scenes": 4 to 5 scenes, each with "visual" and "lines" ("text" in ${L}, "en" English translation)}`;
  const out = await generate(env, { premium, system: storySystem(drama.spicy), messages: [{ role: 'user', content }], schema: EPISODE, json: true, trace, label: 'episode' });
  const episode = cleanEpisode(out, drama.cast);
  if (!episode.scenes.length) throw new Error('episode had no scenes');
  return { ...episode, title: episode.title || drama.plan[n - 1]?.title || String(n) };
}

function cleanCast(c) {
  const gender = ['male', 'female', 'nonbinary'].includes(String(c.gender).toLowerCase()) ? String(c.gender).toLowerCase() : 'nonbinary';
  return { name: String(c.name || '').trim().slice(0, 40), gender, role: String(c.role || '').slice(0, 80), look: String(c.look || '').slice(0, 300) };
}

function cleanEpisode(e, cast) {
  const names = new Set(cast.map((c) => c.name));
  const scenes = (e?.scenes || []).slice(0, 6).map((s) => ({
    visual: String(s.visual || '').slice(0, 600),
    lines: (s.lines || []).slice(0, 5).map((l) => {
      const who = String(l.who || '').trim().slice(0, 40);
      return { who: names.has(who) ? who : (who && who.toLowerCase() !== 'narrator' ? who : 'Narrator'), text: String(l.text || '').slice(0, 300), en: String(l.en || '').slice(0, 300), how: String(l.how || '').slice(0, 160) };
    }).filter((l) => l.text),
    closeLine: Number.isInteger(s.closeLine) ? s.closeLine : -1,
    closeVisual: String(s.closeVisual || '').slice(0, 400),
  })).filter((s) => s.lines.length).map((s) => {
    // The close-up must be of someone in the cast.
    const ok = s.closeVisual && names.has(s.lines[s.closeLine]?.who);
    if (!ok) { delete s.closeLine; delete s.closeVisual; }
    return s;
  });
  return { title: String(e?.title || '').slice(0, 120), scenes };
}

// Realistic dramas should look like frames of a real TV series, not posed portraits.
const FILM_LOOK = 'Photorealistic frame from a high-end television drama, shot on a full-frame cinema camera with a 50mm lens, natural skin texture with pores, motivated practical lighting with well-exposed faces, true-to-life colour, subtle film grain';
const lookOf = (style) => (style === 'cinematic' ? FILM_LOOK : STYLE_PROMPTS[style] || FILM_LOOK);
const CANDID = 'Candid moment caught mid-action. The characters look at each other or at what they are doing, never at the camera; relaxed natural posture, expressive faces, real gestures.';
const CLEAN = 'All adults, fully clothed. No text, no letters, no captions, no watermark, no logos.';

const inShot = (drama, text, lines = []) => drama.cast.filter((c) => text.includes(c.name) || lines.some((l) => l.who === c.name)).slice(0, 4);
const looks = (people) => (people.length ? `Characters: ${people.map((c) => `${c.name}: ${c.look}`).join('; ')}. ` : '');

export function dramaScenePrompt(drama, scene, withRefs = []) {
  const people = inShot(drama, scene.visual, scene.lines);
  return `${refNote(withRefs.map((c) => c.name))}${scene.visual} ${looks(people)}${people.length ? CANDID : ''} Vertical medium shot with depth, ${drama.genre} mood. ${lookOf(drama.style)}. ${CLEAN}`;
}

// The scene's main picture, drawn from the portraits (`ref`) so faces stay the same.
export function paintDramaScene(env, drama, scene, premium, trace) {
  const refs = inShot(drama, scene.visual, scene.lines).filter((c) => c.ref);
  return paint(env, { prompt: dramaScenePrompt(drama, scene, refs), refs: refs.map((c) => c.ref) }, premium, trace);
}

// A close-up of the person speaking the scene's most emotional line.
export function paintDramaClose(env, drama, scene, premium, trace) {
  const person = drama.cast.find((c) => c.name === scene.lines[scene.closeLine]?.who);
  if (!person?.ref || !scene.closeVisual) return null;
  const prompt = `${refNote([person.name])}Tight close-up of ${person.name} (${person.look}). ${scene.closeVisual} Eyes on the person they are talking to, just past the lens, not at the camera. Shallow depth of field. ${lookOf(drama.style)}. ${CLEAN}`;
  return paint(env, { prompt, refs: [person.ref] }, premium, trace);
}

// ---- mock mode ----
function mockDrama({ prompt, episodes }) {
  const cast = [
    { name: 'Mina', gender: 'female', role: 'heiress', look: 'mock' },
    { name: 'Joon', gender: 'male', role: 'bodyguard', look: 'mock' },
  ];
  return {
    title: `Mock drama: ${prompt.slice(0, 30)}`, titleEn: `Mock drama: ${prompt.slice(0, 30)}`, logline: 'A mock logline', loglineEn: 'A mock logline',
    cast, plan: Array.from({ length: episodes }, (_, i) => ({ title: `Episode ${i + 1}`, summary: 'mock', summaryEn: 'mock' })),
    episode: mockEpisode({ cast }, 1),
  };
}
function mockEpisode(drama, n) {
  return {
    title: `Episode ${n}`,
    scenes: [1, 2, 3].map((i) => ({ visual: 'mock', lines: [{ who: drama.cast[0].name, text: `Line ${n}.${i}`, en: `Line ${n}.${i}`, how: 'calm' }, { who: 'Narrator', text: 'Meanwhile…', en: 'Meanwhile…', how: 'warm' }], closeLine: 0, closeVisual: 'mock' })),
  };
}
