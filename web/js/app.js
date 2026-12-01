import { LANGUAGES, getLanguage, currentLanguage, detectLanguage, setLanguage, t, formatNumber, languageName } from './i18n.js';
import { buildScene, drawScene, fitCanvas, getImage, drawPicture } from './scene.js';
import { SAMPLE_STORIES } from './stories.js';
import { esc, ICON, GENRES, STYLES, loadMine, saveMine, allStories, findStory, animate, onCleanup, onRedraw, redrawAll, resetView, sceneFor, hrefFor } from './ui.js';
import { refreshCommunity, fetchStory, remember, deleteItem, forget, likeOnServer, isLikedOnServer, ITEM_ID, blockCreator, fetchVoice, serverVoices } from './community.js';
import { dramaView, newDramaView } from './dramaview.js';
import { editProfileView, publicProfileView } from './profile.js';
import { generateStory, continueStory, reportStory, isDemo } from './providers.js';
import { getPlan, getOffers, buy, restore, manageLink, userId, setUserId, hasBackend, adsSupported, watchAd } from './account.js';
import { speak as speakText, stopSpeaking, registerServiceWorker, setupNativeShell } from './platform.js';
import { canRecordVideo, recordStory, saveBlob, pictureBlob, fileNameFor } from './video.js';
import { discoverView, exploreView, feedView, chatsView, chatView, characterView, newCharacterView, profileView, openCreateSheet, chatWithStory, romanceFields, romanceValues } from './social.js';
import { promptIdeas } from './characters.js';
import { welcomeView, signupView, loginView, verifyView, surveyView, usernameView } from './onboarding.js';
import { initAuth, currentUser, needsVerification } from './auth.js';
import { onboarded, loadProfile } from './prefs.js';

const ONBOARDING = ['welcome', 'signup', 'login', 'verify', 'survey', 'username'];


const view = document.getElementById('view');
const langSelect = document.getElementById('lang-select');


// ---------- shell ----------
function renderShell() {
  langSelect.innerHTML = LANGUAGES.map((l) =>
    `<option value="${l.code}" ${l.code === currentLanguage().code ? 'selected' : ''} lang="${l.code}">${esc(l.native)}</option>`).join('');
  langSelect.setAttribute('aria-label', t('lang.label'));
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  const seg = (location.hash.split('?')[0].split('/')[1] || '');
  const route = { mine: 'me', chat: 'chats', character: 'chats', story: '', explore: '' }[seg] ?? seg;
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === route));
  document.title = `Storyverse · ${t('app.tagline')}`;
}

// ---------- story card ----------
function cardHTML(story) {
  const lang = getLanguage(story.lang);
  const showEn = story.titleEn && story.titleEn !== story.title && currentLanguage().code !== story.lang;
  return `
    <a class="card ${story.kind === 'drama' ? 'drama-card' : ''}" href="${esc(hrefFor(story))}" data-id="${esc(story.id)}">
      <div class="card-media">
        <canvas aria-hidden="true"></canvas>
        <span class="badge" lang="${lang.code}">${esc(lang.native)}</span>
        <span class="play-hint" aria-hidden="true">▶</span>
        ${story.kind === 'drama' ? `<span class="badge drama-badge">🎬 ${esc(t('drama.title'))}</span>` : ''}
      </div>
      <div class="card-body">
        <h3 lang="${lang.code}" dir="${lang.dir}">${esc(story.title)}</h3>
        ${showEn ? `<p class="card-sub" lang="en" dir="ltr">${esc(story.titleEn)}</p>` : ''}
        <p class="card-meta">
          <span>${esc(t(`genre.${story.genre}`))}</span>
          <span>${esc(story.kind === 'drama' ? t('drama.episodesOf', { n: formatNumber(story.episodes?.length || story.episodesMade || 1), total: formatNumber(story.plan?.length || story.episodesTotal || 1) }) : t('card.scenes', { n: formatNumber(story.scenes.length) }))}</span>
          ${story.likes ? `<span>♥ ${formatNumber(story.likes)}</span>` : ''}
        </p>
        ${story.author ? `<p class="card-author">${esc(t('card.by', { name: story.author }))}</p>` : ''}
      </div>
    </a>`;
}

// Cards show a still frame, and play a short looping clip on hover or focus.
function wireCards(root) {
  root.querySelectorAll('.card').forEach((card) => {
    const story = findStory(card.dataset.id);
    const canvas = card.querySelector('canvas');
    let stop = null;
    const still = () => { const [ctx, w, h] = fitCanvas(canvas); scenes[0](ctx, w, h, 0); };
    const scenes = story.scenes.map((_, i) => sceneFor(story, i, () => { if (!stop) still(); }));
    requestAnimationFrame(still);
    onRedraw(() => { if (!stop) still(); });
    const start = () => {
      if (stop) return;
      const t0 = performance.now() / 1000;
      stop = animate((now) => {
        const el = now - t0;
        const idx = Math.floor(el / 3) % scenes.length;
        const [ctx, w, h] = fitCanvas(canvas);
        scenes[idx](ctx, w, h, el % 3);
      });
    };
    const end = () => { if (stop) { stop(); stop = null; still(); } };
    card.addEventListener('pointerenter', start);
    card.addEventListener('pointerleave', end);
    card.addEventListener('focus', start);
    card.addEventListener('blur', end);
  });
}

