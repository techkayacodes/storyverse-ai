// Shared helpers for every screen: icons, HTML escaping, saved stories, the animation loop,
// per-screen cleanup, and how a scene is drawn.
import { buildScene, drawScene, getImage, drawPicture } from './scene.js';
import { SAMPLE_STORIES } from './stories.js';
import { stopSpeaking } from './platform.js';
import { communityItems } from './community.js';
import { SAMPLE_DRAMAS } from './dramas.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Small inline icons for the player controls.
export const ICON = {
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>',
  sound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/></svg>',
  translate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h8M8 3v2m2.5 0c-.8 4-3.5 7-6.5 8.5M6 9c1 2 3 3.5 5 4.5"/><path d="M12.5 21l4-9 4 9m-6.8-3h5.6"/></svg>',
  video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/></svg>',
};


export const GENRES = ['fantasy', 'scifi', 'romance', 'mystery', 'adventure', 'comedy'];
export const STYLES = ['watercolor', 'anime', 'cinematic', 'storybook'];
const MINE_KEY = 'storyverse.mine';

// ---------- user stories (kept in this browser until accounts exist) ----------
export function loadMine() {
  try { return JSON.parse(localStorage.getItem(MINE_KEY)) || []; } catch { return []; }
}
export function saveMine(list) {
  try { localStorage.setItem(MINE_KEY, JSON.stringify(list)); } catch { /* storage full or blocked */ }
}
// Your own, then the community's, then the built-in samples (each only once).
export function allStories() {
  const seen = new Set();
  return [...loadMine(), ...communityItems(), ...SAMPLE_DRAMAS, ...SAMPLE_STORIES].filter((s) => s?.scenes?.length && !seen.has(s.id) && seen.add(s.id));
}
// Where a story or drama opens.
export const hrefFor = (s) => (s.kind === 'drama' ? `#/drama/${encodeURIComponent(s.id)}` : `#/story/${encodeURIComponent(s.id)}`);
export const findStory = (id) => allStories().find((s) => s.id === id);

// ---------- animation: one loop drives whatever is currently playing ----------
const animations = new Set();
let rafId = 0;
function tick() {
  // Use performance.now(), not the rAF timestamp: the timestamp can be earlier than the
  // moment an animation started, which would give a negative elapsed time.
  const now = performance.now() / 1000;
  for (const a of animations) a(now);
  rafId = animations.size ? requestAnimationFrame(tick) : 0;
}
export function animate(fn) {
  animations.add(fn);
  if (!rafId) rafId = requestAnimationFrame(tick);
  return () => animations.delete(fn);
}
let cleanups = [];
// Still frames (thumbnails, style previews) that need redrawing when the window resizes.
let redrawers = [];
// Register work to undo when the screen changes (stop loops, remove listeners).
export const onCleanup = (fn) => { cleanups.push(fn); };
export const onRedraw = (fn) => { redrawers.push(fn); };
export const redrawAll = () => redrawers.forEach((fn) => fn());
export function resetView() {
  cleanups.forEach((fn) => fn());
  cleanups = [];
  redrawers = [];
  animations.clear();
  stopSpeaking();
}

// A scene's visual: its AI picture when it has one (and it has loaded), otherwise procedural art.
// Returns a painter: (ctx, w, h, t) => void.
export function sceneFor(story, i, onReady) {
  const art = buildScene(`${story.id}:${i}`, story.genre, story.style);
  const url = story.scenes[i]?.image;
  const pic = url ? getImage(url, onReady) : null;
  return (ctx, w, h, t) => (pic?.ready ? drawPicture(ctx, w, h, pic.img, t, i % 2 ? -1 : 1) : drawScene(ctx, w, h, art, t));
}

