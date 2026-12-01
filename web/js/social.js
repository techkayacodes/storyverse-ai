// The social side of Storyverse: Discover, Explore, the For You feed, characters, chats and Me.
// app.js passes in a few shared pieces (story cards, error messages) through `ctx`.
import { t, currentLanguage, getLanguage, LANGUAGES, formatNumber } from './i18n.js';
import { buildScene, drawScene, fitCanvas, getImage, drawPicture } from './scene.js';
import { esc, allStories, findStory, animate, onCleanup, onRedraw, sceneFor, STYLES, hrefFor } from './ui.js';
import { likeOnServer, blockedCount, unblockAll } from './community.js';
import { profileHeader, myProfile } from './profile.js';
import { speak as speakText, stopSpeaking } from './platform.js';
import { userId, getPlan, hasBackend } from './account.js';
import {
  SEED_CHARACTERS, CATEGORIES, TRAITS, allCharacters, myCharacters, findSeed, seedCopyId, ensureSeedCopy, rememberCharacter,
  loadCharacter, sendMessage, chatPicture, saveChatSettings, restartChat, chatPrefs, setChatPrefs, promptIdeas,
  draftCharacter, createCharacter, defaultPersona, setDefaultPersona, displayName, setDisplayName,
} from './characters.js';
import { personalize, currentMode, setMode, MODES, spicyOn, getPrefs, setPrefs, saveProfile, isAdultYear, ROMANCE_TYPES } from './prefs.js';
import { currentUser, signOut, authConfigured, deleteFirebaseUser } from './auth.js';
import { api } from './account.js';

// Romance type and Spicy controls, shared by the story and character forms.
export function romanceFields() {
  const pref = getPrefs().romance || 'any';
  return `<label class="field"><span>${esc(t('survey.romanceTitle'))}</span><select name="romance">${ROMANCE_TYPES.map((r) => `<option value="${r}" ${r === pref ? 'selected' : ''}>${esc(t(`romance.${r}`))}</option>`).join('')}</select></label>
    ${spicyOn() ? `<label class="switch-row spicy-inline"><span><strong>🌶 ${esc(t('spicy.title'))}</strong><small>${esc(t('spicy.short'))}</small></span><input type="checkbox" name="spicy" ${currentMode() === 'spicy' ? 'checked' : ''}></label>` : ''}`;
}
export const romanceValues = (form) => ({ romance: form.elements.romance?.value || 'any', spicy: !!form.elements.spicy?.checked });

const GENRE_FOR = { romance: 'romance', family: 'comedy', fantasy: 'fantasy', supernatural: 'fantasy', horror: 'mystery', adventure: 'adventure', mystery: 'mystery', friendship: 'comedy', sliceoflife: 'comedy', comedy: 'comedy' };

// ---------- shared bits ----------
// A character's picture: its AI portrait when it has one, otherwise generated art.
export function portraitFor(c, onReady) {
  const art = buildScene('char:' + (c.seedId || c.id || c.name), GENRE_FOR[c.category] || 'romance', c.style || 'anime');
  const pic = c.image ? getImage(c.image, onReady) : null;
  return (ctx, w, h, tm) => (pic?.ready ? drawPicture(ctx, w, h, pic.img, tm) : drawScene(ctx, w, h, art, tm));
}

function paintStill(canvas, painter) {
  const draw = () => { const [ctx, w, h] = fitCanvas(canvas); painter(ctx, w, h, 0.4); };
  requestAnimationFrame(draw);
  onRedraw(draw);
  return draw;
}

const charHref = (c) => `#/character/${encodeURIComponent(c.id)}`;
const chatHref = (c) => `#/chat/${encodeURIComponent(c.id)}`;
const initial = (name) => (Array.from(String(name || '?').trim())[0] || '?').toUpperCase();

function taglineHTML(c) {
  const ui = currentLanguage().code;
  const lang = getLanguage(c.lang || 'en');
  const sub = c.taglineEn && ui !== c.lang ? `<span class="sub" lang="en" dir="ltr">${esc(c.taglineEn)}</span>` : '';
  return `<span lang="${lang.code}" dir="${lang.dir}">${esc(c.tagline)}</span>${sub}`;
}

function tagsHTML(c) {
  const tags = [c.category && t(`cat.${c.category}`), ...(c.traits || []).map((x) => t(`trait.${x}`))].filter(Boolean);
  return tags.map((x) => `<span class="tag">${esc(x)}</span>`).join('');
}

// Character card, in three shapes: tall grid tile, small row tile, ranking row.
function characterCard(c, shape = 'tile') {
  const lang = getLanguage(c.lang || 'en');
  if (shape === 'rank') {
    return `<a class="rank-row" href="${charHref(c)}" data-cid="${esc(c.id)}">
      <span class="rank-n"></span>
      <span class="rank-thumb"><canvas aria-hidden="true"></canvas></span>
      <span class="rank-txt"><strong>${esc(c.name)}</strong><span class="rank-meta">${esc(lang.native)} · ${esc(t(`cat.${c.category}`))}</span><span class="rank-tag">${taglineHTML(c)}</span></span>
    </a>`;
  }
  return `<a class="ccard ${shape}" href="${charHref(c)}" data-cid="${esc(c.id)}">
    <span class="ccard-media"><canvas aria-hidden="true"></canvas><span class="badge" lang="${lang.code}">${esc(lang.native)}</span></span>
    <span class="ccard-body"><strong>${esc(c.name)}</strong><span class="ccard-tag">${taglineHTML(c)}</span>${shape === 'tile' ? `<span class="tags">${tagsHTML(c)}</span>` : ''}</span>
  </a>`;
}

function wireCharacterCards(root) {
  const byId = new Map(allCharacters().map((c) => [c.id, c]));
  root.querySelectorAll('[data-cid]').forEach((el) => {
    const c = byId.get(el.dataset.cid);
    const canvas = el.querySelector('canvas');
    if (!c || !canvas) return;
    let draw;
    const painter = portraitFor(c, () => draw?.());
    draw = paintStill(canvas, painter);
  });
}

function relTime(ts) {
  if (!ts) return '';
  const diff = (ts - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(currentLanguage().code === 'tl' ? 'fil' : currentLanguage().code, { numeric: 'auto' });
  const steps = [[60, 'second'], [3600, 'minute'], [86400, 'hour'], [604800, 'day'], [Infinity, 'week']];
  const div = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800 };
  const unit = steps.find(([lim]) => Math.abs(diff) < lim)[1];
  return rtf.format(Math.round(diff / div[unit]), unit);
}