// ---------- views ----------
let feedFilter = 'all';

function homeView() {
  const ui = currentLanguage().code;
  const stories = allStories().filter((s) => feedFilter === 'all' || s.lang === ui);
  view.innerHTML = `
    <section class="hero">
      <div class="hero-copy">
        <h1>${esc(t('hero.title'))}</h1>
        <p>${esc(t('hero.subtitle'))}</p>
        <div class="hero-actions"><a class="btn primary big" href="#/create">✦ ${esc(t('hero.cta'))}</a></div>
      </div>
      <div class="hero-art"><canvas aria-hidden="true"></canvas></div>
    </section>
    <section>
      <div class="section-head">
        <h2>${esc(t('feed.title'))}</h2>
        <div class="chips" role="group">
          <button class="chip ${feedFilter === 'all' ? 'on' : ''}" data-filter="all">${esc(t('feed.all'))}</button>
          <button class="chip ${feedFilter === 'mine' ? 'on' : ''}" data-filter="mine">${esc(t('feed.mine'))}</button>
        </div>
      </div>
      <div class="grid">${stories.map(cardHTML).join('') || `<p class="empty">${esc(t('mine.empty'))}</p>`}</div>
    </section>`;
  view.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { feedFilter = b.dataset.filter; homeView(); }));
  wireCards(view);

  const heroCanvas = view.querySelector('.hero-art canvas');
  const heroScenes = SAMPLE_STORIES.slice(0, 4).map((s) => sceneFor(s, 0));
  const t0 = performance.now() / 1000;
  onCleanup(animate((now) => {
    const el = now - t0;
    const [ctx, w, h] = fitCanvas(heroCanvas);
    heroScenes[Math.floor(el / 5) % heroScenes.length](ctx, w, h, el % 5);
  }));
}

