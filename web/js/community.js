// The community feed: stories and dramas other people made public, from the server.
// Kept on the device too, so the app opens instantly and works offline with what it saw last.
import { api, hasBackend, installId } from './account.js';
import { CONFIG } from './config.js';
import { currentUser, idToken } from './auth.js';
import { visibleLanguages } from './prefs.js';

const KEY = 'storyverse.community';
const LIKED_KEY = 'storyverse.liked';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };

const BLOCKED_KEY = 'storyverse.blocked';
let items = read(KEY, []);
let blocked = new Set(read(BLOCKED_KEY, []));
let liked = new Set(read(LIKED_KEY, []));

export const ITEM_ID = /^[scd]-[a-f0-9]{20}$/;
// Items from creators this person blocked are never shown.
export const communityItems = () => items.filter((x) => !x.creator || !blocked.has(x.creator));
export const isBlocked = (creator) => !!creator && blocked.has(creator);
export function blockCreator(creator) {
  if (!creator) return;
  blocked.add(creator);
  write(BLOCKED_KEY, [...blocked]);
}
export function unblockAll() {
  blocked = new Set();
  write(BLOCKED_KEY, []);
}
export const blockedCount = () => blocked.size;
export const isLikedOnServer = (id) => liked.has(id);

// A drama's card and feed preview use its first episode's scenes.
export function withPreview(d) {
  if (d.kind !== 'drama' || d.scenes?.length || !d.episodes?.length) return d;
  return { ...d, scenes: d.episodes[0].scenes.map((s) => ({ text: s.lines.map((l) => l.text).join(' '), image: s.image })) };
}

// Fetch the newest public items in the person's languages. Returns true when something changed.
export async function refreshCommunity() {
  if (!hasBackend()) return false;
  const langs = visibleLanguages(null);
  const { items: fresh, liked: likedNow } = await api(`/api/feed${langs.length ? `?langs=${langs.join(',')}` : ''}`);
  const before = JSON.stringify(items.map((x) => [x.id, x.likes, x.episodesMade, x.scenes?.length]));
  items = fresh.map(withPreview);
  likedNow.forEach((id) => liked.add(id));
  write(KEY, items);
  write(LIKED_KEY, [...liked]);
  return before !== JSON.stringify(items.map((x) => [x.id, x.likes, x.episodesMade, x.scenes?.length]));
}

// Keep one item (opened from a link) so it can be shown and played.
export function remember(item) {
  const x = withPreview(item);
  items = [x, ...items.filter((i) => i.id !== x.id)].slice(0, 300);
  write(KEY, items);
}

export function forget(id) {
  items = items.filter((i) => i.id !== id);
  write(KEY, items);
}

export async function likeOnServer(id, on) {
  if (!hasBackend() || !ITEM_ID.test(id)) return null;
  if (on) liked.add(id); else liked.delete(id);
  write(LIKED_KEY, [...liked]);
  const { likes } = await api(`/api/items/${id}/like`, { method: 'POST', body: { on } });
  const it = items.find((i) => i.id === id);
  if (it) { it.likes = likes; write(KEY, items); }
  return likes;
}

export const fetchStory = async (id) => (await api(`/api/stories/${encodeURIComponent(id)}`)).story;
export const fetchDrama = async (id) => (await api(`/api/dramas/${encodeURIComponent(id)}`)).drama;
export const deleteItem = (id) => api(`/api/items/${encodeURIComponent(id)}/delete`, { method: 'POST', body: {} });
export const reportItem = (id, reason = 'inappropriate') => api(`/api/items/${encodeURIComponent(id)}/report`, { method: 'POST', body: { reason } });

// ---------- human voices ----------
// A line spoken by the server's voice model, as a playable URL, or null (then the app uses the
// device's voice). Each line is fetched once per session. If the server says its daily voice
// quota is used up, stop asking for a while.
const voices = new Map();
let voicePauseUntil = 0;
export const serverVoices = (id) => hasBackend() && ITEM_ID.test(id) && Date.now() > voicePauseUntil;
export function fetchVoice(id, key) {
  const k = `${id}/${key}`;
  if (voices.has(k)) return voices.get(k);
  const p = (async () => {
    if (!serverVoices(id)) return null;
    try {
      const token = currentUser() ? await idToken() : null;
      const res = await fetch(`${CONFIG.apiBase.replace(/\/$/, '')}/api/tts/${id}/${key}?v=3`, { // v: skips earlier recordings saved on the device
        headers: { 'X-User-Id': installId(), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      if (res.status === 429 || res.status === 503) { voicePauseUntil = Date.now() + 10 * 60 * 1000; return null; }
      if (!res.ok) return null;
      return URL.createObjectURL(await res.blob());
    } catch { return null; }
  })();
  voices.set(k, p);
  p.then((url) => { if (!url) voices.delete(k); });
  return p;
}