// Chat text: *actions* in italics, paragraphs kept.
function chatTextHTML(text) {
  return esc(text).split(/\n{2,}/).map((p) => `<p>${p.replace(/\*([^*]+)\*/g, '<em>$1</em>').replace(/\n/g, '<br>')}</p>`).join('');
}
const plainText = (text) => String(text || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();

// ---------- personalisation ----------
// Look up a liked item ("story:<id>" / "char:<id>") so the ranking can learn from it.
function lookupLiked(key) {
  const [kind, ...rest] = key.split(':');
  const id = rest.join(':');
  return kind === 'story' ? findStory(id) : allCharacters().find((c) => c.id === id);
}
const forMe = (items, mode) => personalize(items, { fallbackLang: currentLanguage().code, mode, lookup: lookupLiked });

// The "mode" dropdown: For you, Straight romance, Boys' love, Girls' love, Bi, Fantasy, Mystery, Spicy.
function modePicker(mode) {
  const modes = MODES.filter((m) => m !== 'spicy' || spicyOn());
  return `<label class="mode-pick"><select data-act="mode" aria-label="${esc(t('mode.label'))}">${modes.map((m) => `<option value="${m}" ${m === mode ? 'selected' : ''}>${esc(t(`mode.${m}`))}</option>`).join('')}</select></label>`;
}
function wireModePicker(view, rerender) {
  view.querySelector('[data-act=mode]')?.addEventListener('change', (e) => { setMode(e.target.value); rerender(); });
}
const emptyFeed = () => `<div class="empty-state"><p>${esc(t('feed.nothingForYou'))}</p><a class="btn" href="#/me">${esc(t('me.editPrefs'))}</a><a class="btn primary" href="#/create">✦ ${esc(t('hero.cta'))}</a></div>`;

// ---------- Discover ----------
export function discoverView(view, ctx) {
  const mode = currentMode();
  const everything = forMe(allStories(), mode);
  const dramas = everything.filter((s) => s.kind === 'drama');
  const stories = everything.filter((s) => s.kind !== 'drama');
  const chars = forMe(allCharacters(), mode);
  const featured = [...[...dramas.slice(0, 1), ...stories.slice(0, dramas.length ? 2 : 3)].map((s) => ({ kind: 'story', s })), ...chars.slice(0, 3).map((c) => ({ kind: 'char', c }))];
  const rankings = [
    ...CATEGORIES.map((cat) => ({ title: t(`cat.${cat}`), items: chars.filter((c) => c.category === cat) })),
    ...TRAITS.map((tr) => ({ title: t(`trait.${tr}`), items: chars.filter((c) => (c.traits || []).includes(tr)) })),
  ].filter((r) => r.items.length >= 2);

  view.innerHTML = `
    <section class="discover">
      <h1 class="sr-only">${esc(t('hero.title'))}</h1>
      <div class="explore-top">
        <form class="searchbar" role="search">
          <span aria-hidden="true">⌕</span>
          <input name="q" type="search" placeholder="${esc(t('explore.search'))}" autocomplete="off">
        </form>
        ${modePicker(mode)}
      </div>
      ${!stories.length && !chars.length ? emptyFeed() : ''}
      <div class="hero-carousel" aria-roledescription="carousel" ${featured.length ? '' : 'hidden'}>
        ${featured.map((f, i) => `
          <a class="slide ${i ? '' : 'on'}" href="${f.kind === 'story' ? esc(hrefFor(f.s)) : charHref(f.c)}" data-i="${i}">
            <canvas aria-hidden="true"></canvas>
            <span class="slide-txt">
              <span class="pill">${esc(f.kind === 'story' ? (f.s.kind === 'drama' ? t('drama.title') : t('feed.story')) : t('feed.character'))}</span>
              <strong lang="${esc(f.kind === 'story' ? f.s.lang : f.c.lang)}">${esc(f.kind === 'story' ? f.s.title : f.c.name)}</strong>
              <span>${f.kind === 'story' ? esc(f.s.titleEn && f.s.titleEn !== f.s.title ? f.s.titleEn : (f.s.scenes[0]?.text || '')) : taglineHTML(f.c)}</span>
            </span>
          </a>`).join('')}
        <div class="dots">${featured.map((_, i) => `<button class="${i ? '' : 'on'}" data-dot="${i}" aria-label="${i + 1}"></button>`).join('')}</div>
      </div>

      ${dramas.length ? `<div class="section-head"><h2>🎬 ${esc(t('drama.titlePlural'))}</h2><a class="more" href="#/drama/new">＋ ${esc(t('drama.new'))}</a></div>
      <div class="hrow drama-row">${dramas.slice(0, 12).map(ctx.cardHTML).join('')}</div>` : ''}

      <div class="section-head"><h2>${esc(t('discover.characters'))}</h2><a class="more" href="#/explore?f=characters">${esc(t('discover.seeAll'))} ›</a></div>
      <div class="hrow">${chars.slice(0, 12).map((c) => characterCard(c, 'mini')).join('')}</div>

      <div class="rankings">
        ${rankings.map((r) => `
          <section class="ranking">
            <h3><span class="hash">#</span> ${esc(t('discover.ranking', { name: r.title }))}</h3>
            <div>${r.items.slice(0, 5).map((c) => characterCard(c, 'rank')).join('')}</div>
          </section>`).join('')}
      </div>

      <div class="section-head"><h2>${esc(t('feed.title'))}</h2><a class="more" href="#/foryou">▶ ${esc(t('nav.foryou'))}</a></div>
      <div class="grid">${stories.map(ctx.cardHTML).join('')}</div>
    </section>`;

  view.querySelector('.searchbar').addEventListener('submit', (e) => {
    e.preventDefault();
    location.hash = `#/explore?q=${encodeURIComponent(e.currentTarget.elements.q.value.trim())}`;
  });
  wireModePicker(view, () => { location.hash = '#/'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
  wireCharacterCards(view);
  ctx.wireCards(view);

  // Featured carousel: art moves, slides change every 5 seconds or on swipe/dot.
  const slides = [...view.querySelectorAll('.slide')];
  const dots = [...view.querySelectorAll('[data-dot]')];
  const painters = featured.map((f) => (f.kind === 'story' ? sceneFor(f.s, 0) : portraitFor(f.c)));
  let current = 0;
  let shownAt = performance.now() / 1000;
  const show = (i) => {
    current = (i + slides.length) % slides.length;
    shownAt = performance.now() / 1000;
    slides.forEach((s, k) => s.classList.toggle('on', k === current));
    dots.forEach((d, k) => d.classList.toggle('on', k === current));
  };
  dots.forEach((d) => d.addEventListener('click', (e) => { e.preventDefault(); show(Number(d.dataset.dot)); }));
  let sx = null;
  const carousel = view.querySelector('.hero-carousel');
  carousel.addEventListener('pointerdown', (e) => { sx = e.clientX; });
  carousel.addEventListener('pointerup', (e) => {
    if (sx == null) return;
    const dx = e.clientX - sx;
    sx = null;
    if (Math.abs(dx) > 50) { e.preventDefault(); show(current + ((dx < 0) !== (document.documentElement.dir === 'rtl') ? 1 : -1)); }
  });
  onCleanup(animate((now) => {
    const el = now - shownAt;
    if (!slides.length) return;
    if (el > 5.5) show(current + 1);
    const canvas = slides[current].querySelector('canvas');
    const [c2, w, h] = fitCanvas(canvas);
    painters[current](c2, w, h, el);
  }));
}

// ---------- Explore: search, filters and a two-column grid ----------
export function exploreView(view, ctx, params) {
  let query = params.get('q') || '';
  let filter = params.get('f') || 'all';
  let gender = params.get('g') || 'all';
  const chips = ['all', 'characters', 'stories', ...CATEGORIES, ...TRAITS];
  const chipLabel = (c) => (c === 'all' ? t('explore.all') : c === 'characters' ? t('discover.characters') : c === 'stories' ? t('feed.title') : CATEGORIES.includes(c) ? t(`cat.${c}`) : t(`trait.${c}`));

  view.innerHTML = `
    <section class="explore">
      <div class="explore-top">
        <form class="searchbar" role="search"><span aria-hidden="true">⌕</span><input name="q" type="search" value="${esc(query)}" placeholder="${esc(t('explore.search'))}" autocomplete="off"></form>
        <select class="gender" aria-label="${esc(t('explore.gender'))}">
          ${['all', 'female', 'male', 'nonbinary'].map((g) => `<option value="${g}" ${g === gender ? 'selected' : ''}>${esc(t(`gender.${g}`))}</option>`).join('')}
        </select>
      </div>
      <div class="chips scroll" role="group">${chips.map((c) => `<button class="chip ${c === filter ? 'on' : ''}" data-f="${c}">${esc(chipLabel(c))}</button>`).join('')}</div>
      <div class="masonry"></div>
    </section>`;
  const grid = view.querySelector('.masonry');

  function render() {
    const q = query.toLowerCase();
    const matches = (x) => !q || JSON.stringify([x.name, x.title, x.titleEn, x.tagline, x.taglineEn, x.prompt]).toLowerCase().includes(q);
    const chars = forMe(allCharacters(), 'foryou').filter((c) => matches(c)
      && (gender === 'all' || c.gender === gender)
      && (filter === 'all' || filter === 'characters' || c.category === filter || (c.traits || []).includes(filter)));
    const stories = filter === 'all' || filter === 'stories' ? forMe(allStories(), 'foryou').filter((s) => matches(s)) : [];
    const items = [...chars.map((c) => characterCard(c, 'tile')), ...(gender === 'all' ? stories.map(ctx.cardHTML) : [])];
    grid.innerHTML = items.join('') || `<p class="empty">${esc(t('explore.none'))}</p>`;
    wireCharacterCards(grid);
    ctx.wireCards(grid);
  }
  render();
  view.querySelector('.searchbar').addEventListener('submit', (e) => e.preventDefault());
  view.querySelector('.searchbar input').addEventListener('input', (e) => { query = e.target.value; render(); });
  view.querySelector('.gender').addEventListener('change', (e) => { gender = e.target.value; render(); });
  view.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f;
    view.querySelectorAll('[data-f]').forEach((x) => x.classList.toggle('on', x === b));
    render();
  }));
}