function createView() {
  const ui = currentLanguage().code;
  view.innerHTML = `
    <section class="create">
      <h1>${esc(t('create.title'))}</h1>
      <form id="create-form" class="panel">
        <label class="field">
          <span>${esc(t('create.prompt'))}</span>
          <textarea name="prompt" rows="3" required maxlength="400" placeholder="${esc(t('create.placeholder'))}"></textarea>
        </label>
        <div class="idea-tools"><button type="button" class="chip" data-act="random">🎲 ${esc(t('create.random'))}</button><button type="button" class="chip" data-act="ideas">✨ ${esc(t('create.ideas'))}</button></div>
        <div class="ideas"></div>
        <div class="row">
          <label class="field">
            <span>${esc(t('create.storyLang'))}</span>
            <select name="lang">${LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === ui ? 'selected' : ''}>${esc(l.native)}</option>`).join('')}</select>
          </label>
          <label class="field">
            <span>${esc(t('create.length'))}</span>
            <select name="scenes">
              <option value="3">${esc(t('create.short'))}</option>
              <option value="5">${esc(t('create.medium'))}</option>
              <option value="8" data-premium disabled>${esc(t('create.long', { n: formatNumber(8) }))} ✦</option>
            </select>
          </label>
        </div>
        ${romanceFields()}
        <fieldset class="field">
          <legend>${esc(t('create.genre'))}</legend>
          <div class="chips">${GENRES.map((g, i) => `<label class="chip"><input type="radio" name="genre" value="${g}" ${i === 0 ? 'checked' : ''}><span>${esc(t(`genre.${g}`))}</span></label>`).join('')}</div>
        </fieldset>
        <fieldset class="field">
          <legend>${esc(t('create.style'))}</legend>
          <div class="styles">${STYLES.map((s, i) => `
            <label class="style-opt">
              <input type="radio" name="style" value="${s}" ${i === 3 ? 'checked' : ''}>
              <canvas data-style="${s}" aria-hidden="true"></canvas>
              <span>${esc(t(`style.${s}`))}</span>
            </label>`).join('')}</div>
        </fieldset>
        <label class="switch-row"><span><strong>${esc(t('create.public'))}</strong><small>${esc(t('create.publicHint'))}</small></span><input type="checkbox" name="public" checked></label>
        <div class="submit-bar">
          <button class="btn primary big block" type="submit">✦ ${esc(t('create.submit'))}</button>
          <div class="usage" hidden></div>
        </div>
        ${isDemo() ? `<p class="note">${esc(t('create.demo'))}</p>` : ''}
      </form>
    </section>`;

  const form = view.querySelector('#create-form');
  const preset = new URLSearchParams(location.hash.split('?')[1] || '').get('idea');
  if (preset) form.elements.prompt.value = preset;

  // Prompt ideas: six fresh ones from the AI in the chosen language, and a dice for a random one.
  let ideaList = [];
  const ideasBox = form.querySelector('.ideas');
  async function loadIdeas() {
    ideasBox.innerHTML = `<span class="note">${esc(t('ads.loading').replace(/…$/, ''))}…</span>`;
    try { ideaList = await promptIdeas(form.elements.lang.value, 'story', form.elements.genre.value, romanceValues(form)); } catch (err) { ideaList = []; showError(form, err); }
    if (!ideaList.length) ideaList = FALLBACK_STORY_IDEAS;
    ideasBox.innerHTML = ideaList.map((x, i) => `<button type="button" class="idea" data-idea="${i}">${esc(x)}</button>`).join('');
    ideasBox.querySelectorAll('[data-idea]').forEach((b) => b.addEventListener('click', () => { form.elements.prompt.value = ideaList[Number(b.dataset.idea)]; }));
  }
  form.querySelector('[data-act=ideas]').addEventListener('click', loadIdeas);
  form.querySelector('[data-act=random]').addEventListener('click', async () => {
    if (!ideaList.length) await loadIdeas();
    form.elements.prompt.value = ideaList[Math.floor(Math.random() * ideaList.length)] || '';
  });

  const drawStyles = () => {
    const genre = form.elements.genre.value;
    form.querySelectorAll('canvas[data-style]').forEach((c) => {
      const [ctx, w, h] = fitCanvas(c);
      drawScene(ctx, w, h, buildScene('preview', genre, c.dataset.style), 0);
    });
  };
  requestAnimationFrame(drawStyles);
  onRedraw(drawStyles);
  form.addEventListener('change', (e) => { if (e.target.name === 'genre') drawStyles(); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    const overlay = showGenerating(form.elements.genre.value, form.elements['style'].value);
    try {
      // Read through form.elements: form.lang and form.style are built-in element properties.
      const f = form.elements;
      const story = await generateStory({
        prompt: f.prompt.value, lang: f.lang.value, genre: f.genre.value,
        style: f['style'].value, scenes: Number(f.scenes.value), public: f.public.checked, ...romanceValues(form),
      });
      saveMine([story, ...loadMine()]);
      overlay.close();
      location.hash = `#/story/${story.id}`;
    } catch (err) {
      console.warn('story not created:', err.code || err);
      overlay.close();
      btn.disabled = false;
      showError(form, err, () => showUsage());
      showUsage();
    }
  });

  // Today's allowance, and the long-story option for premium members.
  const usageEl = form.querySelector('.usage');
  async function showUsage() {
    if (!hasBackend()) return;
    try {
      const plan = await getPlan();
      const left = Math.max(0, plan.limit - plan.used);
      usageEl.hidden = false;
      usageEl.innerHTML = plan.premium
        ? `✦ ${esc(t('usage.premium', { left: formatNumber(left), limit: formatNumber(plan.limit) }))}`
        : `${esc(t('usage.free', { left: formatNumber(left), limit: formatNumber(plan.limit) }))} · <a href="#/premium">${esc(t('nav.premium'))}</a>${adButton(plan)}`;
      wireAdButtons(usageEl, () => { form.querySelector('.alert')?.remove(); showUsage(); });
      const long = form.querySelector('option[data-premium]');
      long.disabled = !plan.premium;
      long.value = String(plan.premium ? plan.maxScenes : 8);
      long.textContent = `${t('create.long', { n: formatNumber(plan.premium ? plan.maxScenes : 8) })} ✦`;
    } catch (err) { console.warn('plan unavailable', err); }
  }
  showUsage();
}

const FALLBACK_STORY_IDEAS = [
  'A shy dragon who opens a bakery in Lagos',
  'Two strangers share an umbrella in Seoul and keep meeting every time it rains',
  'A grandmother in Oaxaca whose recipes can bring back memories',
  'A lighthouse that falls in love with a passing ship',
  'A street musician in Lisbon who can hear what people are hiding',
  'A robot in Nairobi learning to tell bedtime stories',
];

// Full-screen "making your story" screen with moving art and changing status lines.
function showGenerating(genre, style, customSteps) {
  const el = document.createElement('div');
  el.className = 'gen';
  el.setAttribute('role', 'status');
  el.innerHTML = `<div class="gen-art"><canvas aria-hidden="true"></canvas></div>
    <p class="gen-step"></p><div class="gen-bar"><i></i></div>`;
  document.body.append(el);
  const canvas = el.querySelector('canvas');
  const art = [0, 1, 2].map((i) => buildScene(`gen-${Date.now()}-${i}`, genre, style));
  const steps = customSteps || [t('create.working'), t('gen.painting'), t('gen.almost')];
  const stepEl = el.querySelector('.gen-step');
  const t0 = performance.now() / 1000;
  const stop = animate((now) => {
    const e = now - t0;
    const [ctx, w, h] = fitCanvas(canvas);
    drawScene(ctx, w, h, art[Math.floor(e / 4) % art.length], e % 4);
    const step = steps[Math.min(steps.length - 1, Math.floor(e / 5))];
    if (stepEl.textContent !== step) stepEl.textContent = step;
  });
  return { close() { stop(); el.remove(); } };
}

// ---------- rewarded ads ----------
// "Watch an ad, get a story" button, for free users in the phone apps while ads are left today.
function adButton(plan) {
  if (!adsSupported() || plan.premium || !plan.ads || plan.ads.left <= 0) return '';
  return `<button type="button" class="btn ad-btn" data-act="ad">▶ ${esc(t('ads.watch', { n: formatNumber(plan.ads.perAd) }))}</button>`;
}

