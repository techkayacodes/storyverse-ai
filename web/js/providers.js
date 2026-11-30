// Story generation. With CONFIG.apiBase set, stories come from the Storyverse API
// (server/), which writes the text with Gemini and paints each scene with Workers AI.
// Without it, the app runs in demo mode and builds stories from templates on the device.
//
// Each scene may carry `image` and `audio` URLs; the player uses them when present and
// falls back to the procedural art in js/scene.js and the device's voice otherwise.

import { loadLocale } from './i18n.js';
import { api, hasBackend, updateUsage } from './account.js';


const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => Math.random().toString(36).slice(2, 10);

function fill(str, idea) {
  return str.replace('{idea}', idea);
}

// Demo generator: builds a story from the story language's templates, on the device.
async function demoGenerate({ prompt, lang, genre, style, scenes }) {
  const dict = await loadLocale(lang);
  const idea = prompt.trim().replace(/[.。!！?？…]+$/u, '');
  const keys = scenes >= 5 ? ['tpl.1', 'tpl.2', 'tpl.5', 'tpl.3', 'tpl.4'] : ['tpl.1', 'tpl.2', 'tpl.4'];
  await wait(1200);
  const title = idea.length > 48 ? idea.slice(0, 46) + '…' : idea;
  return {
    id: 'u-' + uid(), lang, genre, style, author: null, likes: 0, mine: true, createdAt: Date.now(),
    title: title.charAt(0).toLocaleUpperCase(lang) + title.slice(1),
    scenes: keys.map((k) => ({ text: fill(dict[k], idea) })),
  };
}

async function demoContinue(story) {
  const dict = await loadLocale(story.lang);
  await wait(700);
  return { text: dict['tpl.more'] };
}

export const isDemo = () => !hasBackend();

// Errors carry err.code: 'daily_limit', 'free_capacity', 'busy' or 'generation_failed'.
export async function generateStory(input) {
  if (!hasBackend()) return demoGenerate(input);
  const { story, usage } = await api('/api/stories', { method: 'POST', body: input });
  updateUsage(usage);
  return story;
}

export async function continueStory(story) {
  if (!hasBackend() || story.id.startsWith('u-')) return demoContinue(story);
  const { scene, usage } = await api(`/api/stories/${story.id}/continue`, { method: 'POST', body: {} });
  updateUsage(usage);
  return scene;
}

// Flag a story for review. Goes to the server's moderation queue; kept on the device in demo mode.
export async function reportStory(story, reason = 'inappropriate') {
  if (hasBackend()) {
    try { await api(`/api/stories/${story.id}/report`, { method: 'POST', body: { reason } }); return; } catch { /* fall back to local */ }
  }
  try {
    const list = JSON.parse(localStorage.getItem('storyverse.reports') || '[]');
    list.push({ id: story.id, reason, at: Date.now() });
    localStorage.setItem('storyverse.reports', JSON.stringify(list));
  } catch { /* storage blocked */ }
}
