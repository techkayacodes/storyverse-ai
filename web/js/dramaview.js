// AI Dramas: the vertical episode player and the "new drama" form.
//
// A drama has a cast, a plan for every episode, and the episodes made so far. Each scene has a
// picture and a few spoken lines. Lines are voiced with the device's voices (each character gets
// its own pitch and voice) and shown as subtitles with the speaker's name.
import { t, currentLanguage, getLanguage, LANGUAGES, formatNumber } from './i18n.js';
import { fitCanvas, getImage } from './scene.js';
import { esc, ICON, STYLES, findStory, loadMine, saveMine, animate, onCleanup, sceneFor } from './ui.js';
import { speak, stopSpeaking } from './platform.js';
import { api, hasBackend, updateUsage } from './account.js';
import { fetchDrama, remember, withPreview, likeOnServer, isLikedOnServer, deleteItem, reportItem, forget, ITEM_ID, blockCreator, fetchVoice, serverVoices } from './community.js';
import { romanceFields, romanceValues } from './social.js';
import { promptIdeas } from './characters.js';

export const DRAMA_GENRES = ['romance', 'mystery', 'fantasy', 'scifi', 'thriller', 'comedy', 'family', 'revenge'];
const CAST_COLORS = ['#ff7ab6', '#7cc4ff', '#ffd166', '#9bf6a5'];

// Each cast member gets a stable voice: pitch by gender, a different device voice and pace by position.
function voiceFor(d, who) {
  const i = d.cast.findIndex((c) => c.name === who);
  if (i < 0) return { pitch: 1, rate: 0.95, voice: 0 };
  const g = d.cast[i].gender;
  return { pitch: g === 'male' ? 0.96 : g === 'female' ? 1.04 : 1, rate: 1, voice: d.cast.slice(0, i).filter((c) => c.gender === g).length, gender: g };
}

function saveIfMine(d) {
  const mine = loadMine();
  if (mine.some((s) => s.id === d.id)) saveMine(mine.map((s) => (s.id === d.id ? withPreview({ ...d, scenes: undefined }) : s)));
}