function wireAdButtons(root, onEarned) {
  root.querySelectorAll('[data-act=ad]').forEach((btn) => btn.addEventListener('click', async () => {
    const label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = t('ads.loading');
    try {
      const plan = await watchAd();
      if (plan) {
        btn.replaceWith(Object.assign(document.createElement('p'), { className: 'ok', textContent: t('ads.earned', { n: formatNumber(plan.ads?.perAd || 1) }) }));
        onEarned?.(plan);
        return;
      }
    } catch (err) {
      console.warn('ad not shown', err);
      btn.insertAdjacentHTML('afterend', `<p class="note">${esc(t('ads.failed'))}</p>`);
    }
    btn.disabled = false;
    btn.innerHTML = label;
  }));
}

// A friendly message for API errors, with ways to get more stories when the free limit is reached.
function showError(container, err, onEarned) {
  let box = container.querySelector('.alert');
  if (!box) { box = document.createElement('p'); box.className = 'alert'; box.setAttribute('role', 'alert'); container.append(box); }
  const code = err?.code;
  if (code === 'message_limit') { box.innerHTML = esc(t('error.messageLimit')) + (err.data?.premium ? '' : ` <a href="#/premium">${esc(t('common.goPremium'))}</a>`); return; }
  if (code === 'network') { box.textContent = t('error.offline'); return; }
  const limit = code === 'daily_limit' || code === 'free_capacity';
  const msg = limit && !err.data?.premium ? t('error.limit') : code === 'busy' || code === 'free_capacity' ? t('error.busy') : limit ? t('error.limitPremium') : t('error.failed');
  box.innerHTML = esc(msg) + (limit && !err.data?.premium ? ` <a href="#/premium">${esc(t('common.goPremium'))}</a>` : '');
  if (limit && !err.data?.premium && adsSupported()) {
    getPlan({ refresh: true }).then((plan) => {
      box.insertAdjacentHTML('beforeend', adButton(plan) || `<p class="note">${esc(t('ads.limit'))}</p>`);
      wireAdButtons(box, () => { box.remove(); onEarned?.(); });
    }).catch(() => {});
  }
}

// ---------- premium ----------
function premiumView() {
  view.innerHTML = `
    <section class="premium">
      <p class="eyebrow">✦ Premium</p>
      <h1>${esc(t('premium.title'))}</h1>
      <p class="lead">${esc(t('premium.subtitle'))}</p>
      <ul class="perks">
        <li>${esc(t('premium.f1', { n: formatNumber(200) }))}</li>
        <li>${esc(t('premium.f2', { n: formatNumber(8) }))}</li>
        <li>${esc(t('premium.f3'))}</li>
        <li>${esc(t('premium.noAds'))}</li>
        <li>${esc(t('premium.f4'))}</li>
      </ul>
      <div class="panel plan-box"><p class="note">${esc(t('create.working').replace(/…$/, ''))}…</p></div>
      <details class="panel code-box">
        <summary>${esc(t('premium.code'))}</summary>
        <p class="note">${esc(t('premium.codeHelp'))}</p>
        <p class="code-row"><code>${esc(userId())}</code> <button class="btn" data-act="copy">${esc(t('premium.copy'))}</button></p>
        <form class="code-row" data-act="link">
          <input name="code" placeholder="${esc(t('premium.enterCode'))}" autocomplete="off" spellcheck="false" pattern="[A-Za-z0-9_\\-]{16,64}" required>
          <button class="btn" type="submit">${esc(t('premium.useCode'))}</button>
        </form>
      </details>
    </section>`;

  const box = view.querySelector('.plan-box');
  async function render(refresh = false) {
    if (!hasBackend()) { box.innerHTML = `<p class="note">${esc(t('premium.unavailable'))}</p>`; return; }
    try {
      const plan = await getPlan({ refresh });
      if (plan.premium) {
        const manage = manageLink();
        box.innerHTML = `<p class="ok">✦ ${esc(t('premium.active'))}</p>${manage ? `<a class="btn" href="${esc(manage)}" target="_blank" rel="noopener">${esc(t('premium.manage'))}</a>` : ''}`;
        return;
      }
      const offers = await getOffers();
      if (offers.kind === 'store' && offers.packages.length) {
        box.innerHTML = offers.packages.map((p, i) => `<button class="btn primary" data-buy="${i}">${esc(t('premium.perMonth', { price: p.price }))}</button>`).join('')
          + `<button class="link-btn" data-act="restore">${esc(t('premium.restore'))}</button>`;
        box.querySelectorAll('[data-buy]').forEach((b) => b.addEventListener('click', async () => {
          b.disabled = true;
          try { await buy(offers.packages[Number(b.dataset.buy)]); } catch (err) { console.warn('purchase cancelled or failed', err); }
          render(true);
        }));
        box.querySelector('[data-act=restore]').addEventListener('click', async () => { await restore().catch(() => {}); render(true); });
      } else if (offers.kind === 'web') {
        box.innerHTML = `<button class="btn primary" data-act="buy">${esc(t('premium.subscribe'))}</button>
          <button class="link-btn" data-act="check">${esc(t('premium.checkStatus'))}</button>`;
        box.querySelector('[data-act=buy]').addEventListener('click', () => buy(null));
        box.querySelector('[data-act=check]').addEventListener('click', () => render(true));
      } else {
        box.innerHTML = `<p class="note">${esc(t('premium.unavailable'))}</p>`;
      }
    } catch (err) {
      console.warn(err);
      box.innerHTML = `<p class="alert">${esc(t('error.failed'))}</p>`;
    }
  }
  render();

  view.querySelector('[data-act=copy]').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    try { await navigator.clipboard.writeText(userId()); btn.textContent = t('premium.copied'); } catch { /* clipboard blocked */ }
  });
  view.querySelector('form[data-act=link]').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (setUserId(e.currentTarget.elements.code.value.trim())) premiumView();
  });
  // Coming back from the web checkout: check the subscription again.
  const onFocus = () => render(true);
  window.addEventListener('focus', onFocus);
  onCleanup(() => window.removeEventListener('focus', onFocus));
}