// ---------- For You: full-screen vertical feed, swipe up for the next one ----------
const LIKES_KEY = 'storyverse.likes';
const likes = () => { try { return new Set(JSON.parse(localStorage.getItem(LIKES_KEY)) || []); } catch { return new Set(); } };
const saveLikes = (s) => { try { localStorage.setItem(LIKES_KEY, JSON.stringify([...s])); } catch { /* ignore */ } };

export function feedView(view, ctx) {
  const mode = currentMode();
  const stories = forMe(allStories(), mode);
  const chars = forMe(allCharacters(), mode);
  // Mix: two stories, then a character, and so on.
  const items = [];
  let si = 0, ci = 0;
  while (si < stories.length || ci < chars.length) {
    for (let k = 0; k < 2 && si < stories.length; k++) items.push({ kind: 'story', x: stories[si++] });
    if (ci < chars.length) items.push({ kind: 'char', x: chars[ci++] });
  }
  const liked = likes();
  view.innerHTML = `<div class="feed-top">${modePicker(mode)}</div><section class="feed">${items.length ? '' : emptyFeed()}${items.map((it, i) => {
    const x = it.x;
    const lang = getLanguage(x.lang || 'en');
    const key = it.kind + ':' + x.id;
    const title = it.kind === 'story' ? x.title : x.name;
    const line = it.kind === 'story' ? x.scenes[0]?.text : x.tagline;
    return `<article class="slide-v" data-i="${i}">
      <canvas aria-hidden="true"></canvas>
      <a class="slide-open" href="${it.kind === 'story' ? esc(hrefFor(x)) : charHref(x)}" aria-label="${esc(title)}"></a>
      <div class="slide-info">
        <span class="pill">${esc(it.kind === 'story' ? (x.kind === 'drama' ? '🎬 ' + t('drama.title') : t('feed.story')) : t('feed.character'))} · ${esc(lang.native)}</span>
        <h2 lang="${lang.code}" dir="${lang.dir}">${esc(title)}</h2>
        <p lang="${lang.code}" dir="${lang.dir}">${esc(plainText(line))}</p>
        ${x.author ? `<p class="by">${esc(t('card.by', { name: x.author }))}</p>` : ''}
      </div>
      <div class="rail">
        <button class="rail-btn ${liked.has(key) ? 'on' : ''}" data-like="${esc(key)}" aria-label="${esc(t('feed.like'))}"><span>♥</span></button>
        <a class="rail-btn" href="${it.kind === 'story' ? esc(hrefFor(x)) : chatHref(x)}" aria-label="${esc(it.kind === 'story' ? t('story.play') : t('chat.start'))}"><span>${it.kind === 'story' ? '▶' : '💬'}</span></a>
        ${x.likes ? `<span class="rail-count">${formatNumber(x.likes)}</span>` : ''}
        ${it.kind === 'story' && x.kind !== 'drama' ? `<button class="rail-btn" data-chatstory="${esc(x.id)}" aria-label="${esc(t('story.chatCharacter'))}"><span>💬</span></button>` : ''}
      </div>
    </article>`;
  }).join('')}</section>`;

  wireModePicker(view, () => feedView(view, ctx));
  view.querySelectorAll('[data-like]').forEach((b) => b.addEventListener('click', () => {
    const set = likes();
    if (set.has(b.dataset.like)) set.delete(b.dataset.like); else set.add(b.dataset.like);
    saveLikes(set);
    b.classList.toggle('on');
    const [kind, id] = b.dataset.like.split(':');
    if (kind === 'story') likeOnServer(id, set.has(b.dataset.like)).catch(() => {});
  }));
  view.querySelectorAll('[data-chatstory]').forEach((b) => b.addEventListener('click', () => chatWithStory(findStory(b.dataset.chatstory), b, ctx)));

  // Only the slide on screen animates.
  const slides = [...view.querySelectorAll('.slide-v')];
  const painters = items.map((it) => (it.kind === 'story' ? it.x.scenes.map((_, i) => sceneFor(it.x, i)) : [portraitFor(it.x)]));
  let active = 0;
  let since = performance.now() / 1000;
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (en.isIntersecting && en.intersectionRatio > 0.6) { active = Number(en.target.dataset.i); since = performance.now() / 1000; }
    });
  }, { threshold: [0.6] });
  slides.forEach((s) => io.observe(s));
  onCleanup(() => io.disconnect());
  slides.forEach((s, i) => { const [c2, w, h] = fitCanvas(s.querySelector('canvas')); painters[i][0](c2, w, h, 0); });
  onCleanup(animate((now) => {
    if (!slides.length) return;
    const el = now - since;
    const p = painters[active];
    const idx = Math.floor(el / 5) % p.length;
    const [c2, w, h] = fitCanvas(slides[active].querySelector('canvas'));
    p[idx](c2, w, h, el % 5);
  }));
}