export function dramaView(view, ctx, id, params) {
  let d = findStory(id);
  const needsFetch = hasBackend() && ITEM_ID.test(id) && (!d || !d.episodes || (d.episodesMade && d.episodes.length < d.episodesMade));
  if (needsFetch) {
    view.innerHTML = `<p class="empty">${esc(t('ads.loading'))}</p>`;
    fetchDrama(id).then((full) => {
      if (!location.hash.startsWith(`#/drama/${id}`)) return;
      remember(full);
      if (full.mine) saveIfMine(full);
      render(full);
    }).catch((err) => {
      view.innerHTML = `<p class="empty">${esc(err.code === 'spicy_only' ? t('drama.spicyOnly') : t('error.failed'))}</p><p class="empty"><a class="btn" href="#/">${esc(t('nav.discover'))}</a></p>`;
    });
    if (!d?.episodes) return;
  }
  if (!d?.episodes) { location.hash = '#/'; return; }
  render(d);

  function render(drama) {
    d = drama;
    const lang = getLanguage(d.lang);
    const total = d.plan?.length || d.episodesTotal || d.episodes.length;
    let ep = Math.min(d.episodes.length, Math.max(1, Number(params.get('ep')) || 1));
    let episode = d.episodes[ep - 1];
    let steps = [];
    let step = 0;
    let playing = true;
    let voiceOn = true;
    let showEn = false;
    let token = 0;
    let stepStart = performance.now() / 1000;
    let stepLen = 3;
    let painters = [];
    const liked = isLikedOnServer(d.id);

    view.innerHTML = `
      <section class="player-wrap drama">
        <div class="stage">
          <div class="player" tabindex="0">
            <canvas aria-hidden="true"></canvas>
            <div class="segments"></div>
            <p class="ep-tag"></p>
            <button class="tap prev" aria-label="‹"></button>
            <button class="tap next" aria-label="›"></button>
            <div class="subs" aria-live="polite">
              <span class="who"></span>
              <p class="line" lang="${lang.code}" dir="${lang.dir}"></p>
              <p class="line-en" lang="en" dir="ltr" hidden></p>
            </div>
            <div class="end-card" hidden></div>
            <div class="intro-card" hidden></div>
            <div class="dock">
              <button class="icon-btn" data-act="voice" aria-pressed="true" aria-label="${esc(t('drama.voices'))}" title="${esc(t('drama.voices'))}">${ICON.sound}</button>
              ${d.lang !== 'en' ? `<button class="icon-btn" data-act="translate" aria-pressed="false" aria-label="${esc(t('story.translation'))}" title="${esc(t('story.translation'))}">${ICON.translate}</button>` : ''}
              <button class="icon-btn main" data-act="play"></button>
              <button class="icon-btn ${liked ? 'on' : ''}" data-act="like" aria-label="${esc(t('feed.like'))}">♥</button>
            </div>
          </div>
        </div>
        <aside class="story-info">
          <p class="eyebrow">🎬 ${esc(t('drama.title'))} · ${esc(t(`genre.${d.genre}`))}</p>
          <h1 lang="${lang.code}" dir="${lang.dir}">${esc(d.title)}</h1>
          ${d.titleEn && d.titleEn !== d.title ? `<p class="card-sub" lang="en" dir="ltr">${esc(d.titleEn)}</p>` : ''}
          ${d.logline ? `<p class="logline" lang="${lang.code}" dir="${lang.dir}">${esc(d.logline)}</p>` : ''}
          ${d.loglineEn && d.loglineEn !== d.logline ? `<p class="card-sub" lang="en" dir="ltr">${esc(d.loglineEn)}</p>` : ''}
          <p class="meta">${d.author ? `${/^[a-z0-9_.]{3,24}$/.test(d.author) ? `<a href="#/u/${esc(d.author)}">${esc(t('card.by', { name: '@' + d.author }))}</a>` : esc(t('card.by', { name: d.author }))} · ` : ''}${esc(t('drama.episodesOf', { n: formatNumber(d.episodes.length), total: formatNumber(total) }))}${d.likes ? ` · ♥ ${formatNumber(d.likes)}` : ''}</p>
          <div class="cast">${d.cast.map((c, i) => castChip(c, i)).join('')}</div>
          <h2 class="eps-title">${esc(t('drama.episodes'))}</h2>
          <ol class="episodes"></ol>
          <div class="actions owner-actions"></div>
          <div class="actions">
            ${d.mine ? `<button class="link-btn danger" data-act="delete">🗑 ${esc(t('drama.delete'))}</button>` : `<button class="link-btn" data-act="report">⚑ ${esc(t('story.report'))}</button>`}
            ${!d.mine && d.creator ? `<button class="link-btn" data-act="block">🚫 ${esc(t('story.block'))}</button>` : ''}
          </div>
        </aside>
      </section>`;

    const canvas = view.querySelector('.player canvas');
    const segs = view.querySelector('.segments');
    const whoEl = view.querySelector('.who');
    const lineEl = view.querySelector('.line');
    const enEl = view.querySelector('.line-en');
    const endCard = view.querySelector('.end-card');
    const introCard = view.querySelector('.intro-card');
    const playBtn = view.querySelector('[data-act=play]');
    const epList = view.querySelector('.episodes');
    const ownerBox = view.querySelector('.owner-actions');

    function renderEpisodes() {
      epList.innerHTML = Array.from({ length: total }, (_, i) => {
        const e = d.episodes[i];
        const title = e?.title || d.plan?.[i]?.title || '';
        return `<li class="${i + 1 === ep ? 'on' : ''} ${e ? '' : 'locked'}"><button ${e ? `data-ep="${i + 1}"` : 'disabled'}>
          <span class="ep-n">${esc(t('drama.ep', { n: formatNumber(i + 1) }))}</span><span>${esc(title)}</span>${e ? '' : ' <span aria-hidden="true">🔒</span>'}</button></li>`;
      }).join('');
      epList.querySelectorAll('[data-ep]').forEach((b) => b.addEventListener('click', () => loadEpisode(Number(b.dataset.ep))));
      ownerBox.innerHTML = d.mine && d.episodes.length < total && hasBackend()
        ? `<button class="btn primary" data-act="next">✦ ${esc(t('drama.makeNext', { n: formatNumber(d.episodes.length + 1) }))}</button>` : '';
      ownerBox.querySelector('[data-act=next]')?.addEventListener('click', makeNext);
    }

    function loadEpisode(n) {
      ep = n;
      episode = d.episodes[n - 1];
      painters = episode.scenes.map((_, i) => sceneFor({ id: `${d.id}:e${n}`, genre: d.genre, style: d.style, scenes: episode.scenes }, i));
      episode.scenes.forEach((s) => { if (s.image) getImage(s.image); });
      steps = episode.scenes.flatMap((s, si) => s.lines.map((line, li) => ({ si, line, key: `e${n}-s${si}-l${li}` })));
      prefetchVoices(steps.map((x) => x.key));
      segs.innerHTML = steps.map(() => '<span><i></i></span>').join('');
      view.querySelector('.ep-tag').textContent = `${t('drama.ep', { n: formatNumber(n) })} · ${episode.title}`;
      endCard.hidden = true;
      renderEpisodes();
      history.replaceState(null, '', `#/drama/${encodeURIComponent(d.id)}?ep=${n}`);
      showIntro(n);
    }

    // Before each episode: what it's about, and (for episode 1) who's who.
    function showIntro(n) {
      playing = false;
      token++;
      stopVoice();
      step = 0;
      sync();
      const plan = d.plan?.[n - 1] || {};
      const about = n === 1 ? d.logline : plan.summary;
      const aboutEn = n === 1 ? d.loglineEn : plan.summaryEn;
      introCard.hidden = false;
      introCard.closest('.player').classList.add('intro-open');
      introCard.innerHTML = `
        <p class="intro-ep">${esc(t('drama.ep', { n: formatNumber(n) }))}${total ? ` / ${formatNumber(total)}` : ''}</p>
        <h2 lang="${lang.code}" dir="${lang.dir}">${esc(episode.title)}</h2>
        ${about ? `<p class="intro-about" lang="${lang.code}" dir="${lang.dir}">${esc(about)}</p>` : ''}
        ${aboutEn && aboutEn !== about && currentLanguage().code !== d.lang ? `<p class="intro-en" lang="en" dir="ltr">${esc(aboutEn)}</p>` : ''}
        ${n === 1 ? `<div class="intro-cast">${d.cast.map((c, i) => `<div class="intro-person" style="--c:${CAST_COLORS[i % 4]}">${face(c, i, 64)}<b>${esc(c.name)}</b>${c.role ? `<small>${esc(c.role)}</small>` : ''}</div>`).join('')}</div>` : ''}
        <button class="btn primary big" data-act="watch">▶ ${esc(t('drama.watchEp', { n: formatNumber(n) }))}</button>`;
      introCard.querySelector('[data-act=watch]').addEventListener('click', () => { introCard.hidden = true; introCard.closest('.player').classList.remove('intro-open'); playing = true; go(0); });
    }

    function sync() {
      const s = steps[step];
      const i = d.cast.findIndex((c) => c.name === s.line.who);
      const person = i >= 0 ? d.cast[i] : null;
      whoEl.innerHTML = person ? `${person.image ? `<img src="${esc(person.image)}" alt="">` : ''}${esc(person.name)}` : esc(s.line.who);
      whoEl.classList.toggle('no-face', !person?.image);
      whoEl.hidden = s.line.who === 'Narrator';
      whoEl.style.setProperty('--c', CAST_COLORS[(i < 0 ? 0 : i) % 4]);
      lineEl.textContent = s.line.text;
      lineEl.classList.toggle('narration', s.line.who === 'Narrator');
      enEl.textContent = s.line.en || '';
      enEl.hidden = !(showEn && s.line.en && s.line.en !== s.line.text);
      playBtn.innerHTML = playing ? ICON.pause : ICON.play;
      playBtn.setAttribute('aria-label', playing ? t('story.pause') : t('story.play'));
      [...segs.children].forEach((seg, k) => { seg.firstElementChild.style.transform = `scaleX(${k < step ? 1 : 0})`; });
    }

    // Each line stays up for its reading time, or until its voice finishes, whichever is longer.
    // Voices: the server's human-sounding voice for each line when available (fetched a few lines
    // ahead), otherwise the device's best voice.
    let lineAudio = null;
    const stopVoice = () => { if (lineAudio) { lineAudio.pause(); lineAudio = null; } stopSpeaking(); };
    function prefetchVoices(keys) {
      if (!serverVoices(d.id)) return;
      // One at a time, in order, so the next lines are usually ready before they're needed.
      (async () => { for (const k of keys) { if (!serverVoices(d.id)) return; await fetchVoice(d.id, k); } })();
    }

    function go(k) {
      if (k >= steps.length) { finish(); return; }
      step = Math.max(0, k);
      endCard.hidden = true;
      stepStart = performance.now() / 1000;
      const { line, key } = steps[step];
      stepLen = Math.min(9, 1.6 + line.text.length * 0.055);
      const my = ++token;
      sync();
      stopVoice();
      if (!playing) return;
      // Without a voice, each line stays up for its reading time; with one, until it's spoken.
      let spoken = !voiceOn;
      let timed = false;
      const advance = () => { if (my === token && playing && spoken && timed) go(step + 1); };
      const done = () => { spoken = true; setTimeout(advance, 380); };
      setTimeout(() => { timed = true; advance(); }, (voiceOn ? 1.2 : stepLen) * 1000);
      if (!voiceOn) return;
      const deviceVoice = () => { if (my === token) speak(line.text, lang.speech, voiceFor(d, line.who)).then(done); };
      if (!serverVoices(d.id)) { deviceVoice(); return; }
      Promise.race([fetchVoice(d.id, key), new Promise((r) => setTimeout(() => r(null), 8000))]).then((url) => {
        if (my !== token) return;
        if (!url) { deviceVoice(); return; }
        lineAudio = new Audio(url);
        lineAudio.onloadedmetadata = () => { if (Number.isFinite(lineAudio?.duration)) stepLen = lineAudio.duration + 0.4; };
        lineAudio.onended = done;
        lineAudio.onerror = deviceVoice;
        lineAudio.play().catch(deviceVoice);
      });
    }

    function finish() {
      playing = false;
      token++;
      stopVoice();
      sync();
      const next = d.episodes[ep];
      endCard.hidden = false;
      endCard.innerHTML = `<p class="eyebrow">${esc(t('drama.ep', { n: formatNumber(ep) }))}</p><h2>${esc(ep >= total ? t('drama.theEnd') : t('drama.toBeContinued'))}</h2>
        ${next ? `<button class="btn primary" data-act="nextep">▶ ${esc(t('drama.ep', { n: formatNumber(ep + 1) }))}</button>`
          : ep < total && d.mine && hasBackend() ? `<button class="btn primary" data-act="make">✦ ${esc(t('drama.makeNext', { n: formatNumber(ep + 1) }))}</button>`
          : ep < total ? `<p class="note">${esc(t('drama.comingSoon'))}</p>` : ''}
        <button class="btn" data-act="replay">↺ ${esc(t('drama.replay'))}</button>`;
      endCard.querySelector('[data-act=nextep]')?.addEventListener('click', () => loadEpisode(ep + 1));
      endCard.querySelector('[data-act=make]')?.addEventListener('click', makeNext);
      endCard.querySelector('[data-act=replay]').addEventListener('click', () => { playing = true; go(0); });
    }

    async function makeNext(e) {
      const btn = e.currentTarget;
      btn.disabled = true;
      const overlay = ctx.showGenerating(d.genre === 'romance' ? 'romance' : 'mystery', d.style, [t('drama.writing'), t('gen.painting'), t('gen.almost')]);
      try {
        const { episode: newEp, usage } = await api(`/api/dramas/${d.id}/next`, { method: 'POST', body: {} });
        updateUsage(usage);
        d.episodes.push(newEp);
        saveIfMine(d);
        remember(d);
        overlay.close();
        loadEpisode(newEp.n);
      } catch (err) {
        overlay.close();
        btn.disabled = false;
        ctx.showError(view.querySelector('.story-info'), err);
      }
    }

    onCleanup(() => { token++; stopVoice(); });
    onCleanup(animate((now) => {
      if (!steps.length) return;
      const el = playing ? now - stepStart : 0;
      const [c2, w, h] = fitCanvas(canvas);
      painters[steps[step].si](c2, w, h, now % 1000);
      const bar = segs.children[step]?.firstElementChild;
      if (bar && playing) bar.style.transform = `scaleX(${Math.min(1, el / stepLen)})`;
    }));

    playBtn.addEventListener('click', () => {
      if (!introCard.hidden) { introCard.querySelector('[data-act=watch]').click(); return; }
      if (!endCard.hidden) { playing = true; go(0); return; }
      playing = !playing;
      if (playing) go(step); else { token++; stopVoice(); sync(); }
    });
    view.querySelector('.prev').addEventListener('click', () => go(step - 1));
    view.querySelector('.next').addEventListener('click', () => go(step + 1));
    view.querySelector('[data-act=voice]').addEventListener('click', (e) => {
      voiceOn = !voiceOn;
      e.currentTarget.setAttribute('aria-pressed', voiceOn);
      if (!voiceOn) stopVoice();
      go(step);
    });
    view.querySelector('[data-act=translate]')?.addEventListener('click', (e) => {
      showEn = !showEn;
      e.currentTarget.setAttribute('aria-pressed', showEn);
      sync();
    });
    view.querySelector('[data-act=like]').addEventListener('click', async (e) => {
      const b = e.currentTarget;
      const on = !b.classList.contains('on');
      b.classList.toggle('on', on);
      try { await likeOnServer(d.id, on); } catch { /* offline: kept on the device */ }
    });
    view.querySelector('[data-act=report]')?.addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try { if (ITEM_ID.test(d.id)) await reportItem(d.id); } catch { /* ignore */ }
      b.textContent = t('story.reported');
    });
    view.querySelector('[data-act=block]')?.addEventListener('click', () => {
      if (!confirm(t('story.blockConfirm'))) return;
      blockCreator(d.creator);
      location.hash = '#/';
    });
    view.querySelector('[data-act=delete]')?.addEventListener('click', async (e) => {
      if (!confirm(t('drama.deleteConfirm'))) return;
      e.currentTarget.disabled = true;
      try { if (ITEM_ID.test(d.id)) await deleteItem(d.id); } catch (err) { ctx.showError(view.querySelector('.story-info'), err); return; }
      saveMine(loadMine().filter((s) => s.id !== d.id));
      forget(d.id);
      location.hash = '#/me';
    });
    const onKey = (e) => {
      if (e.key === 'ArrowRight') go(step + (lang.dir === 'rtl' ? -1 : 1));
      if (e.key === 'ArrowLeft') go(step + (lang.dir === 'rtl' ? 1 : -1));
      if (e.key === ' ' && e.target === document.body) { e.preventDefault(); playBtn.click(); }
    };
    document.addEventListener('keydown', onKey);
    onCleanup(() => document.removeEventListener('keydown', onKey));

    loadEpisode(ep);
  }
}