function mineView() {
  const mine = loadMine();
  view.innerHTML = `
    <section>
      <div class="section-head"><h1>${esc(t('nav.mine'))}</h1><a class="btn primary" href="#/create">${esc(t('hero.cta'))}</a></div>
      ${mine.length ? `<div class="grid">${mine.map(cardHTML).join('')}</div>` : `<p class="empty">${esc(t('mine.empty'))}</p>`}
    </section>`;
  wireCards(view);
}

// ---------- story player: vertical clip with captions, narration and translation ----------
function storyView(id) {
  const story = findStory(id);
  if (!story) {
    // Opened from a link: fetch it from the community.
    if (hasBackend() && ITEM_ID.test(id)) {
      view.innerHTML = `<p class="empty">${esc(t('ads.loading'))}</p>`;
      fetchStory(id).then((s) => { remember(s); if (location.hash.startsWith(`#/story/${id}`)) route(); })
        .catch(() => { view.innerHTML = `<p class="empty">${esc(t('error.notFound'))}</p><p class="empty"><a class="btn" href="#/">${esc(t('nav.discover'))}</a></p>`; });
      return;
    }
    location.hash = '#/';
    return;
  }
  const lang = getLanguage(story.lang);
  const hasTranslation = story.scenes.some((s) => s.en);
  let index = 0;
  let playing = true;
  let narrate = false;
  let showEn = false;
  let sceneStart = performance.now() / 1000;
  let scenes = story.scenes.map((_, i) => sceneFor(story, i));

  const videoOk = canRecordVideo();
  view.innerHTML = `
    <section class="player-wrap">
      <div class="stage">
        <div class="player" tabindex="0">
          <canvas aria-hidden="true"></canvas>
          <div class="segments"></div>
          <button class="tap prev" aria-label="‹"></button>
          <button class="tap next" aria-label="›"></button>
          <div class="caption">
            <p class="caption-text" lang="${lang.code}" dir="${lang.dir}"></p>
            <p class="caption-en" lang="en" dir="ltr" hidden></p>
          </div>
          <div class="dock">
            <button class="icon-btn" data-act="narrate" aria-pressed="false" aria-label="${esc(t('story.narrate'))}" title="${esc(t('story.narrate'))}">${ICON.sound}</button>
            ${hasTranslation ? `<button class="icon-btn" data-act="translate" aria-pressed="false" aria-label="${esc(t('story.translation'))}" title="${esc(t('story.translation'))}">${ICON.translate}</button>` : ''}
            <button class="icon-btn main" data-act="play"></button>
            <button class="icon-btn" data-act="picture" aria-label="${esc(t('story.savePicture'))}" title="${esc(t('story.savePicture'))}">${ICON.image}</button>
            ${videoOk ? `<button class="icon-btn" data-act="video" aria-label="${esc(t('story.saveVideo'))}" title="${esc(t('story.saveVideo'))}">${ICON.video}</button>` : ''}
          </div>
          <p class="toast" hidden></p>
        </div>
      </div>
      <aside class="story-info">
        <p class="eyebrow">${esc(t(`genre.${story.genre}`))} · ${esc(t(`style.${story.style}`))}</p>
        <h1 lang="${lang.code}" dir="${lang.dir}">${esc(story.title)}</h1>
        ${story.titleEn && story.titleEn !== story.title ? `<p class="card-sub" lang="en" dir="ltr">${esc(story.titleEn)}</p>` : ''}
        <p class="meta">${esc(t('story.original', { lang: languageName(story.lang) }))}${story.author ? ` · ${/^[a-z0-9_.]{3,24}$/.test(story.author) ? `<a href="#/u/${esc(story.author)}">${esc(t('card.by', { name: '@' + story.author }))}</a>` : esc(t('card.by', { name: story.author }))}` : ''}</p>
        ${story.cast?.some((c) => c.image) ? `<div class="cast">${story.cast.map((c) => `<span class="cast-chip">${c.image ? `<img class="face" src="${esc(c.image)}" alt="" width="34" height="34">` : ''}<span><b>${esc(c.name)}</b></span></span>`).join('')}</div>` : ''}
        ${videoOk ? `<div class="actions"><button class="btn" data-act="video2">${ICON.video.replace('<svg', '<svg width="20" height="20"')} ${esc(t('story.saveVideo'))}</button></div>` : ''}
        <ol class="scene-list"></ol>
        <div class="actions">
          ${hasBackend() ? `<button class="btn" data-act="chatstory">💬 ${esc(t('story.chatCharacter'))}</button>` : ''}
          <a class="btn" href="#/create?idea=${encodeURIComponent(story.prompt || story.titleEn || story.title)}">✨ ${esc(t('story.useIdea'))}</a>
        </div>
        ${story.prompt ? `<p class="prompt-line"><span>${esc(t('story.prompt'))}</span> ${esc(story.prompt)}</p>` : ''}
        ${story.mine ? `<button class="btn primary" data-act="continue">${esc(t('story.continue'))}</button>` : ''}
        <div class="actions">
          <button class="btn ${isLikedOnServer(story.id) ? 'on' : ''}" data-act="like">♥ ${story.likes ? formatNumber(story.likes) : esc(t('feed.like'))}</button>
          <button class="btn" data-act="share">↗ ${esc(t('story.share'))}</button>
        </div>
        ${story.mine ? `<button class="link-btn danger" data-act="delete">🗑 ${esc(t('story.delete'))}</button>` : `<button class="link-btn" data-act="report">⚑ ${esc(t('story.report'))}</button>`}
        ${!story.mine && story.creator ? `<button class="link-btn" data-act="block">🚫 ${esc(t('story.block'))}</button>` : ''}
      </aside>
    </section>`;

  const canvas = view.querySelector('.player canvas');
  const segs = view.querySelector('.segments');
  const capText = view.querySelector('.caption-text');
  const capEn = view.querySelector('.caption-en');
  const list = view.querySelector('.scene-list');
  const playBtn = view.querySelector('[data-act=play]');

  const duration = (i) => Math.min(14, Math.max(6, 3 + story.scenes[i].text.length * 0.05));

  function renderStatic() {
    segs.innerHTML = story.scenes.map(() => '<span><i></i></span>').join('');
    list.innerHTML = story.scenes.map((s, i) => `
      <li data-i="${i}">
        <button>
          <span class="thumb"><canvas aria-hidden="true"></canvas></span>
          <span class="txt">
            <span class="scene-n">${esc(t('story.scene', { n: formatNumber(i + 1) }))}</span>
            <span lang="${lang.code}" dir="${lang.dir}">${esc(s.text)}</span>
            ${showEn && s.en ? `<span class="en" lang="en" dir="ltr">${esc(s.en)}</span>` : ''}
          </span>
        </button>
      </li>`).join('');
    list.querySelectorAll('li').forEach((li) => {
      const i = Number(li.dataset.i);
      li.addEventListener('click', () => { go(i); if (window.innerWidth <= 760) window.scrollTo({ top: 0, behavior: 'smooth' }); });
      const c = li.querySelector('canvas');
      const paint = () => { const [ctx, w, h] = fitCanvas(c); scenes[i](ctx, w, h, 0.5); };
      requestAnimationFrame(paint);
      if (story.scenes[i].image) getImage(story.scenes[i].image, paint);
    });
    sync();
  }

  function sync() {
    const s = story.scenes[index];
    capText.textContent = s.text;
    capEn.textContent = s.en || '';
    capEn.hidden = !(showEn && s.en);
    list.querySelectorAll('li').forEach((li, i) => li.classList.toggle('on', i === index));
    playBtn.innerHTML = playing ? ICON.pause : ICON.play;
    playBtn.setAttribute('aria-label', playing ? t('story.pause') : t('story.play'));
    segs.querySelectorAll('span').forEach((seg, i) => seg.classList.toggle('done', i < index));
  }

  // Narration: the server's recording when the scene has one, otherwise the device's voice.
  let audio = null;
  function stopAudio() { if (audio) { audio.pause(); audio = null; } stopSpeaking(); }
  onCleanup(stopAudio);
  // Narration: a saved recording, else the server's human-sounding narrator, else the device voice.
  let speakToken = 0;
  async function speak() {
    if (!narrate) return;
    stopAudio();
    const my = ++speakToken;
    const scene = story.scenes[index];
    const device = () => { if (my === speakToken) speakText(scene.text, lang.speech); };
    let url = scene.audio || null;
    if (!url && serverVoices(story.id)) url = await Promise.race([fetchVoice(story.id, `s${index}`), new Promise((r) => setTimeout(() => r(null), 8000))]);
    if (my !== speakToken || !narrate) return;
    if (!url) { device(); return; }
    audio = new Audio(url);
    audio.play().catch(device);
    // Get the next scene's voice ready.
    if (serverVoices(story.id) && index + 1 < story.scenes.length) fetchVoice(story.id, `s${index + 1}`);
  }

  function go(i) {
    index = (i + story.scenes.length) % story.scenes.length;
    sceneStart = performance.now() / 1000;
    sync();
    speak();
  }

  let pausedAt = 0;
  onCleanup(animate((now) => {
    const el = playing ? now - sceneStart : pausedAt;
    if (playing) pausedAt = el;
    const d = duration(index);
    if (playing && el >= d) {
      if (index === story.scenes.length - 1) { playing = false; pausedAt = d; sync(); }
      else go(index + 1);
      return;
    }
    const [ctx, w, h] = fitCanvas(canvas);
    scenes[index](ctx, w, h, el);
    const bar = segs.children[index]?.firstElementChild;
    if (bar) bar.style.transform = `scaleX(${Math.min(1, el / d)})`;
    [...segs.children].forEach((seg, i) => { if (i !== index) seg.firstElementChild.style.transform = `scaleX(${i < index ? 1 : 0})`; });
  }));

  playBtn.addEventListener('click', () => {
    if (!playing && index === story.scenes.length - 1 && pausedAt >= duration(index)) { go(0); playing = true; sync(); return; }
    playing = !playing;
    sceneStart = performance.now() / 1000 - pausedAt;
    sync();
  });
  view.querySelector('.prev').addEventListener('click', () => go(index - 1));
  view.querySelector('.next').addEventListener('click', () => go(index + 1));
  view.querySelector('[data-act=narrate]').addEventListener('click', (e) => {
    narrate = !narrate;
    e.currentTarget.setAttribute('aria-pressed', narrate);
    if (narrate) speak(); else stopAudio();
  });
  view.querySelector('[data-act=translate]')?.addEventListener('click', (e) => {
    showEn = !showEn;
    e.currentTarget.setAttribute('aria-pressed', showEn);
    renderStatic();
  });
  view.querySelector('[data-act=continue]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    let scene;
    try {
      scene = await continueStory(story);
    } catch (err) {
      btn.disabled = false;
      showError(view.querySelector('.story-info'), err);
      return;
    }
    story.scenes.push(scene);
    saveMine(loadMine().map((s) => (s.id === story.id ? story : s)));
    scenes = story.scenes.map((_, i) => sceneFor(story, i));
    btn.disabled = false;
    renderStatic();
    playing = true;
    go(story.scenes.length - 1);
  });
  view.querySelector('[data-act=chatstory]')?.addEventListener('click', (e) => chatWithStory(story, e.currentTarget, { showError, showGenerating }));

  view.querySelector('[data-act=like]').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    const on = !b.classList.contains('on');
    b.classList.toggle('on', on);
    try { const n = await likeOnServer(story.id, on); if (n != null) b.textContent = `♥ ${formatNumber(n)}`; } catch { /* offline */ }
  });
  view.querySelector('[data-act=block]')?.addEventListener('click', () => {
    if (!confirm(t('story.blockConfirm'))) return;
    blockCreator(story.creator);
    location.hash = '#/';
  });
  view.querySelector('[data-act=share]').addEventListener('click', () => shareLink(story, view.querySelector('.story-info')));
  view.querySelector('[data-act=delete]')?.addEventListener('click', async (e) => {
    if (!confirm(t('story.deleteConfirm'))) return;
    e.currentTarget.disabled = true;
    try { if (ITEM_ID.test(story.id)) await deleteItem(story.id); } catch (err) { showError(view.querySelector('.story-info'), err); return; }
    saveMine(loadMine().filter((s) => s.id !== story.id));
    forget(story.id);
    location.hash = '#/me';
  });
  // App stores require a way to flag offensive AI-generated content.
  view.querySelector('[data-act=report]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    await reportStory(story);
    btn.textContent = t('story.reported');
  });
  // Swipe left/right on the player to change scene (mirrored for right-to-left stories).
  const player = view.querySelector('.player');
  let swipe = null;
  player.addEventListener('pointerdown', (e) => { swipe = { x: e.clientX, y: e.clientY }; });
  player.addEventListener('pointerup', (e) => {
    if (!swipe) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      const forward = (dx < 0) !== (document.documentElement.dir === 'rtl');
      go(index + (forward ? 1 : -1));
    }
  });

  // Saving pictures and videos.
  const toast = view.querySelector('.toast');
  let toastTimer;
  function showToast(text, sticky = false) {
    toast.hidden = false;
    toast.textContent = text;
    clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(() => { toast.hidden = true; }, 2600);
  }
  view.querySelector('[data-act=picture]').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const blob = await pictureBlob(story.scenes[index], scenes[index]);
      const ext = blob.type.includes('png') ? 'png' : 'jpg';
      await saveBlob(blob, fileNameFor(story, ext, `scene-${index + 1}`));
      showToast(t('story.pictureSaved'));
    } catch (err) { console.warn('picture not saved', err); showToast(t('error.failed')); }
    btn.disabled = false;
  });
  let recording = false;
  async function saveVideo() {
    if (recording) return;
    recording = true;
    const buttons = view.querySelectorAll('[data-act=video], [data-act=video2]');
    buttons.forEach((b) => { b.disabled = true; });
    const wasPlaying = playing;
    playing = false;
    stopAudio();
    try {
      showToast(t('story.savingVideo', { p: formatNumber(0) }), true);
      const blob = await recordStory({
        story,
        painters: scenes,
        durations: story.scenes.map((_, i) => Math.min(8, duration(i))),
        dir: lang.dir,
        onProgress: (p) => { toast.textContent = t('story.savingVideo', { p: formatNumber(Math.round(p * 100)) }); },
      });
      const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
      await saveBlob(blob, fileNameFor(story, ext));
      showToast(t('story.videoSaved'));
    } catch (err) {
      console.warn('video not saved', err);
      showToast(t('error.failed'));
    }
    recording = false;
    buttons.forEach((b) => { b.disabled = false; });
    playing = wasPlaying;
    sceneStart = performance.now() / 1000 - pausedAt;
    sync();
  }
  view.querySelectorAll('[data-act=video], [data-act=video2]').forEach((b) => b.addEventListener('click', saveVideo));

  const onKey = (e) => {
    if (e.key === 'ArrowRight') go(index + (lang.dir === 'rtl' ? -1 : 1));
    if (e.key === 'ArrowLeft') go(index + (lang.dir === 'rtl' ? 1 : -1));
  };
  document.addEventListener('keydown', onKey);
  onCleanup(() => document.removeEventListener('keydown', onKey));

  renderStatic();
}