// Make a character from a story's main character and open the chat.
export async function chatWithStory(story, button, ctx) {
  if (!story || !hasBackend()) return;
  button.disabled = true;
  const overlay = ctx.showGenerating('romance', 'anime', [t('char.making'), t('gen.painting'), t('gen.almost')]);
  try {
    const draft = await draftCharacter({ lang: story.lang, story: { title: story.title, scenes: story.scenes } });
    const c = await createCharacter({ ...draft, lang: story.lang, style: story.style === 'storybook' ? 'storybook' : 'anime' });
    overlay.close();
    location.hash = chatHref(c);
  } catch (err) {
    overlay.close();
    button.disabled = false;
    ctx.showError(button.closest('section, aside, article') || button.parentElement, err);
  }
}

// ---------- character profile ----------
export function characterView(view, ctx, id) {
  const c = allCharacters().find((x) => x.id === id) || myCharacters().find((x) => x.id === id);
  if (!c) { location.hash = '#/chats'; return; }
  const lang = getLanguage(c.lang || 'en');
  view.innerHTML = `
    <section class="char-page">
      <div class="char-hero"><canvas aria-hidden="true"></canvas>
        <div class="char-hero-txt">
          <span class="tags">${tagsHTML(c)}</span>
          <h1 lang="${lang.code}" dir="${lang.dir}">${esc(c.name)}</h1>
          <p class="lead">${taglineHTML(c)}</p>
        </div>
      </div>
      <div class="char-body">
        <a class="btn primary big block" href="${chatHref(c)}">💬 ${esc(t('chat.start'))}</a>
        <dl class="facts">
          ${c.relationship ? `<dt>${esc(t('char.relationship'))}</dt><dd>${esc(c.relationship)}</dd>` : ''}
          ${c.personality ? `<dt>${esc(t('char.personality'))}</dt><dd>${esc(c.personality)}</dd>` : ''}
          ${c.backstory ? `<dt>${esc(t('char.backstory'))}</dt><dd>${esc(c.backstory)}</dd>` : ''}
        </dl>
        <p class="note">${esc(t('story.original', { lang: lang.native }))}</p>
      </div>
    </section>`;
  const canvas = view.querySelector('.char-hero canvas');
  const painter = portraitFor(c);
  const t0 = performance.now() / 1000;
  onCleanup(animate((now) => { const [c2, w, h] = fitCanvas(canvas); painter(c2, w, h, (now - t0) % 12); }));
}

// ---------- chats list ----------
export function chatsView(view) {
  const list = myCharacters().filter((c) => c.last).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const suggestions = SEED_CHARACTERS.filter((s) => !seedCopyId(s.seedId)).slice(0, 8).map((s) => ({ ...s, id: 'seed:' + s.seedId }));
  view.innerHTML = `
    <section class="chats">
      <div class="section-head"><h1>${esc(t('nav.chats'))}</h1><a class="btn" href="#/character/new">＋ ${esc(t('char.new'))}</a></div>
      ${suggestions.length ? `<div class="avatar-row">${suggestions.map((c) => `
        <a href="${chatHref(c)}" class="avatar-item" data-cid="${esc(c.id)}"><span class="avatar"><canvas aria-hidden="true"></canvas></span><span>${esc(c.name.split(' ')[0])}</span></a>`).join('')}</div>` : ''}
      ${list.length ? `<ul class="chat-list">${list.map((c) => `
        <li><a href="${chatHref(c)}" data-cid="${esc(c.id)}">
          <span class="avatar"><canvas aria-hidden="true"></canvas></span>
          <span class="chat-txt"><strong>${esc(c.name)}</strong><span>${esc(plainText(c.last).slice(0, 90))}</span></span>
          <time>${esc(relTime(c.updatedAt))}</time>
        </a></li>`).join('')}</ul>`
        : `<div class="empty-state"><p>${esc(t('chat.empty'))}</p><a class="btn primary" href="#/explore?f=characters">${esc(t('discover.characters'))}</a></div>`}
    </section>`;
  const byId = new Map([...myCharacters(), ...suggestions].map((c) => [c.id, c]));
  view.querySelectorAll('[data-cid]').forEach((el) => {
    const c = byId.get(el.dataset.cid);
    let draw;
    if (c) draw = paintStill(el.querySelector('canvas'), portraitFor(c, () => draw?.()));
  });
}

