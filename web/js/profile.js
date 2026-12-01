// Profiles: picture (uploaded or made by AI), bio, a link, and TikTok / Instagram / X handles.
// Your own profile is edited at #/profile/edit; anyone's public page is #/u/<username>.
import { t, formatNumber } from './i18n.js';
import { esc, STYLES } from './ui.js';
import { api, hasBackend, updateUsage } from './account.js';
import { currentUser } from './auth.js';
import { getPrefs, setPrefs } from './prefs.js';
import { remember } from './community.js';

const SOCIAL = {
  tiktok: { label: 'TikTok', url: (h) => `https://www.tiktok.com/@${h}`, icon: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.6 5.8A4.3 4.3 0 0 1 15.5 3h-3.1v12.4a2.6 2.6 0 1 1-2.6-2.6c.3 0 .5 0 .8.1V9.7a5.8 5.8 0 0 0-.8-.1 5.7 5.7 0 1 0 5.7 5.7V9a7.4 7.4 0 0 0 4.3 1.4V7.3a4.3 4.3 0 0 1-3.2-1.5z"/></svg>' },
  instagram: { label: 'Instagram', url: (h) => `https://www.instagram.com/${h}`, icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>' },
  x: { label: 'X', url: (h) => `https://x.com/${h}`, icon: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.8 3h3.1l-6.8 7.7L22 21h-6.2l-4.9-6.4L5.3 21H2.2l7.2-8.3L2 3h6.4l4.4 5.8zm-1.1 16.2h1.7L7.4 4.7H5.6z"/></svg>' },
};

// The signed-in person's profile as last saved (kept with their preferences on this device).
export function myProfile() {
  const p = getPrefs();
  return { username: p.username, name: p.name, bio: p.bio || '', link: p.link || '', socials: p.socials || {}, avatar: p.avatar || null };
}

export function avatarHTML(user, size = 88) {
  const letter = esc(((user.name || user.username || '?').trim()[0] || '?').toUpperCase());
  return user.avatar
    ? `<img class="avatar-img" src="${esc(user.avatar)}" alt="" width="${size}" height="${size}" style="inline-size:${size}px;block-size:${size}px">`
    : `<span class="avatar-img initial" style="inline-size:${size}px;block-size:${size}px;font-size:${Math.round(size * 0.42)}px">${letter}</span>`;
}

const linkLabel = (url) => { try { const u = new URL(url); return (u.hostname.replace(/^www\./, '') + u.pathname).replace(/\/$/, ''); } catch { return url; } };

// Name, @username, bio, link and social icons.
export function profileHeader(user, { actions = '' } = {}) {
  const socials = Object.entries(user.socials || {}).filter(([k, h]) => SOCIAL[k] && h);
  return `<header class="profile-head">
    ${avatarHTML(user, 92)}
    <div class="profile-id">
      <h1>${esc(user.name || `@${user.username}`)}</h1>
      ${user.name ? `<p class="handle">@${esc(user.username)}</p>` : ''}
      ${user.bio ? `<p class="bio">${esc(user.bio)}</p>` : ''}
      ${user.link || socials.length ? `<div class="links">
        ${user.link ? `<a class="bio-link" href="${esc(user.link)}" target="_blank" rel="noopener nofollow ugc">🔗 ${esc(linkLabel(user.link))}</a>` : ''}
        ${socials.map(([k, h]) => `<a class="social" href="${esc(SOCIAL[k].url(h))}" target="_blank" rel="noopener nofollow ugc" aria-label="${esc(`${SOCIAL[k].label}: @${h}`)}" title="@${esc(h)}">${SOCIAL[k].icon}</a>`).join('')}
      </div>` : ''}
      ${actions ? `<div class="actions">${actions}</div>` : ''}
    </div>
  </header>`;
}

// ---------- edit your profile ----------
export function editProfileView(view, ctx) {
  if (!currentUser()) { location.hash = '#/signup'; return; }
  const me = myProfile();
  view.innerHTML = `
    <section class="create profile-edit">
      <h1>${esc(t('profile.edit'))}</h1>
      <div class="panel avatar-panel">
        <div class="avatar-now">${avatarHTML(me, 112)}</div>
        <div class="avatar-actions">
          <label class="btn"><input type="file" accept="image/*" data-act="upload" hidden>📷 ${esc(t('profile.upload'))}</label>
          <button type="button" class="btn" data-act="ai-open">✨ ${esc(t('profile.makeAi'))}</button>
        </div>
        <form class="ai-avatar" hidden>
          <label class="field"><span>${esc(t('profile.aiDescribe'))}</span><textarea name="describe" rows="2" maxlength="300" placeholder="${esc(t('profile.aiPlaceholder'))}"></textarea></label>
          <div class="chips">${STYLES.map((s) => `<label class="chip"><input type="radio" name="style" value="${s}" ${s === 'anime' ? 'checked' : ''}><span>${esc(t(`style.${s}`))}</span></label>`).join('')}</div>
          <button class="btn primary" type="submit">✨ ${esc(t('profile.makeAiGo'))}</button>
        </form>
        <p class="note avatar-status" aria-live="polite"></p>
      </div>
      <form id="profile-form" class="panel">
        <label class="field"><span>${esc(t('profile.name'))}</span><input name="name" maxlength="60" value="${esc(me.name)}" autocomplete="name"></label>
        <label class="field"><span>${esc(t('profile.bio'))}</span><textarea name="bio" rows="3" maxlength="160" placeholder="${esc(t('profile.bioHint'))}">${esc(me.bio)}</textarea><small class="hint"><span data-count>${me.bio.length}</span>/160</small></label>
        <label class="field"><span>${esc(t('profile.link'))}</span><input name="link" inputmode="url" maxlength="200" placeholder="yourwebsite.com" value="${esc(me.link)}"></label>
        <fieldset class="field socials-edit">
          <legend>${esc(t('profile.socials'))}</legend>
          ${Object.entries(SOCIAL).map(([k, s]) => `<label class="social-row"><span class="social">${s.icon}</span><span class="at">@</span><input name="${k}" maxlength="40" placeholder="${esc(s.label)}" value="${esc(me.socials[k] || '')}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>`).join('')}
        </fieldset>
        <div class="actions">
          <button class="btn primary" type="submit">${esc(t('profile.save'))}</button>
          <a class="btn" href="#/u/${esc(me.username)}">${esc(t('profile.viewPublic'))}</a>
        </div>
      </form>
    </section>`;

  const status = view.querySelector('.avatar-status');
  const showAvatar = (url) => { setPrefs({ avatar: url }); view.querySelector('.avatar-now').innerHTML = avatarHTML({ ...me, avatar: url }, 112); };

  view.querySelector('[data-act=upload]').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    status.textContent = t('profile.uploading');
    try {
      const image = await squareJpeg(file, 512);
      const { profile } = await api('/api/profile/avatar', { method: 'POST', body: { image } });
      showAvatar(profile.avatar);
      status.textContent = t('profile.pictureSaved');
    } catch (err) {
      console.warn('avatar upload failed', err);
      status.textContent = err.code === 'too_big' ? t('profile.tooBig') : t('error.failed');
    }
  });
  const aiForm = view.querySelector('.ai-avatar');
  view.querySelector('[data-act=ai-open]').addEventListener('click', () => { aiForm.hidden = !aiForm.hidden; if (!aiForm.hidden) aiForm.elements.describe.focus(); });
  aiForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = aiForm.querySelector('button');
    btn.disabled = true;
    status.textContent = t('profile.making');
    try {
      const { profile, usage } = await api('/api/profile/avatar', { method: 'POST', body: { describe: aiForm.elements.describe.value, style: aiForm.elements['style'].value } });
      updateUsage(usage);
      showAvatar(profile.avatar);
      status.textContent = t('profile.pictureSaved');
      aiForm.hidden = true;
    } catch (err) {
      status.textContent = err.code === 'daily_limit' ? t('error.limit') : t('error.busy');
    }
    btn.disabled = false;
  });

  const form = view.querySelector('#profile-form');
  form.elements.bio.addEventListener('input', (e) => { form.querySelector('[data-count]').textContent = e.target.value.length; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = form.elements;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    form.querySelector('.alert')?.remove();
    try {
      const { profile } = await api('/api/profile', {
        method: 'POST',
        body: { name: f.name.value, bio: f.bio.value, link: f.link.value, socials: { tiktok: f.tiktok.value, instagram: f.instagram.value, x: f.x.value } },
      });
      setPrefs({ name: profile.name, bio: profile.bio, link: profile.link, socials: profile.socials });
      location.hash = '#/me';
    } catch (err) {
      btn.disabled = false;
      form.insertAdjacentHTML('beforeend', `<p class="alert" role="alert">${esc(err.code === 'bad_link' ? t('profile.badLink') : t('error.failed'))}</p>`);
    }
  });
}

// Crop to a centred square and shrink, so uploads are small and fast.
async function squareJpeg(file, size) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.86);
}

// ---------- someone's public page ----------
export function publicProfileView(view, ctx, username) {
  if (!hasBackend()) { location.hash = '#/'; return; }
  view.innerHTML = `<p class="empty">${esc(t('ads.loading'))}</p>`;
  api(`/api/users/${encodeURIComponent(username)}`).then(({ user, items, likes }) => {
    if (!location.hash.startsWith(`#/u/${username}`)) return;
    items.forEach(remember);
    view.innerHTML = `
      <section class="me public-profile">
        ${profileHeader(user, { actions: user.me ? `<a class="btn" href="#/profile/edit">${esc(t('profile.edit'))}</a>` : '' })}
        <div class="stats">
          <div><strong>${formatNumber(items.length)}</strong><span>${esc(t('me.stories'))}</span></div>
          <div><strong>${formatNumber(likes)}</strong><span>${esc(t('profile.likes'))}</span></div>
        </div>
        ${items.length ? `<div class="grid">${items.map(ctx.cardHTML).join('')}</div>` : `<p class="empty">${esc(t('profile.nothingYet'))}</p>`}
      </section>`;
    ctx.wireCards(view);
  }).catch(() => {
    view.innerHTML = `<p class="empty">${esc(t('profile.notFound'))}</p><p class="empty"><a class="btn" href="#/">${esc(t('nav.discover'))}</a></p>`;
  });
}