// A cast member's face: their AI portrait, or their initial in their colour.
function face(c, i, size) {
  return c.image
    ? `<img class="face" src="${esc(c.image)}" alt="" width="${size}" height="${size}" loading="lazy">`
    : `<span class="face initial" style="--c:${CAST_COLORS[i % 4]};inline-size:${size}px;block-size:${size}px">${esc((c.name || '?').slice(0, 1))}</span>`;
}
function castChip(c, i) {
  return `<span class="cast-chip" style="--c:${CAST_COLORS[i % 4]}">${face(c, i, 34)}<span><b>${esc(c.name)}</b>${c.role ? `<small>${esc(c.role)}</small>` : ''}</span></span>`;
}

// ---------- new drama ----------
export function newDramaView(view, ctx, params) {
  const ui = currentLanguage().code;
  view.innerHTML = `
    <section class="create">
      <h1>🎬 ${esc(t('drama.new'))}</h1>
      <p class="note">${esc(t('drama.newHint'))}</p>
      <form id="drama-form" class="panel">
        <label class="field">
          <span>${esc(t('drama.premise'))}</span>
          <textarea name="prompt" rows="3" required maxlength="400" placeholder="${esc(t('drama.placeholder'))}"></textarea>
        </label>
        <div class="idea-tools"><button type="button" class="chip" data-act="random">🎲 ${esc(t('create.random'))}</button><button type="button" class="chip" data-act="ideas">✨ ${esc(t('create.ideas'))}</button></div>
        <div class="ideas"></div>
        <label class="field">
          <span>${esc(t('create.storyLang'))}</span>
          <select name="lang">${LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === ui ? 'selected' : ''}>${esc(l.native)}</option>`).join('')}</select>
        </label>
        ${romanceFields()}
        <fieldset class="field">
          <legend>${esc(t('create.genre'))}</legend>
          <div class="chips">${DRAMA_GENRES.map((g, i) => `<label class="chip"><input type="radio" name="genre" value="${g}" ${i === 0 ? 'checked' : ''}><span>${esc(t(`genre.${g}`))}</span></label>`).join('')}</div>
        </fieldset>
        <fieldset class="field">
          <legend>${esc(t('create.style'))}</legend>
          <div class="chips">${STYLES.map((s) => `<label class="chip"><input type="radio" name="style" value="${s}" ${s === 'cinematic' ? 'checked' : ''}><span>${esc(t(`style.${s}`))}</span></label>`).join('')}</div>
        </fieldset>
        <label class="switch-row"><span><strong>${esc(t('create.public'))}</strong><small>${esc(t('create.publicHint'))}</small></span><input type="checkbox" name="public" checked></label>
        <div class="submit-bar">
          <button class="btn primary big block" type="submit" ${hasBackend() ? '' : 'disabled'}>🎬 ${esc(t('drama.create'))}</button>
        </div>
        ${hasBackend() ? '' : `<p class="note">${esc(t('drama.needsServer'))}</p>`}
      </form>
    </section>`;
  const form = view.querySelector('#drama-form');
  if (params.get('idea')) form.elements.prompt.value = params.get('idea');

  let ideaList = [];
  const ideasBox = form.querySelector('.ideas');
  async function loadIdeas() {
    ideasBox.innerHTML = `<span class="note">${esc(t('ads.loading'))}</span>`;
    try { ideaList = await promptIdeas(form.elements.lang.value, 'story', '', romanceValues(form)); } catch { ideaList = []; }
    if (!ideaList.length) ideaList = FALLBACK_DRAMA_IDEAS;
    ideasBox.innerHTML = ideaList.map((x, i) => `<button type="button" class="idea" data-idea="${i}">${esc(x)}</button>`).join('');
    ideasBox.querySelectorAll('[data-idea]').forEach((b) => b.addEventListener('click', () => { form.elements.prompt.value = ideaList[Number(b.dataset.idea)]; }));
  }
  form.querySelector('[data-act=ideas]').addEventListener('click', loadIdeas);
  form.querySelector('[data-act=random]').addEventListener('click', () => {
    const list = ideaList.length ? ideaList : FALLBACK_DRAMA_IDEAS;
    form.elements.prompt.value = list[Math.floor(Math.random() * list.length)];
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    const f = form.elements;
    const overlay = ctx.showGenerating(f.genre.value === 'romance' ? 'romance' : 'mystery', f['style'].value, [t('drama.casting'), t('drama.writing'), t('gen.painting'), t('gen.almost')]);
    try {
      const { drama, usage } = await api('/api/dramas', {
        method: 'POST',
        body: { prompt: f.prompt.value, lang: f.lang.value, genre: f.genre.value, style: f['style'].value, public: f.public.checked, ...romanceValues(form) },
      });
      updateUsage(usage);
      saveMine([withPreview(drama), ...loadMine()]);
      overlay.close();
      location.hash = `#/drama/${drama.id}`;
    } catch (err) {
      overlay.close();
      btn.disabled = false;
      ctx.showError(form, err);
    }
  });
}

const FALLBACK_DRAMA_IDEAS = [
  'A bodyguard falls for the heiress he was hired to spy on',
  'Twin sisters swap lives for one week, and one of them doesn\'t want to swap back',
  'A chef is framed for poisoning a food critic, and only her rival believes her',
  'A fake dating contract between two rival streamers',
  'The new teacher in a mountain village knows a secret about the missing mayor',
  'A runaway prince works in a night market, and the girl at the next stall knows who he is',
];
