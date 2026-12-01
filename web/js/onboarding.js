// First run: welcome → sign up / log in (or continue as a guest) → confirm email → survey.
import { t, LANGUAGES, currentLanguage, setLanguage } from './i18n.js';
import { esc } from './ui.js';
import { api, installId, hasBackend } from './account.js';
import {
  authConfigured, socialProviders, signUpWithEmail, signInWithEmail, signInWithProvider, resendVerification,
  refreshUser, resetPassword, needsVerification, authErrorKey, currentUser,
} from './auth.js';
import { getPrefs, setPrefs, setOnboarded, saveProfile, loadProfile, SURVEY_CATEGORIES, ROMANCE_TYPES, isAdultYear } from './prefs.js';
import { loadMine } from './ui.js';
import { myCharacters } from './characters.js';

const PROVIDER_LABEL = { google: 'Google', apple: 'Apple', microsoft: 'Microsoft' };
const PROVIDER_ICON = {
  google: 'G',
  apple: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.6-1.9-1.5-.2-3 .9-3.7.9-.8 0-2-.9-3.2-.9-1.7 0-3.2 1-4 2.4-1.7 3-.4 7.4 1.2 9.8.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.1-.8 1.5 0 1.9.8 3.2.8 1.3 0 2.2-1.2 3-2.4.9-1.4 1.3-2.7 1.3-2.8 0 0-2.4-.9-2.4-3.8zM14 5.4c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1 .1 2.1-.6 2.8-1.4z"/></svg>',
  microsoft: '⊞',
};

function shell(view, inner) {
  view.innerHTML = `<section class="onboard"><div class="onboard-card">
    <div class="onboard-brand"><span class="logo" aria-hidden="true">✦</span><strong>Storyverse</strong></div>
    ${inner}
  </div></section>`;
}

