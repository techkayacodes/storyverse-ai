// What someone likes, and the "algorithm" that turns it into their feed.
//
// Preferences come from the welcome survey (and can be changed under Me). They're kept on the
// device and, for signed-in people, saved to their account so they follow them to other devices.
//
// The feed:
//  1. shows only the languages they chose (main + extra). Choose only English: only English.
//  2. hides Spicy (18+) content unless they're an adult who switched it on.
//  3. ranks by their top categories, romance type and preferred character genders, then learns
//     from what they like and chat with.
import { api } from './account.js';
import { currentUser } from './auth.js';

const KEY = 'storyverse.prefs';
const DONE_KEY = 'storyverse.onboarded';
const LIKES_KEY = 'storyverse.likes';

export const SURVEY_CATEGORIES = ['romance', 'fantasy', 'scifi', 'mystery', 'adventure', 'comedy', 'family', 'supernatural', 'horror', 'friendship', 'sliceoflife'];
export const ROMANCE_TYPES = ['any', 'mf', 'mm', 'ff', 'bi', 'none'];
// The dropdown at the top of Discover and For You.
export const MODES = ['foryou', 'mf', 'mm', 'ff', 'bi', 'fantasy', 'mystery', 'spicy'];

const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };

const DEFAULTS = { name: '', username: '', birthYear: null, categories: [], languages: { main: null, extra: [] }, romance: 'any', genders: [], spicy: false };

export function getPrefs() {
  const p = { ...DEFAULTS, ...read(KEY, {}) };
  p.languages = { ...DEFAULTS.languages, ...p.languages };
  return p;
}

export const isAdultYear = (y) => Number.isInteger(y) && new Date().getFullYear() - y >= 18;
export const spicyOn = () => { const p = getPrefs(); return !!(p.spicy && isAdultYear(p.birthYear) && currentUser()); };

export function setPrefs(update) {
  const p = { ...getPrefs(), ...update };
  if (!isAdultYear(p.birthYear)) p.spicy = false;
  write(KEY, p);
  return p;
}

export const onboarded = () => !!read(DONE_KEY, false);
export const setOnboarded = (v = true) => write(DONE_KEY, v);

// Save to the account (signed-in only). Returns the server's profile, or throws its error.
export async function saveProfile() {
  if (!currentUser()) return null;
  const p = getPrefs();
  const { profile } = await api('/api/profile', {
    method: 'POST',
    body: { name: p.name, username: p.username, birthYear: p.birthYear, prefs: { categories: p.categories, languages: p.languages, romance: p.romance, genders: p.genders, spicy: p.spicy } },
  });
  return profile;
}

// Load the account's saved profile into this device (after signing in elsewhere).
export async function loadProfile() {
  if (!currentUser()) return null;
  const { profile } = await api('/api/profile');
  if (profile) {
    setPrefs({ name: profile.name || '', username: profile.username || '', birthYear: profile.birthYear ?? null, ...profile.prefs,
      bio: profile.bio || '', link: profile.link || '', socials: profile.socials || {}, avatar: profile.avatar || null });
    if (profile.prefs?.categories?.length) setOnboarded(true);
  }
  return profile;
}

// ---------- the feed ----------
export function visibleLanguages(fallback) {
  const p = getPrefs();
  const main = p.languages.main || fallback;
  return [main, ...p.languages.extra].filter(Boolean);
}

// Story genres and character categories share one list.
const categoryOf = (x) => x.category || x.genre;
const romanceOf = (x) => x.romance || 'none';

function allowed(x, langs) {
  if (x.spicy && !spicyOn()) return false;
  if (langs.length && x.lang && !langs.includes(x.lang)) return false;
  return true;
}

export function matchesMode(x, mode) {
  switch (mode) {
    case 'mf': case 'mm': case 'ff': case 'bi':
      // Boys' love shows male characters, girls' love female ones.
      if (x.gender && mode === 'mm' && x.gender !== 'male') return false;
      if (x.gender && mode === 'ff' && x.gender !== 'female') return false;
      return romanceOf(x) === mode || romanceOf(x) === 'any';
    case 'fantasy': return ['fantasy', 'supernatural', 'scifi'].includes(categoryOf(x));
    case 'mystery': return ['mystery', 'horror'].includes(categoryOf(x));
    case 'spicy': return !!x.spicy;
    default: return true;
  }
}

// Interest learned from likes: each liked item adds weight to its category, tags and romance type.
function learnedWeights(lookup) {
  const w = new Map();
  for (const key of read(LIKES_KEY, [])) {
    const x = lookup(key);
    if (!x) continue;
    for (const tag of [categoryOf(x), ...(x.traits || []), 'r:' + romanceOf(x)]) w.set(tag, (w.get(tag) || 0) + 1);
  }
  return w;
}

// Filter to what this person should see, then sort best-first.
export function personalize(items, { fallbackLang, mode = 'foryou', lookup = () => null } = {}) {
  const p = getPrefs();
  const langs = visibleLanguages(fallbackLang);
  const learned = learnedWeights(lookup);
  const day = Math.floor(Date.now() / 86400000);
  const score = (x, i) => {
    let s = 0;
    const cat = categoryOf(x);
    const rank = p.categories.indexOf(cat);
    if (rank >= 0) s += 5 - rank;                                   // top 5 categories, first counts most
    if (p.romance !== 'any' && romanceOf(x) === p.romance) s += 3;  // their romance preference
    if (p.romance === 'none' && romanceOf(x) !== 'none') s -= 3;
    if (x.gender && p.genders.includes(x.gender)) s += 2;           // preferred character genders
    if (x.lang && x.lang === langs[0]) s += 1.5;                    // main language first
    s += Math.min(4, (learned.get(cat) || 0) * 0.5);                // what they liked before
    for (const tr of x.traits || []) s += Math.min(2, (learned.get(tr) || 0) * 0.3);
    s += Math.min(2, (learned.get('r:' + romanceOf(x)) || 0) * 0.4);
    if (x.mine) s += 0.5;
    s += Math.min(2, Math.log10(1 + (x.likes || 0)) * 0.7);       // popular with everyone
    if (x.createdAt && Date.now() - x.createdAt < 2 * 86400000) s += 1; // new in the last two days
    if (x.kind === 'drama') s += 0.5;
    // A little daily variety so the feed doesn't look identical every day.
    s += (((day * 31 + i * 17) % 13) / 13) * 0.8;
    return s;
  };
  return items
    .filter((x) => allowed(x, langs) && matchesMode(x, mode))
    .map((x, i) => [x, score(x, i)])
    .sort((a, b) => b[1] - a[1])
    .map(([x]) => x);
}

const MODE_KEY = 'storyverse.mode';
export const currentMode = () => { try { return sessionStorage.getItem(MODE_KEY) || 'foryou'; } catch { return 'foryou'; } };
export const setMode = (m) => { try { sessionStorage.setItem(MODE_KEY, m); } catch { /* ignore */ } };