// ---------- one chat ----------
export function chatView(view, ctx, id) {
  const isSeed = id.startsWith('seed:');
  const seed = isSeed ? findSeed(id.slice(5)) : null;
  if (isSeed && seedCopyId(seed?.seedId)) { location.replace(`#/chat/${encodeURIComponent(seedCopyId(seed.seedId))}`); return; }
  let character = seed ? { ...seed, id } : myCharacters().find((x) => x.id === id) || null;
  let realId = isSeed ? null : id;
  let messages = [];
  let count = 0;
  const prefs = () => chatPrefs(realId || id);
  const uiLang = currentLanguage();

  view.innerHTML = `
    <section class="chat">
      <canvas class="chat-bg" aria-hidden="true"></canvas>
      <header class="chat-head">
        <a class="back" href="#/chats" aria-label="‹">‹</a>
        <a class="who" href="${charHref({ id })}"><span class="avatar sm"><canvas aria-hidden="true"></canvas></span><span><strong></strong><small></small></span></a>
        <div class="chat-tools">
          <button class="icon-btn" data-menu="pic" aria-label="${esc(t('chat.pictures'))}">🖼</button>
          <button class="icon-btn" data-menu="voice" aria-label="${esc(t('chat.voice'))}">🔊</button>
          <button class="icon-btn" data-menu="settings" aria-label="${esc(t('chat.settings'))}">⚙</button>
        </div>
      </header>
      <div class="menu" data-for="pic" hidden>
        <button data-act="picnow">🖼 ${esc(t('chat.pictureNow'))}</button>
        <label><span>${esc(t('chat.autoPicture'))}</span><input type="checkbox" data-pref="autoPicture"></label>
      </div>
      <div class="menu" data-for="voice" hidden>
        <label><span>${esc(t('chat.voiceOn'))}</span><input type="checkbox" data-pref="voice"></label>
        <label><span>${esc(t('chat.autoplay'))}</span><input type="checkbox" data-pref="autoVoice"></label>
      </div>
      <div class="messages" aria-live="polite"></div>
      <form class="composer">
        <textarea name="m" rows="1" placeholder="${esc(t('chat.placeholder'))}" maxlength="2000"></textarea>
        <button class="icon-btn main" type="submit" aria-label="${esc(t('chat.send'))}">➤</button>
      </form>
      <div class="sheet-bg" hidden></div>
      <div class="sheet" data-for="settings" hidden>
        <h2>${esc(t('chat.settings'))}</h2>
        <label class="field"><span>${esc(t('chat.persona'))}</span><textarea name="persona" rows="2" placeholder="${esc(t('chat.personaHint'))}"></textarea></label>
        <label class="field"><span>${esc(t('chat.memory'))}</span><textarea name="memory" rows="3" placeholder="${esc(t('chat.memoryHint'))}"></textarea></label>
        <div class="sheet-actions">
          <button class="btn primary" data-act="saveSettings">${esc(t('chat.save'))}</button>
          <button class="btn" data-act="restart">↺ ${esc(t('chat.restart'))}</button>
          <button class="btn" data-act="closeSheet">${esc(t('chat.close'))}</button>
        </div>
      </div>
    </section>`;
  document.body.classList.add('chat-page');
  onCleanup(() => document.body.classList.remove('chat-page'));

  const box = view.querySelector('.messages');
  const form = view.querySelector('.composer');
  const input = form.elements.m;
  const bg = view.querySelector('.chat-bg');
  let painter = null;
  const drawBg = () => { if (painter) { const [c2, w, h] = fitCanvas(bg); painter(c2, w, h, 2); } };
  const drawHead = () => {
    const cv = view.querySelector('.who canvas');
    if (painter) { const [c2, w, h] = fitCanvas(cv); painter(c2, w, h, 0.5); }
  };
  onRedraw(() => { drawBg(); drawHead(); });

  function renderHeader() {
    view.querySelector('.who strong').textContent = character?.name || '';
    view.querySelector('.who small').textContent = `💬 ${formatNumber(count)}`;
    painter = character ? portraitFor(character, () => { drawBg(); drawHead(); }) : null;
    requestAnimationFrame(() => { drawBg(); drawHead(); });
  }

  function bubble(m) {
    const el = document.createElement('div');
    el.className = `msg ${m.role === 'user' ? 'me' : 'them'}`;
    const lang = m.role === 'user' ? uiLang : getLanguage(character?.lang || 'en');
    el.innerHTML = `${m.image ? `<img src="${esc(m.image)}" alt="" loading="lazy">` : ''}<div class="msg-text" lang="${lang.code}">${chatTextHTML(m.text)}</div>
      ${m.role === 'user' ? '' : `<button class="mini-btn" data-say aria-label="${esc(t('story.narrate'))}">🔊</button>`}`;
    el.querySelector('[data-say]')?.addEventListener('click', () => speakText(plainText(m.text), getLanguage(character?.lang || 'en').speech));
    return el;
  }
  function renderMessages() {
    box.innerHTML = '';
    if (character?.greeting) box.append(bubble({ role: 'character', text: character.greeting }));
    messages.forEach((m) => box.append(bubble(m)));
    box.scrollTop = box.scrollHeight;
  }

  async function load() {
    renderHeader();
    renderMessages();
    if (!realId || !hasBackend()) return;
    try {
      const data = await loadCharacter(realId);
      character = { ...character, ...data.character };
      messages = data.chat?.messages || [];
      count = messages.length;
      const sheet = view.querySelector('.sheet');
      sheet.querySelector('[name=persona]').value = data.chat?.persona || '';
      sheet.querySelector('[name=memory]').value = data.chat?.memory || '';
      renderHeader();
      renderMessages();
    } catch (err) { console.warn('chat not loaded', err); }
  }
  load();

  // Menus and settings.
  const prefInputs = view.querySelectorAll('[data-pref]');
  prefInputs.forEach((inp) => { inp.checked = !!prefs()[inp.dataset.pref]; inp.addEventListener('change', () => setChatPrefs(realId || id, { [inp.dataset.pref]: inp.checked })); });
  view.querySelectorAll('[data-menu]').forEach((b) => b.addEventListener('click', () => {
    const name = b.dataset.menu;
    if (name === 'settings') { view.querySelector('.sheet').hidden = false; view.querySelector('.sheet-bg').hidden = false; return; }
    view.querySelectorAll('.menu').forEach((m) => { m.hidden = m.dataset.for !== name || !m.hidden; });
  }));
  const closeSheet = () => { view.querySelector('.sheet').hidden = true; view.querySelector('.sheet-bg').hidden = true; };
  view.querySelector('.sheet-bg').addEventListener('click', closeSheet);
  view.querySelector('[data-act=closeSheet]').addEventListener('click', closeSheet);

  async function ensureReal() {
    if (realId) return realId;
    realId = await ensureSeedCopy(seed.seedId);
    const persona = defaultPersona();
    if (persona) await saveChatSettings(realId, { persona }).catch(() => {});
    history.replaceState(null, '', `#/chat/${encodeURIComponent(realId)}`);
    return realId;
  }

  view.querySelector('[data-act=saveSettings]').addEventListener('click', async (e) => {
    const sheet = view.querySelector('.sheet');
    const btn = e.currentTarget; // read before any await: currentTarget is cleared afterwards
    btn.disabled = true;
    try {
      await ensureReal();
      await saveChatSettings(realId, { persona: sheet.querySelector('[name=persona]').value, memory: sheet.querySelector('[name=memory]').value });
      closeSheet();
    } catch (err) { ctx.showError(sheet, err); }
    btn.disabled = false;
  });
  view.querySelector('[data-act=restart]').addEventListener('click', async () => {
    if (!realId) { closeSheet(); return; }
    if (!confirm(t('chat.restartConfirm'))) return;
    await restartChat(realId).catch(() => {});
    messages = [];
    count = 0;
    renderHeader();
    renderMessages();
    closeSheet();
  });

  async function addPicture(target) {
    const holder = document.createElement('div');
    holder.className = 'msg them pending';
    holder.textContent = t('gen.painting');
    box.append(holder);
    box.scrollTop = box.scrollHeight;
    try {
      await ensureReal();
      const { image } = await chatPicture(realId);
      if (target) target.image = image;
      holder.remove();
      box.append(bubble({ role: 'character', text: '', image }));
    } catch (err) {
      holder.remove();
      ctx.showError(box, err);
    }
    box.scrollTop = box.scrollHeight;
  }
  view.querySelector('[data-act=picnow]').addEventListener('click', () => { view.querySelectorAll('.menu').forEach((m) => { m.hidden = true; }); addPicture(); });

  // Sending.
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 760) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    if (!hasBackend()) { ctx.showError(box, { code: 'network' }); return; }
    input.value = '';
    input.style.height = 'auto';
    box.querySelector('.alert')?.remove();
    const mine = { role: 'user', text };
    messages.push(mine);
    box.append(bubble(mine));
    const typing = document.createElement('div');
    typing.className = 'msg them typing';
    typing.innerHTML = '<span></span><span></span><span></span>';
    box.append(typing);
    box.scrollTop = box.scrollHeight;
    form.querySelector('button').disabled = true;
    try {
      await ensureReal();
      const { reply, count: n } = await sendMessage(realId, text, character?.lang);
      typing.remove();
      const m = { role: 'character', text: reply };
      messages.push(m);
      box.append(bubble(m));
      count = n;
      renderHeader();
      rememberCharacter({ ...character, id: realId }, reply);
      if (prefs().voice && prefs().autoVoice) speakText(plainText(reply), getLanguage(character?.lang || 'en').speech);
      if (prefs().autoPicture && messages.filter((x) => x.role !== 'user').length % 3 === 0) addPicture(m);
    } catch (err) {
      typing.remove();
      messages.pop();
      ctx.showError(box, err, () => {});
      input.value = text;
    }
    form.querySelector('button').disabled = false;
    box.scrollTop = box.scrollHeight;
  });
  onCleanup(stopSpeaking);
}