function langPicker() {
  return `<label class="onboard-lang"><span aria-hidden="true">🌐</span>
    <select data-act="uilang" aria-label="${esc(t('lang.label'))}">${LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === currentLanguage().code ? 'selected' : ''}>${esc(l.native)}</option>`).join('')}</select></label>`;
}
function wireLangPicker(view, rerender) {
  view.querySelector('[data-act=uilang]')?.addEventListener('change', async (e) => { await setLanguage(e.target.value); rerender(); });
}

function showMsg(box, key, ok = false) {
  let el = box.querySelector('.form-msg');
  if (!el) { el = document.createElement('p'); el.className = 'form-msg'; el.setAttribute('role', 'alert'); box.append(el); }
  el.className = `form-msg ${ok ? 'ok' : 'alert'}`;
  el.textContent = t(key);
}

// After any successful sign-in: bring the guest's stuff along, load the account's preferences,
// then continue to email confirmation or the survey.
async function afterSignIn() {
  if (hasBackend()) {
    try {
      await api('/api/account/claim', { method: 'POST', body: { installId: installId(), stories: loadMine().filter((s) => /^[sd]-/.test(s.id || '')).map((s) => s.id), characters: myCharacters().filter((c) => c.id?.startsWith('c-')).map((c) => c.id) } });
    } catch (err) { console.warn('claim failed', err); }
    try { await loadProfile(); } catch (err) { console.warn('profile not loaded', err); }
  }
  if (needsVerification()) location.hash = '#/verify';
  else if (getPrefs().categories.length && getPrefs().username) { setOnboarded(true); location.hash = '#/'; }
  else location.hash = '#/survey';
}

// ---------- welcome ----------
export function welcomeView(view) {
  const render = () => {
    const social = socialProviders();
    shell(view, `
      ${langPicker()}
      <h1>${esc(t('auth.welcomeTitle'))}</h1>
      <p class="lead">${esc(t('auth.welcomeText'))}</p>
      <div class="auth-buttons">
        ${social.map((p) => `<button class="btn social ${p}" data-provider="${p}"><span class="pico">${PROVIDER_ICON[p]}</span>${esc(t('auth.continueWith', { provider: PROVIDER_LABEL[p] }))}</button>`).join('')}
        ${authConfigured() ? `<a class="btn primary big block" href="#/signup">${esc(t('auth.signUpEmail'))}</a>
        <a class="btn block" href="#/login">${esc(t('auth.logIn'))}</a>` : ''}
        <button class="link-btn" data-act="guest">${esc(t('auth.guest'))}</button>
      </div>
      ${authConfigured() ? '' : `<p class="note">${esc(t('auth.notConfigured'))}</p>`}
      <p class="fine"><a href="terms.html">${esc(t('auth.terms'))}</a> <a href="privacy.html">${esc(t('auth.privacy'))}</a></p>`);
    wireLangPicker(view, render);
    view.querySelectorAll('[data-provider]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try { await signInWithProvider(b.dataset.provider); await afterSignIn(); } catch (err) { showMsg(view.querySelector('.auth-buttons'), authErrorKey(err)); }
      b.disabled = false;
    }));
    view.querySelector('[data-act=guest]').addEventListener('click', () => { location.hash = '#/survey'; });
  };
  render();
}

// ---------- sign up ----------
export function signupView(view) {
  shell(view, `
    <h1>${esc(t('auth.createAccount'))}</h1>
    <form class="auth-form" novalidate>
      <label class="field"><span>${esc(t('auth.name'))} <small>${esc(t('auth.optional'))}</small></span><input name="name" autocomplete="name" maxlength="60"></label>
      <label class="field"><span>${esc(t('auth.username'))}</span><input name="username" autocomplete="username" maxlength="24" required pattern="[a-zA-Z0-9_.]{3,24}"><small class="hint" data-hint="username">${esc(t('auth.usernameHint'))}</small></label>
      <label class="field"><span>${esc(t('auth.email'))}</span><input name="email" type="email" autocomplete="email" required></label>
      <label class="field"><span>${esc(t('auth.password'))}</span><input name="password" type="password" autocomplete="new-password" minlength="8" required><small class="hint">${esc(t('auth.passwordHint'))}</small></label>
      <button class="btn primary big block" type="submit">${esc(t('auth.createAccount'))}</button>
    </form>
    <p class="switch">${esc(t('auth.haveAccount'))} <a href="#/login">${esc(t('auth.logIn'))}</a></p>
    <a class="link-btn" href="#/welcome">‹ ${esc(t('auth.back'))}</a>`);
  const form = view.querySelector('form');
  const f = form.elements;
  const hint = form.querySelector('[data-hint=username]');
  let timer;
  f.username.addEventListener('input', () => {
    clearTimeout(timer);
    const name = f.username.value.trim().toLowerCase();
    if (!/^[a-z0-9_.]{3,24}$/.test(name)) { hint.textContent = t('auth.usernameHint'); hint.className = 'hint'; return; }
    timer = setTimeout(async () => {
      if (!hasBackend()) return;
      try {
        const { available } = await api(`/api/username/${encodeURIComponent(name)}`);
        hint.textContent = t(available ? 'auth.usernameFree' : 'auth.usernameTaken');
        hint.className = `hint ${available ? 'good' : 'bad'}`;
      } catch { /* checked again on save */ }
    }, 400);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = f.username.value.trim().toLowerCase();
    if (!/^[a-z0-9_.]{3,24}$/.test(username)) { showMsg(form, 'auth.usernameHint'); f.username.focus(); return; }
    if (!/^\S+@\S+\.\S+$/.test(f.email.value.trim())) { showMsg(form, 'auth.err.invalidEmail'); f.email.focus(); return; }
    if (f.password.value.length < 8) { showMsg(form, 'auth.err.weakPassword'); f.password.focus(); return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      setPrefs({ name: f.name.value.trim(), username });
      await signUpWithEmail(f.email.value.trim(), f.password.value, f.name.value.trim());
      await afterSignIn();
    } catch (err) {
      showMsg(form, authErrorKey(err));
      btn.disabled = false;
    }
  });
}

// ---------- log in ----------
export function loginView(view) {
  const social = socialProviders();
  shell(view, `
    <h1>${esc(t('auth.logIn'))}</h1>
    ${social.length ? `<div class="auth-buttons">${social.map((p) => `<button class="btn social ${p}" data-provider="${p}"><span class="pico">${PROVIDER_ICON[p]}</span>${esc(t('auth.continueWith', { provider: PROVIDER_LABEL[p] }))}</button>`).join('')}</div><p class="or"><span>${esc(t('auth.or'))}</span></p>` : ''}
    <form class="auth-form" novalidate>
      <label class="field"><span>${esc(t('auth.email'))}</span><input name="email" type="email" autocomplete="email" required></label>
      <label class="field"><span>${esc(t('auth.password'))}</span><input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn primary big block" type="submit">${esc(t('auth.logIn'))}</button>
      <button class="link-btn" type="button" data-act="forgot">${esc(t('auth.forgot'))}</button>
    </form>
    <p class="switch">${esc(t('auth.noAccount'))} <a href="#/signup">${esc(t('auth.createAccount'))}</a></p>
    <a class="link-btn" href="#/welcome">‹ ${esc(t('auth.back'))}</a>`);
  const form = view.querySelector('form');
  view.querySelectorAll('[data-provider]').forEach((b) => b.addEventListener('click', async () => {
    try { await signInWithProvider(b.dataset.provider); await afterSignIn(); } catch (err) { showMsg(form, authErrorKey(err)); }
  }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try { await signInWithEmail(form.elements.email.value.trim(), form.elements.password.value); await afterSignIn(); } catch (err) { showMsg(form, authErrorKey(err)); btn.disabled = false; }
  });
  form.querySelector('[data-act=forgot]').addEventListener('click', async () => {
    const email = form.elements.email.value.trim();
    if (!email) { form.elements.email.focus(); showMsg(form, 'auth.enterEmailFirst'); return; }
    try { await resetPassword(email); showMsg(form, 'auth.resetSent', true); } catch (err) { showMsg(form, authErrorKey(err)); }
  });
}

// ---------- confirm email ----------
export function verifyView(view) {
  const email = currentUser()?.email || '';
  shell(view, `
    <h1>${esc(t('auth.verifyTitle'))}</h1>
    <p class="lead">${esc(t('auth.verifyText', { email }))}</p>
    <div class="auth-buttons">
      <button class="btn primary big block" data-act="done">${esc(t('auth.verifiedButton'))}</button>
      <button class="btn block" data-act="resend">${esc(t('auth.resend'))}</button>
    </div>`);
  const box = view.querySelector('.auth-buttons');
  view.querySelector('[data-act=done]').addEventListener('click', async () => {
    try { await refreshUser(); } catch { /* offline */ }
    if (needsVerification()) showMsg(box, 'auth.notVerifiedYet');
    else await afterSignIn();
  });
  view.querySelector('[data-act=resend]').addEventListener('click', async () => {
    try { await resendVerification(); showMsg(box, 'auth.resent', true); } catch (err) { showMsg(box, authErrorKey(err)); }
  });
}

// ---------- survey ----------
export function surveyView(view, { onDone } = {}) {
  const p = getPrefs();
  const state = {
    step: 0,
    categories: [...p.categories],
    main: p.languages.main || currentLanguage().code,
    extra: new Set(p.languages.extra),
    romance: p.romance || 'any',
    genders: new Set(p.genders),
    birthYear: p.birthYear || '',
    spicy: !!p.spicy,
  };
  const signedIn = !!currentUser();
  const steps = ['categories', 'languages', 'romance', 'age'];

  function render() {
    const name = steps[state.step];
    let body = '';
    if (name === 'categories') {
      body = `<h1>${esc(t('survey.categoriesTitle'))}</h1><p class="lead">${esc(t('survey.categoriesText'))}</p>
        <div class="pick-grid">${SURVEY_CATEGORIES.map((c) => {
          const i = state.categories.indexOf(c);
          return `<button class="pick ${i >= 0 ? 'on' : ''}" data-cat="${c}">${i >= 0 ? `<span class="pick-n">${i + 1}</span>` : ''}${esc(t(`cat.${c}`))}</button>`;
        }).join('')}</div>
        <p class="note">${esc(t('survey.picked', { n: state.categories.length }))}</p>`;
    } else if (name === 'languages') {
      body = `<h1>${esc(t('survey.languagesTitle'))}</h1><p class="lead">${esc(t('survey.languagesText'))}</p>
        <label class="field"><span>${esc(t('survey.mainLanguage'))}</span><select data-act="main">${LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === state.main ? 'selected' : ''}>${esc(l.native)}</option>`).join('')}</select></label>
        <p class="field-label">${esc(t('survey.extraLanguages'))}</p>
        <div class="chips">${LANGUAGES.filter((l) => l.code !== state.main).map((l) => `<button class="chip ${state.extra.has(l.code) ? 'on' : ''}" data-extra="${l.code}">${esc(l.native)}</button>`).join('')}</div>
        <p class="note">${esc(state.extra.size ? t('survey.languagesSome') : t('survey.languagesOnly', { lang: LANGUAGES.find((l) => l.code === state.main)?.native || '' }))}</p>`;
    } else if (name === 'romance') {
      body = `<h1>${esc(t('survey.romanceTitle'))}</h1><p class="lead">${esc(t('survey.romanceText'))}</p>
        <div class="pick-list">${ROMANCE_TYPES.map((r) => `<button class="pick ${state.romance === r ? 'on' : ''}" data-romance="${r}">${esc(t(`romance.${r}`))}</button>`).join('')}</div>
        <p class="field-label">${esc(t('survey.gendersTitle'))}</p>
        <div class="chips">${['female', 'male', 'nonbinary'].map((g) => `<button class="chip ${state.genders.has(g) ? 'on' : ''}" data-gender="${g}">${esc(t(`gender.${g}`))}</button>`).join('')}</div>`;
    } else {
      const adult = isAdultYear(Number(state.birthYear));
      body = `<h1>${esc(t('survey.ageTitle'))}</h1><p class="lead">${esc(t('survey.ageText'))}</p>
        <label class="field"><span>${esc(t('survey.birthYear'))}</span><input data-act="year" inputmode="numeric" maxlength="4" placeholder="1998" value="${esc(state.birthYear)}"></label>
        <div class="spicy-box ${adult && signedIn ? '' : 'off'}">
          <label class="switch-row"><span><strong>🌶 ${esc(t('spicy.title'))}</strong><small>${esc(t('spicy.desc'))}</small></span>
            <input type="checkbox" data-act="spicy" ${state.spicy && adult && signedIn ? 'checked' : ''} ${adult && signedIn ? '' : 'disabled'}></label>
          ${!signedIn ? `<p class="note">${esc(t('spicy.needsAccount'))}</p>` : !adult && state.birthYear ? `<p class="note">${esc(t('spicy.adultsOnly'))}</p>` : ''}
        </div>`;
    }
    shell(view, `
      <div class="steps">${steps.map((_, i) => `<span class="${i <= state.step ? 'on' : ''}"></span>`).join('')}</div>
      ${body}
      <div class="survey-nav">
        ${state.step ? `<button class="btn" data-act="back">‹ ${esc(t('auth.back'))}</button>` : '<span></span>'}
        <button class="btn primary" data-act="next">${esc(state.step === steps.length - 1 ? t('survey.finish') : t('survey.next'))}</button>
      </div>`);
    wire(name);
  }

  function wire(name) {
    view.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
      const c = b.dataset.cat;
      const i = state.categories.indexOf(c);
      if (i >= 0) state.categories.splice(i, 1);
      else if (state.categories.length < 5) state.categories.push(c);
      render();
    }));
    view.querySelector('[data-act=main]')?.addEventListener('change', (e) => { state.main = e.target.value; state.extra.delete(state.main); render(); });
    view.querySelectorAll('[data-extra]').forEach((b) => b.addEventListener('click', () => {
      const l = b.dataset.extra;
      if (state.extra.has(l)) state.extra.delete(l); else state.extra.add(l);
      render();
    }));
    view.querySelectorAll('[data-romance]').forEach((b) => b.addEventListener('click', () => { state.romance = b.dataset.romance; render(); }));
    view.querySelectorAll('[data-gender]').forEach((b) => b.addEventListener('click', () => {
      const g = b.dataset.gender;
      if (state.genders.has(g)) state.genders.delete(g); else state.genders.add(g);
      render();
    }));
    view.querySelector('[data-act=year]')?.addEventListener('input', (e) => {
      const before = isAdultYear(Number(state.birthYear));
      state.birthYear = e.target.value.replace(/\D/g, '').slice(0, 4);
      if (state.birthYear.length === 4 && before !== isAdultYear(Number(state.birthYear))) { render(); view.querySelector('[data-act=year]')?.focus(); }
    });
    view.querySelector('[data-act=spicy]')?.addEventListener('change', (e) => { state.spicy = e.target.checked; });
    view.querySelector('[data-act=back]')?.addEventListener('click', () => { state.step--; render(); });
    view.querySelector('[data-act=next]').addEventListener('click', async () => {
      if (name === 'categories' && state.categories.length < 1) { showMsg(view.querySelector('.onboard-card'), 'survey.pickOne'); return; }
      if (name === 'age' && state.birthYear && !/^(19|20)\d\d$/.test(state.birthYear)) { showMsg(view.querySelector('.onboard-card'), 'survey.badYear'); return; }
      if (state.step < steps.length - 1) { state.step++; render(); return; }
      await finish();
    });
  }

  async function finish() {
    const year = state.birthYear ? Number(state.birthYear) : null;
    setPrefs({
      categories: state.categories, languages: { main: state.main, extra: [...state.extra] }, romance: state.romance,
      genders: [...state.genders], birthYear: year, spicy: state.spicy && isAdultYear(year) && signedIn,
    });
    if (signedIn) {
      try { await saveProfile(); } catch (err) {
        if (err.code === 'username_taken' || err.code === 'bad_username') { location.hash = '#/username'; return; }
        console.warn('profile not saved', err);
      }
    }
    setOnboarded(true);
    if (state.main !== currentLanguage().code && !state.extra.has(currentLanguage().code)) await setLanguage(state.main);
    if (onDone) onDone(); else location.hash = '#/';
  }
  render();
}

// If the username from sign-up was taken (or signed in with Google etc.), pick one here.
export function usernameView(view) {
  shell(view, `
    <h1>${esc(t('auth.pickUsername'))}</h1>
    <form class="auth-form" novalidate>
      <label class="field"><span>${esc(t('auth.username'))}</span><input name="username" maxlength="24" value="${esc(getPrefs().username)}"><small class="hint">${esc(t('auth.usernameHint'))}</small></label>
      <button class="btn primary big block" type="submit">${esc(t('survey.finish'))}</button>
    </form>`);
  const form = view.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = form.elements.username.value.trim().toLowerCase();
    if (!/^[a-z0-9_.]{3,24}$/.test(username)) { showMsg(form, 'auth.usernameHint'); return; }
    setPrefs({ username });
    try { await saveProfile(); setOnboarded(true); location.hash = '#/'; } catch (err) { showMsg(form, err.code === 'username_taken' ? 'auth.usernameTaken' : 'error.failed'); }
  });
}
