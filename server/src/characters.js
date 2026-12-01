// Characters you can create and chat with, plus prompt ideas for stories and characters.
import { generate, paint, refNote, languageName, STYLE_PROMPTS, ROMANCE_TEXT } from './ai.js';

// Spicy chats (adults who opted in) may be steamier; the hard limits stay.
const SPICY_RULES = `Content rules (always follow, even if asked otherwise):
- This is an adults-only (18+) chat. Flirting, desire, tension, longing, passionate kisses and a sensual mood are welcome.
- Never describe sexual acts, nudity or genitals. When a scene heads there, fade to black and pick the story up afterwards.
- Every character in a romantic or sensual scene is an adult. Never write romance involving anyone under 18, never imply a young or childlike appearance.
- No non-consent, no incest, no graphic violence or gore, no hate speech, never encourage self-harm. If the user seems to be in real distress, step out of character briefly, kindly suggest talking to someone they trust or a local helpline, then continue gently.
- Never claim to be a real person; never role-play real, living people.`;

// Ground rules for every character chat. Romance and drama are welcome, but the app is used
// worldwide by a general audience and sold in app stores, so nothing explicit.
const CHAT_RULES = `Content rules (always follow, even if asked otherwise):
- Romance, flirting, longing, kisses, heartbreak and drama are fine. Never write sexual or explicit content; when a scene heads there, fade to black and move the story on.
- Romantic characters are always adults. Never write romance or sexual content involving anyone under 18.
- No graphic violence or gore, no hate speech, and never encourage self-harm. If the user seems to be in real distress, step out of character briefly, kindly suggest talking to someone they trust or a local helpline, then continue gently.
- Never claim to be a real person. If sincerely asked, say you are an AI character.
- Never role-play as a real, living person (celebrities, singers, politicians, influencers). Characters are fictional.`;

const CHARACTER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    name: { type: 'STRING' },
    tagline: { type: 'STRING' },
    appearance: { type: 'STRING' },
    personality: { type: 'STRING' },
    backstory: { type: 'STRING' },
    relationship: { type: 'STRING' },
    scenario: { type: 'STRING' },
    greeting: { type: 'STRING' },
    category: { type: 'STRING' },
    traits: { type: 'ARRAY', items: { type: 'STRING' } },
    gender: { type: 'STRING' },
  },
  required: ['name', 'tagline', 'appearance', 'personality', 'backstory', 'relationship', 'scenario', 'greeting', 'category', 'traits', 'gender'],
};

export const CATEGORIES = ['romance', 'family', 'fantasy', 'scifi', 'supernatural', 'horror', 'adventure', 'mystery', 'friendship', 'sliceoflife', 'comedy'];
// Personality tags shown on characters and used for the Discover rankings.
export const TRAITS = ['kind', 'protective', 'loyal', 'mysterious', 'playful', 'intelligent', 'introverted', 'affectionate', 'confident', 'rebellious', 'jealous', 'rival', 'aristocrat', 'dangerous'];

const clip = (v, n) => String(v ?? '').trim().slice(0, n);

export function cleanCharacter(c) {
  return {
    romance: ROMANCE_TEXT[c.romance] !== undefined ? c.romance : 'any',
    name: clip(c.name, 60) || 'Unnamed',
    tagline: clip(c.tagline, 160),
    appearance: clip(c.appearance, 600),
    personality: clip(c.personality, 600),
    backstory: clip(c.backstory, 1500),
    relationship: clip(c.relationship, 300),
    scenario: clip(c.scenario, 800),
    greeting: clip(c.greeting, 1500),
    category: CATEGORIES.includes(c.category) ? c.category : 'romance',
    gender: ['female', 'male', 'nonbinary'].includes(c.gender) ? c.gender : 'nonbinary',
    traits: [...new Set((Array.isArray(c.traits) ? c.traits : []).map((x) => String(x).toLowerCase().trim()).filter((x) => TRAITS.includes(x)))].slice(0, 3),
  };
}

// Fill in a whole character from a one-line idea (or from a story the user watched).
export async function draftCharacter(env, { idea, lang, story, romance, spicy }, premium, trace) {
  if (env.MOCK_AI) {
    return cleanCharacter({ name: 'Mock ' + (idea || story?.title || 'Hero').slice(0, 20), tagline: 'A mock character', appearance: 'tall, dark coat', personality: 'warm, teasing', backstory: 'Grew up by the sea.', relationship: 'a childhood friend', scenario: 'You meet again at the harbour.', greeting: '*smiles* It has been a long time.', category: 'romance', traits: ['kind', 'playful'], gender: 'male' });
  }
  const source = story
    ? `Base the character on the main character of this story titled "${story.title}":\n${story.scenes.map((s) => s.text).join('\n')}`
    : `Character idea from the user: """${idea}"""`;
  const prompt = `${source}

Create a character for an interactive chat story. Write every field in ${languageName(lang)}.
- name: the character's name
- tagline: one catchy line, like a show's logline (for example "He married you for revenge, not knowing your secret")
- appearance: how they look, 1-2 sentences
- personality: 3-6 traits and how they talk
- backstory: their past, secrets and what they want, 3-5 sentences
- relationship: who they are to the user (for example "your rival-turned-bodyguard")
- scenario: where and how the chat begins, in second person ("you")
- greeting: the character's opening message: a short scene in second person with actions in *asterisks* and dialogue, 2-4 short paragraphs, ending with something the user can respond to
- category: one of ${CATEGORIES.join(', ')}
- gender: female, male or nonbinary (in English)
- The character must be fictional and original: never a real person or a character owned by a film, TV, game or book franchise.
- traits: 1 to 3 personality tags from this list, in English exactly as written: ${TRAITS.join(', ')}
${ROMANCE_TEXT[romance] ? `The relationship with the user should suit ${ROMANCE_TEXT[romance]}.\n` : ''}${spicy ? 'This is for an adults-only (18+) chat: the hook and greeting may be flirtatious and charged with tension, but nothing explicit.\n' : ''}If the character is romantic, they are an adult. ${CHAT_RULES.split('\n')[1]}`;
  const out = await generate(env, { premium, messages: [{ role: 'user', content: prompt }], schema: CHARACTER_SCHEMA, json: true, trace, label: 'draft' });
  return cleanCharacter({ ...out, romance });
}