// Share a link to a story or drama (the website opens it straight away).
const SITE = 'https://storyverse.kayaswork.workers.dev/';
export async function shareLink(item, box) {
  const url = `${SITE}${hrefFor(item)}`;
  try {
    if (navigator.share) { await navigator.share({ title: item.title, url }); return; }
    await navigator.clipboard.writeText(url);
    box.insertAdjacentHTML('beforeend', `<p class="ok">${esc(t('story.linkCopied'))}</p>`);
  } catch { /* cancelled */ }
}

// ---------- router ----------
function route() {
  resetView();
  renderShell();
  const [path, query] = location.hash.split('?');
  const [, nameRaw, idRaw] = path.split('/');
  const name = nameRaw || '';
  const id = idRaw ? decodeURIComponent(idRaw) : '';
  const params = new URLSearchParams(query || '');
  // First visit: welcome and survey before anything else. Signed in but email unconfirmed: confirm first.
  if (!ONBOARDING.includes(name) && !onboarded()) { location.replace('#/welcome'); return; }
  if (!ONBOARDING.includes(name) && needsVerification()) { location.replace('#/verify'); return; }
  document.body.classList.toggle('onboarding', ONBOARDING.includes(name));
  document.body.classList.toggle('story-page', name === 'story' || (name === 'drama' && id !== 'new'));
  document.body.classList.toggle('feed-page', name === 'foryou');
  const ctx = { cardHTML, wireCards, showError, showGenerating, myStories: loadMine };
  if (name === 'welcome') welcomeView(view);
  else if (name === 'signup') signupView(view);
  else if (name === 'login') loginView(view);
  else if (name === 'verify') verifyView(view);
  else if (name === 'survey') surveyView(view);
  else if (name === 'username') usernameView(view);
  else if (name === 'create') createView();
  else if (name === 'mine' || name === 'me') profileView(view, ctx);
  else if (name === 'premium') premiumView();
  else if (name === 'story' && id) storyView(id);
  else if (name === 'profile' && id === 'edit') editProfileView(view, ctx);
  else if (name === 'u' && id) publicProfileView(view, ctx, id);
  else if (name === 'drama' && id === 'new') newDramaView(view, ctx, params);
  else if (name === 'drama' && id) dramaView(view, ctx, id, params);
  else if (name === 'explore') exploreView(view, ctx, params);
  else if (name === 'foryou') feedView(view, ctx);
  else if (name === 'chats') chatsView(view, ctx);
  else if (name === 'chat' && id) chatView(view, ctx, id);
  else if (name === 'character' && id === 'new') newCharacterView(view, ctx, params);
  else if (name === 'character' && id) characterView(view, ctx, id);
  else discoverView(view, ctx);
  window.scrollTo(0, 0);
}

document.getElementById('create-btn')?.addEventListener('click', (e) => { e.preventDefault(); openCreateSheet(); });

langSelect.addEventListener('change', async () => {
  await setLanguage(langSelect.value);
  route();
});
window.addEventListener('hashchange', route);
let resizeTimer;
// Only redraw canvases on resize. Re-rendering the view would wipe a half-typed form,
// and on phones the on-screen keyboard fires resize events.
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => redrawAll(), 150); });

setupNativeShell();
registerServiceWorker();
await setLanguage(detectLanguage());
// Know who's signed in before showing anything; pick up their saved preferences.
await initAuth();
if (currentUser()) loadProfile().catch(() => {});
route();
// New community stories: fetched in the background, shown on Discover and Explore when they arrive.
refreshCommunity().then((changed) => {
  const seg = location.hash.split('?')[0].split('/')[1] || '';
  if (changed && ['', 'explore'].includes(seg) && !document.activeElement?.matches('input, textarea, select')) route();
}).catch((err) => console.warn('community feed unavailable', err.code || err));