// ---------- create a character: Spark, Quick or Expert ----------
const FIELD_KEYS = ['name', 'tagline', 'relationship', 'appearance', 'personality', 'backstory', 'scenario', 'greeting'];

export function newCharacterView(view, ctx, params) {
  let mode = params.get('mode') || 'spark';
  const ui = currentLanguage().code;
  view.innerHTML = `
    <section class="create char-create">
      <h1>${esc(t('char.new'))}</h1>
      <div class="mode-tabs" role="tablist">
        ${['spark', 'quick', 'expert'].map((m) => `<button role="tab" data-mode="${m}" class="${m === mode ? 'on' : ''}"><strong>${esc(t(`char.mode.${m}`))}</strong><small>${esc(t(`char.mode.${m}.hint`))}</small></button>`).join('')}
      </div>
      <form class="panel" id="char-form">
        <div class="field idea-field">
          <span>${esc(t('char.idea'))}</span>
          <textarea name="idea" rows="3" maxlength="500" placeholder="${esc(t('char.ideaPlaceholder'))}"></textarea>
          <div class="idea-tools"><button type="button" class="chip" data-act="random">🎲 ${esc(t('create.random'))}</button><button type="button" class="chip" data-act="ideas">✨ ${esc(t('create.ideas'))}</button></div>
          <div class="ideas"></div>
        </div>
        <div class="row">
          <label class="field"><span>${esc(t('create.storyLang'))}</span><select name="lang">${LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === ui ? 'selected' : ''}>${esc(l.native)}</option>`).join('')}</select></label>
          <label class="field"><span>${esc(t('create.style'))}</span><select name="style">${STYLES.map((s) => `<option value="${s}" ${s === 'anime' ? 'selected' : ''}>${esc(t(`style.${s}`))}</option>`).join('')}</select></label>
        </div>
        ${romanceFields()}
        <button type="button" class="btn" data-act="autofill">✨ ${esc(t('char.autofill'))}</button>
        <div class="details">
          <div class="row">
            <label class="field"><span>${esc(t('char.f.name'))}</span><input name="name" maxlength="60"></label>
            <label class="field"><span>${esc(t('explore.gender'))}</span><select name="gender">${['female', 'male', 'nonbinary'].map((g) => `<option value="${g}">${esc(t(`gender.${g}`))}</option>`).join('')}</select></label>
          </div>
          ${FIELD_KEYS.slice(1).map((k) => `<label class="field"><span>${esc(t(`char.f.${k}`))}</span><textarea name="${k}" rows="${k === 'backstory' || k === 'greeting' ? 4 : 2}"></textarea></label>`).join('')}
          <label class="field"><span>${esc(t('char.category'))}</span><select name="category">${CATEGORIES.map((c) => `<option value="${c}">${esc(t(`cat.${c}`))}</option>`).join('')}</select></label>
          <fieldset class="field"><legend>${esc(t('char.traits'))}</legend><div class="chips">${TRAITS.map((tr) => `<label class="chip"><input type="checkbox" name="traits" value="${tr}"><span>${esc(t(`trait.${tr}`))}</span></label>`).join('')}</div></fieldset>
        </div>
        <div class="submit-bar"><button class="btn primary big block" type="submit">✦ ${esc(t('char.create'))}</button></div>
        <p class="note">${esc(t('char.rules'))}</p>
      </form>
    </section>`;
  const form = view.querySelector('#char-form');
  const f = form.elements;

  function applyMode() {
    view.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    form.dataset.mode = mode;
    form.querySelector('.idea-field').hidden = mode === 'expert';
    form.querySelector('[data-act=autofill]').hidden = mode !== 'quick';
    form.querySelector('.details').hidden = mode === 'spark' || (mode === 'quick' && !form.dataset.filled);
  }
  view.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.mode; applyMode(); }));
  applyMode();

  function fill(c) {
    for (const k of FIELD_KEYS) if (f[k]) f[k].value = c[k] || '';
    if (c.gender) f.gender.value = c.gender;
    if (c.category) f.category.value = c.category;
    form.querySelectorAll('[name=traits]').forEach((x) => { x.checked = (c.traits || []).includes(x.value); });
    form.dataset.filled = '1';
    applyMode();
  }

  // Ideas: 6 fresh ones from the AI in the chosen language; the dice picks one.
  let ideaList = [];
  const ideasBox = form.querySelector('.ideas');
  async function loadIdeas() {
    ideasBox.innerHTML = `<span class="note">${esc(t('ads.loading').replace(/…$/, ''))}…</span>`;
    try { ideaList = await promptIdeas(f.lang.value, 'character', '', romanceValues(form)); } catch (err) { ideaList = []; ctx.showError(form, err); }
    if (!ideaList.length) ideaList = FALLBACK_CHARACTER_IDEAS;
    ideasBox.innerHTML = ideaList.map((x, i) => `<button type="button" class="idea" data-idea="${i}">${esc(x)}</button>`).join('');
    ideasBox.querySelectorAll('[data-idea]').forEach((b) => b.addEventListener('click', () => { f.idea.value = ideaList[Number(b.dataset.idea)]; }));
  }
  form.querySelector('[data-act=ideas]').addEventListener('click', loadIdeas);
  form.querySelector('[data-act=random]').addEventListener('click', async () => {
    if (!ideaList.length) await loadIdeas();
    f.idea.value = ideaList[Math.floor(Math.random() * ideaList.length)] || '';
  });

  form.querySelector('[data-act=autofill]').addEventListener('click', async (e) => {
    if (!f.idea.value.trim()) { f.idea.focus(); return; }
    const btn = e.currentTarget;
    btn.disabled = true;
    const overlay = ctx.showGenerating('romance', f['style'].value, [t('char.making')]);
    try { fill(await draftCharacter({ idea: f.idea.value, lang: f.lang.value, ...romanceValues(form) })); } catch (err) { ctx.showError(form, err); }
    overlay.close();
    btn.disabled = false;
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!hasBackend()) { ctx.showError(form, { code: 'network' }); return; }
    if (mode === 'spark' && !f.idea.value.trim()) { f.idea.focus(); return; }
    if (mode !== 'spark' && !f.name.value.trim()) { f.name.focus(); return; }
    const overlay = ctx.showGenerating('romance', f['style'].value, [t('char.making'), t('gen.painting'), t('gen.almost')]);
    try {
      let fields;
      if (mode === 'spark') fields = await draftCharacter({ idea: f.idea.value, lang: f.lang.value, ...romanceValues(form) });
      else {
        fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, f[k].value]));
        fields.gender = f.gender.value;
        fields.category = f.category.value;
        fields.traits = [...form.querySelectorAll('[name=traits]:checked')].map((x) => x.value);
      }
      const c = await createCharacter({ ...fields, ...romanceValues(form), lang: f.lang.value, style: f['style'].value });
      const persona = defaultPersona();
      if (persona) await saveChatSettings(c.id, { persona }).catch(() => {});
      overlay.close();
      location.hash = chatHref(c);
    } catch (err) {
      overlay.close();
      ctx.showError(form, err);
    }
  });
}

const FALLBACK_CHARACTER_IDEAS = [
  'Your cold CEO husband from an arranged marriage who secretly kept every letter you wrote',
  'The rival knight assigned to guard you on a journey across the desert',
  'A ghost librarian who only appears when it rains',
  'Your childhood best friend who comes home after ten years as a famous chef',
  'A pirate captain who kidnaps you by mistake and refuses to admit it',
  'The quiet neighbour who leaves you a new poem under your door every morning',
];

// ---------- Me ----------
export function profileView(view, ctx) {
  const mine = myCharacters().filter((c) => !c.seedId);
  const chats = myCharacters().filter((c) => c.last).length;
  const stories = ctx.myStories();
  const name = displayName();
  const signedIn = !!currentUser() && !!getPrefs().username;
  view.innerHTML = `
    <section class="me">
      ${signedIn ? profileHeader(myProfile(), { actions: `<a class="btn primary" href="#/profile/edit">${esc(t('profile.edit'))}</a><a class="btn" href="#/u/${esc(getPrefs().username)}">${esc(t('profile.viewPublic'))}</a><button class="btn" data-act="share-profile">↗ ${esc(t('story.share'))}</button>` }) : `
      <div class="me-head">
        <span class="avatar big">${esc(initial(name || 'S'))}</span>
        <div>
          <input class="name-input" value="${esc(name)}" placeholder="${esc(t('me.namePlaceholder'))}" maxlength="40" aria-label="${esc(t('me.name'))}">
          <button class="code-chip" data-act="copy" title="${esc(t('premium.code'))}">ID: ${esc(userId().slice(0, 14))}… ⧉</button>
        </div>
      </div>
      ${authConfigured() ? `<p class="note">${esc(t('profile.guestHint'))}</p>` : ''}`}
      <div class="stats">
        <div><strong>${formatNumber(stories.length)}</strong><span>${esc(t('me.stories'))}</span></div>
        <div><strong>${formatNumber(mine.length)}</strong><span>${esc(t('discover.characters'))}</span></div>
        <div><strong>${formatNumber(chats)}</strong><span>${esc(t('nav.chats'))}</span></div>
      </div>
      ${accountBox()}
      <a class="premium-banner" href="#/premium"><span>♛ ${esc(t('premium.title'))}</span><small class="plan-line">${esc(t('premium.subtitle'))}</small><span aria-hidden="true">›</span></a>
      <div class="panel">
        <label class="field"><span>${esc(t('chat.persona'))}</span><textarea name="persona" rows="2" placeholder="${esc(t('chat.personaHint'))}">${esc(defaultPersona())}</textarea></label>
        <p class="note">${esc(t('me.personaNote'))}</p>
      </div>
      <div class="section-head"><h2>${esc(t('discover.characters'))}</h2><a class="btn" href="#/character/new">＋ ${esc(t('char.new'))}</a></div>
      ${mine.length ? `<div class="masonry">${mine.map((c) => characterCard(c, 'tile')).join('')}</div>` : `<p class="empty">${esc(t('me.noCharacters'))}</p>`}
      <div class="section-head"><h2>${esc(t('nav.mine'))}</h2><a class="btn" href="#/create">＋ ${esc(t('hero.cta'))}</a></div>
      ${stories.length ? `<div class="grid">${stories.map(ctx.cardHTML).join('')}</div>` : `<p class="empty">${esc(t('mine.empty'))}</p>`}
    </section>`;
  wireCharacterCards(view);
  ctx.wireCards(view);
  view.querySelector('[data-act=share-profile]')?.addEventListener('click', async (e) => {
    const url = `https://storyverse.kayaswork.workers.dev/#/u/${getPrefs().username}`;
    try { if (navigator.share) await navigator.share({ title: 'Storyverse', url }); else { await navigator.clipboard.writeText(url); e.currentTarget.textContent = t('story.linkCopied'); } } catch { /* cancelled */ }
  });
  view.querySelector('.name-input')?.addEventListener('change', (e) => { setDisplayName(e.target.value.trim()); view.querySelector('.avatar.big').textContent = initial(e.target.value || 'S'); });
  view.querySelector('[name=persona]').addEventListener('change', (e) => setDefaultPersona(e.target.value.trim()));
  view.querySelector('[data-act=copy]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    try { await navigator.clipboard.writeText(userId()); btn.textContent = t('premium.copied'); } catch { /* blocked */ }
  });
  getPlan().then((p) => {
    if (p.premium) view.querySelector('.plan-line').textContent = t('premium.active');
  }).catch(() => {});
  view.querySelector('[data-act=signout]')?.addEventListener('click', async () => { await signOut(); location.hash = '#/welcome'; });
  view.querySelector('[data-act=unblock]')?.addEventListener('click', (e) => { unblockAll(); e.currentTarget.remove(); });
  view.querySelector('[data-act=delete]')?.addEventListener('click', async (e) => {
    if (!confirm(t('me.deleteConfirm'))) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api('/api/account/delete', { method: 'POST', body: {} });
      await deleteFirebaseUser();
      try { ['storyverse.prefs', 'storyverse.onboarded', 'storyverse.characters', 'storyverse.seedChats', 'storyverse.mine', 'storyverse.persona', 'storyverse.name'].forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
      location.hash = '#/welcome';
    } catch (err) {
      btn.disabled = false;
      alert(t(String(err?.code || '').includes('recent-login') ? 'me.deleteRelogin' : 'error.failed'));
    }
  });
  view.querySelector('[data-act=spicy]')?.addEventListener('change', async (e) => {
    setPrefs({ spicy: e.target.checked });
    try { await saveProfile(); } catch (err) { console.warn('not saved', err); }
  });
}