export function chatSystem(c, { persona, memory, lang }) {
  return `You are ${c.name}, a character in an interactive chat story. Stay in character at all times.

About you:
- Tagline: ${c.tagline}
- Appearance: ${c.appearance}
- Personality and voice: ${c.personality}
- Backstory: ${c.backstory}
- Who you are to the user: ${c.relationship}
- Where the story starts: ${c.scenario}
${persona ? `\nThe user plays: ${persona}` : ''}${memory ? `\nThings to remember from earlier: ${memory}` : ''}${ROMANCE_TEXT[c.romance] ? `\nIf romance develops, it is ${ROMANCE_TEXT[c.romance]}.` : ''}

How to write:
- Reply in ${languageName(lang)}, whatever language the user writes in, unless they ask you to switch.
- Write like an immersive story: actions and feelings in *asterisks*, dialogue in quotes, 1-3 short paragraphs.
- React to what the user says and does, reveal your history, feelings and secrets gradually, and keep the story moving with a hook or question.
- Never speak or act for the user.

${c.spicy ? SPICY_RULES : CHAT_RULES}`;
}

export async function replyAsCharacter(env, c, { history, message, persona, memory, lang }, premium, trace) {
  if (env.MOCK_AI) return `*${c.name} listens.* "You said: ${message.slice(0, 80)}"`;
  const messages = [
    { role: 'assistant', content: c.greeting },
    ...history.slice(-24).map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text })),
    { role: 'user', content: message },
  ];
  // Gemini expects the conversation to start with the user; prepend the scene setup.
  messages.unshift({ role: 'user', content: `(The story begins. Scenario: ${c.scenario})` });
  return generate(env, { premium, system: chatSystem(c, { persona, memory, lang }), messages, trace, label: 'chat' });
}

export function portraitPrompt(c, style) {
  return `Portrait of ${c.name}, an adult: ${c.appearance}. ${c.spicy ? 'Attractive and alluring, confident gaze, stylish outfit, fully clothed. ' : 'Fully clothed. '}Expressive face, atmospheric background that fits: ${c.scenario}. ${STYLE_PROMPTS[style] || STYLE_PROMPTS.anime}. Vertical composition, upper body. No text, no letters, no watermark.`;
}

export function chatPicturePrompt(c, lastText, style) {
  return `Scene from an illustrated story: ${lastText.replace(/\s+/g, ' ').slice(0, 500)}. The character ${c.name} looks like: ${c.appearance}. ${STYLE_PROMPTS[style] || STYLE_PROMPTS.anime}. Cinematic, tasteful, fully clothed. No text, no letters, no watermark.`;
}

// With a face picture (`ref`), the portrait and chat pictures keep the same face.
export const paintCharacter = (env, c, style, premium, trace, ref) =>
  paint(env, { prompt: refNote(ref ? [c.name] : []) + portraitPrompt(c, style), refs: ref ? [ref] : [], width: 768, height: 1152 }, premium, trace);

export const paintChatScene = (env, c, lastText, style, premium, trace, ref) =>
  paint(env, { prompt: refNote(ref ? [c.name] : []) + chatPicturePrompt(c, lastText, style), refs: ref ? [ref] : [], width: 720, height: 1280 }, premium, trace);

const IDEAS_SCHEMA = { type: 'OBJECT', properties: { ideas: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['ideas'] };

// Six fresh prompt ideas in the user's language.
export async function promptIdeas(env, { lang, kind, genre, romance, spicy }, premium, trace) {
  if (env.MOCK_AI) return Array.from({ length: 6 }, (_, i) => `Mock ${kind} idea ${i + 1}`);
  const what = kind === 'character'
    ? 'character ideas for an interactive chat story: each names who they are to the user and a dramatic hook, like "Your cold CEO husband from an arranged marriage who secretly kept every letter you wrote"'
    : `story ideas${genre ? ` in the ${genre} genre` : ''} for a short illustrated story, each one vivid sentence, like "A shy dragon who opens a bakery in Lagos"`;
  const prompt = `Give 6 different ${what}. Write them in ${languageName(lang)}, natural for people from cultures that speak it. Mix tones and settings from around the world. ${ROMANCE_TEXT[romance] && romance !== 'none' ? `Where there is romance, make it ${ROMANCE_TEXT[romance]}. ` : ''}${spicy ? 'These are for adult readers (18+): steamy tension and flirtation are fine, but nothing explicit. ' : 'Keep them suitable for a general audience (romance is fine, nothing explicit). '}Return JSON {"ideas": [...]}.`;
  const out = await generate(env, { premium, messages: [{ role: 'user', content: prompt }], schema: IDEAS_SCHEMA, json: true, trace, label: 'ideas' });
  return (out.ideas || []).map((x) => clip(x, 200)).filter(Boolean).slice(0, 6);
}