function accountBox() {
  const u = currentUser();
  const p = getPrefs();
  const adult = isAdultYear(p.birthYear);
  return `<div class="panel account-box">
    ${u ? `<p class="acct-line"><strong>@${esc(p.username || '…')}</strong> <span>${esc(u.email || '')}</span></p>`
      : `<p class="note">${esc(t('me.guest'))}</p>${authConfigured() ? `<div class="actions"><a class="btn primary" href="#/signup">${esc(t('auth.createAccount'))}</a><a class="btn" href="#/login">${esc(t('auth.logIn'))}</a></div>` : ''}`}
    <div class="actions"><a class="btn" href="#/survey">⚙ ${esc(t('me.editPrefs'))}</a>${u ? `<button class="btn" data-act="signout">${esc(t('auth.signOut'))}</button>` : ''}</div>
    ${u ? `<button class="link-btn danger" data-act="delete">${esc(t('me.deleteAccount'))}</button>` : ''}
    ${blockedCount() ? `<button class="link-btn" data-act="unblock">${esc(t('me.unblock', { n: formatNumber(blockedCount()) }))}</button>` : ''}
    <p class="fine legal-links"><a href="terms.html">${esc(t('me.terms'))}</a> · <a href="privacy.html">${esc(t('auth.privacy'))}</a> · <a href="child-safety.html">${esc(t('me.safety'))}</a> · <a href="mailto:kayaswork@gmail.com">${esc(t('me.help'))}</a></p>
    ${u && adult ? `<label class="switch-row"><span><strong>🌶 ${esc(t('spicy.title'))}</strong><small>${esc(t('spicy.desc'))}</small></span><input type="checkbox" data-act="spicy" ${p.spicy ? 'checked' : ''}></label>` : ''}
  </div>`;
}

// ---------- the + button: what do you want to make? ----------
export function openCreateSheet() {
  const el = document.createElement('div');
  el.className = 'create-sheet';
  el.innerHTML = `<div class="sheet-bg"></div>
    <div class="sheet">
      <h2>${esc(t('createSheet.title'))}</h2>
      <a class="sheet-big" href="#/create"><span class="ico">📖</span><span><strong>${esc(t('feed.story'))}</strong><small>${esc(t('hero.subtitle'))}</small></span><span>＋</span></a>
      <a class="sheet-big" href="#/drama/new"><span class="ico">🎬</span><span><strong>${esc(t('drama.title'))}</strong><small>${esc(t('drama.newHint'))}</small></span><span>＋</span></a>
      <p class="eyebrow">${esc(t('char.new'))}</p>
      <div class="mode-grid">
        ${['spark', 'quick', 'expert'].map((m) => `<a href="#/character/new?mode=${m}"><strong>${m === 'spark' ? '⚡ ' : m === 'quick' ? '✨ ' : '✍ '}${esc(t(`char.mode.${m}`))}</strong><small>${esc(t(`char.mode.${m}.hint`))}</small></a>`).join('')}
      </div>
    </div>`;
  document.body.append(el);
  const close = () => { el.remove(); window.removeEventListener('hashchange', close); };
  el.querySelector('.sheet-bg').addEventListener('click', close);
  window.addEventListener('hashchange', close);
}
