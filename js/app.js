import { createApi } from './api.js';
import { detectLang, recipeLang, translateRecipe, LANG_NAMES } from './translate.js';
import { parseRecipeText, scaleLine, splitIngredient, mergeItems, findTimes, formatQty, shopRound, convertLine, convertTemps, hasImperial } from './parser.js';

// ---------------- Hilfsfunktionen ----------------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const lines = s => String(s || '').split('\n').map(l => l.trim()).filter(Boolean);
const isHeading = l => /:\s*$/.test(l) && l.length < 60;
const fmtMin = m => !m ? '' : m >= 60 ? `${Math.floor(m / 60)} Std.${m % 60 ? ' ' + (m % 60) + ' Min.' : ''}` : `${m} Min.`;
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

const state = {
  api: null,
  session: null,
  recipes: [],
  categories: [],
  filter: { q: '', cat: 'all' },
  imgCache: {},          // path -> url
  draft: null,           // Rezept im Bearbeiten-Formular
  sharePrefill: null,    // aus dem Teilen-Menü (Android)
  wakeLock: null,
  plan: [],
  logs: [],
  fridge: [],
  settings: loadSettings(),
  timers: [],
  cook: null,
};

function loadSettings() {
  try { return { metric: true, sort: 'new', trEmail: '', ...JSON.parse(localStorage.getItem('rezepte-settings')) }; }
  catch { return { metric: true, sort: 'new', trEmail: '' }; }
}
function saveSettings() { try { localStorage.setItem('rezepte-settings', JSON.stringify(state.settings)); } catch { /* egal */ } }
// Anzeige: englische Einheiten umrechnen (falls eingeschaltet)
const conv = l => state.settings.metric ? convertLine(l) : l;
const convT = t => state.settings.metric ? convertTemps(t) : t;

// Übersetzen mit Fortschrittsanzeige auf einem Knopf
async function translateInto(target, lang, btn, { quiet = false } = {}) {
  const label = btn?.textContent;
  try {
    const tr = await translateRecipe(target, lang, {
      email: state.settings.trEmail,
      onProgress: (d, t) => { if (btn) btn.textContent = `Wird übersetzt … ${Math.round(d / t * 100)} %`; },
    });
    const note = `(Automatisch übersetzt aus dem ${LANG_NAMES[lang]}en)`;
    Object.assign(target, tr);
    if (!String(target.description || '').includes('Automatisch übersetzt')) target.description = [target.description, note].filter(Boolean).join('\n\n');
    return true;
  } catch (e) {
    translateInto.lastError = errMsg(e);
    if (!quiet) toast(translateInto.lastError, 6000);
    return false;
  } finally { if (btn) btn.textContent = label; }
}

const APP_VERSION = 18;
// Teilen-Symbol im Stil des jeweiligen Systems (eigene Zeichnung)
function shareIcon() {
  return /Android/i.test(navigator.userAgent)
    ? `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="2.6"/><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="19" r="2.6"/><path d="M8.3 10.8l7.4-4.3M8.3 13.2l7.4 4.3"/></svg>`
    : `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 6.8L12 3l4 3.8"/><path d="M8.5 10H6.5a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 17.5 10h-2"/></svg>`;
}

const bar = $('#bar');
const view = $('#view');

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

function errMsg(e) {
  const m = e?.message || String(e);
  if (/Invalid login credentials/i.test(m)) return 'E-Mail oder Passwort falsch.';
  if (/Email not confirmed/i.test(m)) return 'Bitte zuerst die Bestätigungs-Mail öffnen.';
  if (/Signups not allowed/i.test(m)) return 'Neue Konten sind deaktiviert.';
  if (/duplicate key|unique/i.test(m)) return 'Diesen Namen gibt es schon.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Keine Internetverbindung.';
  return m;
}

function setBar({ back, title, actions = '' }) {
  bar.innerHTML = `
    ${back ? `<button class="icon-btn" data-back aria-label="Zurück">‹</button>` : '<span class="bar-spacer"></span>'}
    <h1 class="bar-title">${esc(title)}</h1>
    <div class="bar-actions">${actions || '<span class="bar-spacer"></span>'}</div>`;
  const b = $('[data-back]', bar);
  if (b) b.onclick = () => go(back, true);
}

function go(hash, replace = false) {
  if (replace) { history.replaceState(null, '', hash); route(); }
  else location.hash = hash;
}

// ---------------- Daten ----------------
function saveCache() {
  try { localStorage.setItem('rezepte-cache', JSON.stringify({ recipes: state.recipes, categories: state.categories, plan: state.plan, logs: state.logs })); } catch { /* egal */ }
}
function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem('rezepte-cache'));
    if (c) { state.recipes = c.recipes || []; state.categories = c.categories || []; state.plan = c.plan || []; state.logs = c.logs || []; }
  } catch { /* egal */ }
}

async function refresh(silent = true) {
  try {
    const d = await state.api.loadAll();
    state.recipes = d.recipes;
    state.categories = d.categories;
    state.plan = d.plan || [];
    state.logs = d.logs || [];
    saveCache();
    // Formulare beim Aktualisieren nicht zurücksetzen
    if (!/^#\/(edit|new|import|cook)/.test(location.hash)) route();
  } catch (e) {
    if (!silent) toast(errMsg(e));
  }
}

async function hydrateImages(root = view) {
  const els = $$('[data-img]', root).filter(el => el.dataset.img);
  const missing = [...new Set(els.map(el => el.dataset.img).filter(p => !state.imgCache[p]))];
  if (missing.length) {
    try { Object.assign(state.imgCache, await state.api.imageUrls(missing)); } catch { /* offline */ }
  }
  for (const el of els) {
    const url = state.imgCache[el.dataset.img];
    if (url) { el.style.backgroundImage = `url("${url}")`; el.classList.add('has-img'); }
  }
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Bild konnte nicht gelesen werden.'));
    img.src = typeof src === 'string' ? src : URL.createObjectURL(src);
  });
}

async function compressImage(src, max = 1600, quality = 0.82) {
  const img = await loadImage(src);
  const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  return new Promise(r => c.toBlob(r, 'image/jpeg', quality));
}

const catName = id => state.categories.find(c => c.id === id)?.name;

// ---------------- Router ----------------
function route() {
  if (!state.session) return renderLogin();
  const [, page, id] = (location.hash || '#/').split('/');
  if (page !== 'cook') { releaseWakeLock(); state.cook = null; stopSpeaking(); }
  if (page !== 'new' && page !== 'edit') state.draft = null;
  $('#sheet').classList.remove('show');
  // Import-Foto nur innerhalb desselben Imports behalten (nicht in andere Ansichten mitnehmen)
  const importKey = page === 'import' ? (id || 'link') : null;
  if (page !== 'new' && importKey !== state.importMode) state.importPhoto = null;
  if (page !== 'new') state.importMode = importKey;
  const tab = { '': 'list', plan: 'plan', more: 'more' }[page ?? ''];
  document.body.classList.toggle('with-tabs', !!tab);
  document.body.classList.toggle('cooking', page === 'cook');
  $$('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  switch (page) {
    case 'plan': return renderPlan(id);
    case 'cook': return renderCook(id);
    case 'fridge': return renderFridge();
    case 'r': return renderDetail(id);
    case 'edit': return renderEdit(id);
    case 'new': return renderEdit(null);
    case 'import': return renderImport(id);
    case 'categories': return renderCategories();
    case 'more': return renderMore();
    default: return renderList();
  }
}

// ---------------- Login ----------------
function renderLogin() {
  document.body.classList.remove('with-tabs');
  setBar({ title: 'Unsere Rezepte' });
  view.innerHTML = `
    <form class="card-form login" id="login">
      <div class="login-logo">🍲</div>
      <p class="muted">Melde dich an, um eure gemeinsame Rezeptsammlung zu öffnen.</p>
      <label>E-Mail<input type="email" name="email" autocomplete="email" required></label>
      <label>Passwort<input type="password" name="password" autocomplete="current-password" minlength="6" required></label>
      <button class="btn primary" type="submit">Anmelden</button>
      <button class="btn link" type="button" id="signup">Neues Konto erstellen</button>
    </form>`;
  const f = $('#login');
  f.onsubmit = async e => {
    e.preventDefault();
    try { await state.api.signIn(f.email.value.trim(), f.password.value); }
    catch (err) { toast(errMsg(err)); }
  };
  $('#signup').onclick = async () => {
    if (!f.reportValidity()) return;
    try {
      const loggedIn = await state.api.signUp(f.email.value.trim(), f.password.value);
      if (!loggedIn) toast('Konto erstellt. Bitte die Bestätigungs-Mail öffnen und dann anmelden.', 6000);
    } catch (err) { toast(errMsg(err)); }
  };
}

// ---------------- Liste ----------------
function renderList() {
  setBar({ title: 'Unsere Rezepte', actions: `<button class="icon-btn" id="dice" aria-label="Zufallsvorschlag">🎲</button>` });
  const { q, cat } = state.filter;
  view.innerHTML = `
    ${state.api.demo ? `<div class="banner">Demo-Modus: Rezepte werden nur auf diesem Gerät gespeichert.</div>` : ''}
    <div class="search"><input type="search" id="q" placeholder="Suchen: Titel, Zutat, Tag…" value="${esc(q)}"></div>
    <div class="chips scroll" id="cats">
      <button class="chip ${cat === 'all' ? 'on' : ''}" data-cat="all">Alle</button>
      <button class="chip ${cat === 'fav' ? 'on' : ''}" data-cat="fav">★ Favoriten</button>
      ${state.categories.map(c => `<button class="chip ${cat === c.id ? 'on' : ''}" data-cat="${c.id}">${esc(c.name)}</button>`).join('')}
    </div>
    <div class="list-tools">
      <a class="chip" href="#/fridge">🥕 Was habe ich zuhause?</a>
      <select id="sort" aria-label="Sortieren">
        <option value="new">Neueste zuerst</option>
        <option value="az">A–Z</option>
        <option value="stale">Lange nicht gekocht</option>
        <option value="rating">Beste Bewertung</option>
      </select>
    </div>
    <div class="grid" id="grid"></div>
    <button class="fab" id="fab" aria-label="Rezept hinzufügen">+</button>`;
  $('#sort').value = state.settings.sort;
  $('#sort').onchange = e => { state.settings.sort = e.target.value; saveSettings(); renderGrid(); };
  $('#dice').onclick = openRandom;

  $('#q').oninput = e => { state.filter.q = e.target.value; renderGrid(); };
  $('#cats').onclick = e => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    state.filter.cat = b.dataset.cat;
    $$('.chip', $('#cats')).forEach(x => x.classList.toggle('on', x === b));
    renderGrid();
  };
  $('#fab').onclick = () => openSheet([
    ['🔗  Import Link', () => { state.importPhoto = null; state.sharePrefill = null; go('#/import'); }],
    ['📷  Import Foto', () => { state.importPhoto = null; go('#/import/foto'); }],
    ['✏️  Neu', () => { state.importPhoto = null; state.draft = null; go('#/new'); }],
  ]);
  renderGrid();
}

function filtered() {
  const q = state.filter.q.trim().toLowerCase();
  const cat = state.filter.cat;
  return state.recipes.filter(r => {
    if (cat === 'fav' && !r.favorite) return false;
    if (cat !== 'all' && cat !== 'fav' && !(r.category_ids || []).includes(cat)) return false;
    if (!q) return true;
    const hay = [r.title, r.ingredients, r.description, (r.tags || []).join(' '),
      ...(r.category_ids || []).map(catName)].join(' ').toLowerCase();
    return q.split(/\s+/).every(w => hay.includes(w));
  }).sort(sorter());
}

function sorter() {
  const st = id => statsOf(id);
  switch (state.settings.sort) {
    case 'az': return (a, b) => a.title.localeCompare(b.title, 'de');
    case 'stale': return (a, b) => (st(a.id).last || '0000').localeCompare(st(b.id).last || '0000');
    case 'rating': return (a, b) => (st(b.id).avg || 0) - (st(a.id).avg || 0);
    default: return () => 0;   // Reihenfolge aus der Datenbank (zuletzt geändert)
  }
}

function renderGrid() {
  const list = filtered();
  const grid = $('#grid');
  if (!state.recipes.length) {
    grid.innerHTML = `<div class="empty"><div class="big">📖</div><p>Noch keine Rezepte.<br>Tippe auf <b>+</b>, um das erste hinzuzufügen.</p></div>`;
    return;
  }
  if (!list.length) { grid.innerHTML = `<div class="empty"><p>Nichts gefunden.</p></div>`; return; }
  grid.innerHTML = list.map(r => `
    <a class="rcard" href="#/r/${r.id}">
      <div class="thumb" data-img="${esc(r.image_path || '')}"><span>${esc((r.title || '?').trim()[0] || '?')}</span>${r.favorite ? '<i class="fav">★</i>' : ''}${isNew(r) ? '<i class="new">Neu</i>' : ''}</div>
      <div class="rcard-body">
        <div class="rcard-title">${esc(r.title)}</div>
        <div class="rcard-meta">${(() => { const st = statsOf(r.id); return [fmtMin(r.total_minutes), r.servings ? r.servings + ' Port.' : '', st.avg ? '★ ' + st.avg.toFixed(1).replace('.', ',') : ''].filter(Boolean).join(' · '); })()}</div>
      </div>
    </a>`).join('');
  hydrateImages(grid);
}

// ---------------- Aktionsblatt ----------------
function openSheet(items) {
  const s = $('#sheet');
  s.innerHTML = `<div class="sheet-panel">${items.map((it, i) => `<button class="sheet-item" data-i="${i}">${esc(it[0])}</button>`).join('')}
    <button class="sheet-item cancel" data-i="x">Abbrechen</button></div>`;
  s.classList.add('show');
  s.onclick = e => {
    const b = e.target.closest('[data-i]');
    if (!b && e.target.closest('.sheet-panel')) return;
    s.classList.remove('show');
    if (b && b.dataset.i !== 'x') items[+b.dataset.i][1]();
  };
}

// ---------------- Detail ----------------
async function toggleWakeLock(btn) {
  try {
    if (state.wakeLock) { releaseWakeLock(); }
    else {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener?.('release', () => { state.wakeLock = null; btn?.classList.remove('on'); });
    }
    btn.classList.toggle('on', !!state.wakeLock);
  } catch { toast('Wird auf diesem Gerät nicht unterstützt.'); }
}
function releaseWakeLock() { try { state.wakeLock?.release(); } catch { /* egal */ } state.wakeLock = null; }

function renderDetail(id) {
  const r = state.recipes.find(x => x.id === id);
  if (!r) { setBar({ back: '#/', title: '' }); view.innerHTML = `<div class="empty"><p>Rezept nicht gefunden.</p></div>`; return; }

  const base = r.servings || 0;
  let current = base || 1;
  markSeen(r.id);
  const related = relatedOf(r);
  const stats = statsOf(r.id);
  const imperial = state.settings.metric && hasImperial(r.ingredients + '\n' + r.steps);
  let original = false;
  const cv = l => original ? l : conv(l);
  const cvT = t => original ? t : convT(t);
  const added = [r.added_by_name, r.created_at ? new Date(r.created_at).toLocaleDateString('de-CH', { day: 'numeric', month: 'short', year: 'numeric' }) : ''].filter(Boolean).join(' · ');

  setBar({
    back: '#/', title: '',
    actions: `<button class="icon-btn share-btn" id="share" aria-label="Teilen">${shareIcon()}</button>
              <button class="icon-btn ${r.favorite ? 'star-on' : ''}" id="fav" aria-label="Favorit">${r.favorite ? '★' : '☆'}</button>
              <button class="icon-btn" id="edit" aria-label="Bearbeiten">✎</button>`,
  });

  const src = safeUrl(r.source_url);
  view.innerHTML = `
    <article class="detail">
      ${r.image_path ? `<div class="hero" data-img="${esc(r.image_path)}"></div>` : ''}
      <h1 class="d-title">${esc(r.title)}</h1>
      <div class="chips">${(r.category_ids || []).map(catName).filter(Boolean).map(n => `<span class="chip static">${esc(n)}</span>`).join('')}</div>
      <div class="d-meta">
        ${r.total_minutes ? `<span>⏱ ${fmtMin(r.total_minutes)}</span>` : ''}
        ${src ? `<a href="${esc(src)}" target="_blank" rel="noopener">🔗 ${esc(host(src))}</a>` : ''}
        ${added ? `<span>👤 ${esc(added)}</span>` : ''}
        ${stats.count ? `<span>🍳 ${stats.count}× gekocht · zuletzt ${agoText(stats.last)}${stats.avg ? ` · ★ ${stats.avg.toFixed(1).replace('.', ',')}` : ''}</span>` : ''}
      </div>
      ${recipeLang(r) !== 'de' ? `<div class="conv-note">🌐 Rezept auf ${LANG_NAMES[recipeLang(r)]} · <button class="btn link small" id="trdetail">Auf Deutsch übersetzen</button></div>` : ''}
      ${imperial ? `<div class="conv-note">📏 Englische Einheiten umgerechnet · <button class="btn link small" id="orig">Original zeigen</button></div>` : ''}
      <div class="d-quick">
        ${r.steps ? `<button class="btn primary" id="cookbtn">👩‍🍳 Kochmodus</button>` : ''}
        <button class="btn" id="planbtn">📅 Planen</button>
      </div>
      ${r.description ? `<p class="d-desc">${esc(r.description).replace(/\n/g, '<br>')}</p>` : ''}

      ${r.ingredients ? `
      <section>
        <div class="sec-head">
          <h2>Zutaten</h2>
          <div class="stepper">
            <button id="minus" aria-label="weniger">−</button>
            <span id="serv"></span>
            <button id="plus" aria-label="mehr">+</button>
          </div>
        </div>
        <ul class="ings" id="ings"></ul>
        <button class="btn bring" id="bring">🛒 Zu Bring! hinzufügen</button>
      </section>` : ''}

      ${r.steps ? `
      <section>
        <h2>Zubereitung</h2>
        <ol class="steps" id="steps"></ol>
      </section>` : ''}

      ${related.length ? `
      <section>
        <h2>Passt dazu</h2>
        <div class="related">${related.map(o => `
          <a class="rel" href="#/r/${o.id}">
            <div class="rel-thumb" data-img="${esc(o.image_path || '')}"><span>${esc((o.title || '?')[0])}</span></div>
            <span>${esc(o.title)}</span>
          </a>`).join('')}</div>
      </section>` : ''}

      <section>
        <div class="sec-head">
          <h2>Kochtagebuch</h2>
          <button class="btn small primary" id="logbtn">✓ Gekocht</button>
        </div>
        <ul class="log" id="log"></ul>
      </section>

      ${(r.tags || []).length ? `<div class="tags">${r.tags.map(t => `<span>#${esc(t)}</span>`).join(' ')}</div>` : ''}

      <div class="d-actions">
        ${'wakeLock' in navigator ? `<button class="btn" id="wake">☀︎ Bildschirm anlassen</button>` : ''}
        <button class="btn danger" id="del">Löschen</button>
      </div>
    </article>`;

  const renderIngs = () => {
    const f = base ? current / base : current;
    $('#serv').textContent = base ? `${current} ${current === 1 ? 'Portion' : 'Portionen'}` : `×${String(current).replace('.', ',')}`;
    $('#ings').innerHTML = lines(r.ingredients).map(l => isHeading(l)
      ? `<li class="sub">${esc(l)}</li>`
      : `<li><label><input type="checkbox"><span>${esc(scaleLine(cv(l), f))}</span></label></li>`).join('');
  };
  const renderSteps = () => {
    const el = $('#steps'); if (!el) return;
    el.innerHTML = lines(r.steps).map(s => isHeading(s) ? `<li class="sub">${esc(s)}</li>` : `<li>${withTimers(cvT(s), r.title)}</li>`).join('');
    bindTimers(el);
  };
  renderSteps();
  const renderLog = () => {
    const ls = logsOf(r.id);
    $('#log').innerHTML = ls.map(l => `
      <li>
        <div class="log-head"><b>${fromIso(l.cooked_on).toLocaleDateString('de-CH', { day: 'numeric', month: 'short', year: 'numeric' })}</b>
          ${l.rating ? `<span class="stars">${stars(l.rating)}</span>` : ''}
          ${l.cooked_by_name ? `<span class="muted small">${esc(l.cooked_by_name)}</span>` : ''}
          <button class="pi-del" data-lid="${l.id}" aria-label="Eintrag löschen">×</button></div>
        ${l.note ? `<p>${esc(l.note)}</p>` : ''}
      </li>`).join('') || '<li class="muted small">Noch nie gekocht. Tippe nach dem Kochen auf «✓ Gekocht».</li>';
  };
  renderLog();
  $('#log').onclick = async e => {
    const b = e.target.closest('[data-lid]'); if (!b) return;
    if (!confirm('Eintrag aus dem Kochtagebuch löschen?')) return;
    try { await state.api.removeLog(b.dataset.lid); state.logs = state.logs.filter(l => l.id !== b.dataset.lid); saveCache(); renderDetail(id); }
    catch (err) { toast(errMsg(err)); }
  };
  $('#logbtn').onclick = () => openLogSheet(r, () => renderDetail(id));
  const trd = $('#trdetail');
  if (trd) trd.onclick = async () => {
    trd.disabled = true;
    const copy = { ...r };
    if (!(await translateInto(copy, recipeLang(r), trd))) { trd.disabled = false; return; }
    try {
      const saved = await state.api.saveRecipe({ ...copy, id: r.id, category_ids: r.category_ids, related_ids: r.related_ids || [] });
      state.recipes = state.recipes.map(x => x.id === r.id ? saved : x);
      saveCache(); toast('Übersetzt und gespeichert ✓'); renderDetail(id);
    } catch (e) { toast(errMsg(e)); trd.disabled = false; }
  };
  const ob = $('#orig');
  if (ob) ob.onclick = () => {
    original = !original;
    ob.textContent = original ? 'Umgerechnet zeigen' : 'Original zeigen';
    if (r.ingredients) renderIngs();
    renderSteps();
  };
  if (r.ingredients) {
    renderIngs();
    const step = base ? 1 : 0.5;
    $('#minus').onclick = () => { if (current - step >= step) { current -= step; renderIngs(); } };
    $('#plus').onclick = () => { current += step; renderIngs(); };
    $('#bring').onclick = () => openBring(recipeItems(r, base ? current / base : current).map(shopRound), r.title);
  }
  $('#share').onclick = () => openShare(r, base ? current / base : current, base ? current : null);

  $('#edit').onclick = () => go(`#/edit/${r.id}`);
  const cb = $('#cookbtn');
  if (cb) cb.onclick = () => { state.cook = { id: r.id, i: 0, factor: base ? current / base : current }; go(`#/cook/${r.id}`); };
  $('#planbtn').onclick = () => openPlanDay(r, base ? current : null);
  $('#fav').onclick = async () => {
    r.favorite = !r.favorite;
    renderDetail(id);
    try { await state.api.setFavorite(r.id, r.favorite); saveCache(); }
    catch (e) { r.favorite = !r.favorite; renderDetail(id); toast(errMsg(e)); }
  };
  $('#del').onclick = async () => {
    if (!confirm(`«${r.title}» wirklich löschen? Das kann nicht rückgängig gemacht werden.`)) return;
    try {
      await state.api.deleteRecipe(r);
      state.recipes = state.recipes.filter(x => x.id !== r.id);
      saveCache();
      toast('Rezept gelöscht.');
      go('#/', true);
    } catch (e) { toast(errMsg(e)); }
  };
  const w = $('#wake'); if (w) w.onclick = () => toggleWakeLock(w);
  hydrateImages();
}

// ---------------- Bring! ----------------
function recipeItems(r, factor) {
  return lines(r.ingredients).filter(l => !isHeading(l)).map(l => splitIngredient(scaleLine(conv(l), factor)));
}

function openBring(items, subtitle = '') {
  const s = $('#sheet');
  s.innerHTML = `
    <div class="sheet-panel bring-panel">
      <div class="bring-head">
        <b>Zu Bring! hinzufügen</b>
        <span class="muted small">${subtitle ? esc(subtitle) + ' · ' : ''}Abwählen, was ihr schon zuhause habt</span>
      </div>
      <ul class="bring-list">
        ${items.map((it, i) => `
          <li><label>
            <input type="checkbox" checked data-i="${i}">
            <span class="b-name">${esc(it.name)}</span>
            <span class="b-spec">${esc(it.spec)}</span>
          </label></li>`).join('')}
      </ul>
      <button class="btn primary" id="bring-go"></button>
      <button class="sheet-item cancel" id="bring-x">Abbrechen</button>
    </div>`;
  s.classList.add('show');

  const btn = $('#bring-go');
  const selected = () => $$('.bring-list input', s).filter(c => c.checked).map(c => items[+c.dataset.i]);
  const update = () => {
    const n = selected().length;
    btn.textContent = n ? `${n} ${n === 1 ? 'Artikel' : 'Artikel'} hinzufügen` : 'Nichts ausgewählt';
    btn.disabled = !n;
  };
  update();
  const close = () => s.classList.remove('show');
  s.onclick = e => { if (e.target === s) close(); };
  $('.bring-list', s).onchange = update;
  $('#bring-x').onclick = close;
  btn.onclick = async () => {
    const sel = selected();
    btn.disabled = true; btn.textContent = 'Wird übertragen…';
    try {
      const res = await state.api.addToBring(sel);
      close();
      toast(`${res.added} Artikel in «${res.list}» ✓`);
    } catch (e) {
      toast(errMsg(e), 6000);
      update();
    }
  };
}

// ---------------- Foto-Import (Texterkennung des Handys) ----------------
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/i.test(navigator.userAgent);

// ---------------- Rezeptbild aus dem Web ----------------
async function blobFromDataUrl(du) { return compressImage(du); }

function openWebImage(title, onImage) {
  const q = encodeURIComponent(`${(title || '').trim()} Rezept`.trim());
  const s = $('#sheet');
  s.innerHTML = `
    <div class="sheet-panel form-panel">
      <b>Bild aus dem Web</b>
      <a class="btn" id="wi-search" href="https://www.google.com/search?tbm=isch&q=${q}" target="_blank" rel="noopener">🔍 Im Browser nach Bildern suchen</a>
      <p class="muted small">Im Browser ein Bild gedrückt halten → <b>«Kopieren»</b> (Bild) oder <b>«Link kopieren»</b> bzw. «Bildadresse kopieren». Dann zurück in die App:</p>
      <button class="btn primary" id="wi-paste">📋 Kopiertes Bild einfügen</button>
      <div class="field">
        <span class="lbl">… oder Link zum Bild bzw. zur Webseite</span>
        <div class="inline-add">
          <input id="wi-url" type="url" inputmode="url" placeholder="https://…">
          <button class="btn small" id="wi-load">Laden</button>
        </div>
      </div>
      <p class="muted small">Bitte nur Bilder für euren privaten Gebrauch übernehmen.</p>
      <button class="sheet-item cancel" id="wi-x">Abbrechen</button>
    </div>`;
  s.classList.add('show');
  const close = () => s.classList.remove('show');
  s.onclick = e => { if (e.target === s) close(); };
  $('#wi-x').onclick = close;

  const fromUrl = async (url, btn) => {
    if (!/^https?:\/\//i.test(url || '')) return toast('Bitte einen gültigen Link (https://…) eingeben.');
    const label = btn.textContent; btn.disabled = true; btn.textContent = 'Lädt…';
    try { const du = await state.api.fetchImage(url); onImage(await blobFromDataUrl(du)); close(); }
    catch (e) { toast(errMsg(e), 6000); }
    finally { btn.disabled = false; btn.textContent = label; }
  };
  $('#wi-load').onclick = () => fromUrl($('#wi-url').value.trim(), $('#wi-load'));
  $('#wi-url').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#wi-load').click(); } };

  $('#wi-paste').onclick = async () => {
    const btn = $('#wi-paste');
    // 1) Bild direkt aus der Zwischenablage
    try {
      if (navigator.clipboard?.read) {
        for (const item of await navigator.clipboard.read()) {
          const type = item.types.find(t => t.startsWith('image/'));
          if (type) { onImage(await compressImage(await item.getType(type))); close(); return; }
          if (item.types.includes('text/plain')) {
            const t = (await (await item.getType('text/plain')).text()).trim();
            const url = (t.match(/https?:\/\/\S+/) || [])[0];
            if (url) return fromUrl(url, btn);
          }
        }
      }
    } catch { /* weiter mit Text */ }
    // 2) Link als Text
    try {
      const t = (await navigator.clipboard.readText()).trim();
      const url = (t.match(/https?:\/\/\S+/) || [])[0];
      if (url) return fromUrl(url, btn);
      toast('In der Zwischenablage ist kein Bild und kein Link.');
    } catch { toast('Zugriff auf die Zwischenablage nicht möglich – Link bitte unten eingeben.'); }
  };
}

// ---------------- Bearbeiten ----------------
function renderEdit(id) {
  const existing = id ? state.recipes.find(x => x.id === id) : null;
  if (id && !existing) return go('#/', true);

  // Entwurf: aus Import, aus bestehendem Rezept oder leer
  if (!state.draft || state.draft._for !== (id || 'new')) {
    state.draft = existing
      ? { ...structuredClone(existing), _for: id }
      : { title: '', description: '', ingredients: '', steps: '', servings: null, total_minutes: null,
          source_url: '', tags: [], category_ids: [], favorite: false, _for: 'new' };
  }
  const d = state.draft;
  d.category_ids = d.category_ids || [];
  if (!d.related) d.related = existing ? relatedOf(existing).map(o => o.id) : (d.related_ids || []);

  setBar({ back: existing ? `#/r/${id}` : '#/', title: existing ? 'Bearbeiten' : 'Neues Rezept' });

  view.innerHTML = `
    <form class="card-form" id="ef">
      <button type="button" class="photo" id="photo" data-img="${esc(d.imageBlob ? '' : d.image_path || '')}" aria-label="Foto hinzufügen">
        <span class="photo-hint">📷 Foto hinzufügen</span>
      </button>
      <input type="file" accept="image/*" id="file-lib" hidden>
      <input type="file" accept="image/*" capture="environment" id="file-cam" hidden>
      <div class="photo-actions">
        <button type="button" class="btn link small" id="rmphoto" hidden>Foto entfernen</button>
      </div>
      ${recipeLang(d) !== 'de' ? `<button type="button" class="btn tr-btn" id="trbtn">🌐 Auf Deutsch übersetzen (erkannt: ${LANG_NAMES[recipeLang(d)]})</button>` : ''}

      <label>Titel *<input name="title" required value="${esc(d.title)}" placeholder="z. B. Kürbissuppe"></label>

      <div class="field">
        <span class="lbl">Kategorien</span>
        <div class="chips wrap" id="ecats"></div>
        <div class="inline-add">
          <input id="newcat" placeholder="Neue Kategorie…">
          <button type="button" class="btn small" id="addcat">Hinzufügen</button>
        </div>
      </div>

      <div class="row2">
        <label>Portionen<input name="servings" type="number" inputmode="numeric" min="1" value="${esc(d.servings ?? '')}"></label>
        <label>Zeit (Min.)<input name="total_minutes" type="number" inputmode="numeric" min="0" value="${esc(d.total_minutes ?? '')}"></label>
      </div>

      <label>Zutaten <small>eine pro Zeile · «Für den Teig:» als Zwischentitel</small>
        <textarea name="ingredients" rows="8" placeholder="200 g Mehl&#10;2 Eier&#10;1 Prise Salz">${esc(d.ingredients)}</textarea></label>

      <label>Zubereitung <small>ein Schritt pro Zeile</small>
        <textarea name="steps" rows="8">${esc(d.steps)}</textarea></label>

      <label>Notizen / Beschreibung<textarea name="description" rows="3">${esc(d.description)}</textarea></label>
      <label>Quelle (Link)<input name="source_url" type="url" inputmode="url" value="${esc(d.source_url || '')}" placeholder="https://…"></label>
      <label>Tags <small>mit Komma getrennt</small><input name="tags" value="${esc((d.tags || []).join(', '))}"></label>

      <div class="field">
        <span class="lbl">Passt dazu <small class="muted">z. B. Beilage, Sauce, Dessert</small></span>
        <div class="chips wrap" id="erel"></div>
        <button type="button" class="btn small" id="addrel">＋ Rezept verknüpfen</button>
      </div>

      <div class="form-actions">
        <button type="submit" class="btn primary" id="save">Speichern</button>
      </div>
    </form>`;

  const f = $('#ef');
  const photo = $('#photo');
  const rm = $('#rmphoto');

  const showPhoto = () => {
    if (d.imageBlob) {
      photo.style.backgroundImage = `url("${URL.createObjectURL(d.imageBlob)}")`;
      photo.classList.add('has-img');
    } else if (d.image_path && !d.removeImage) {
      hydrateImages(f);
    } else {
      photo.style.backgroundImage = ''; photo.classList.remove('has-img');
    }
    rm.hidden = !(d.imageBlob || (d.image_path && !d.removeImage));
  };

  // Bild aus dem Import (data-URL) einmalig verkleinern
  if (d.imageData && !d.imageBlob) {
    compressImage(d.imageData).then(b => { d.imageBlob = b; delete d.imageData; showPhoto(); }).catch(() => delete d.imageData);
  }
  showPhoto();

  const onPhotoFile = async e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    if (file.type && !file.type.startsWith('image/')) return toast('Bitte eine Bilddatei wählen.');
    try { d.imageBlob = await compressImage(file); d.removeImage = false; showPhoto(); }
    catch (err) { toast(errMsg(err)); }
  };
  ['#file-lib', '#file-cam'].forEach(sel => $(sel).onchange = onPhotoFile);
  rm.onclick = () => { d.imageBlob = null; d.removeImage = true; showPhoto(); };
  // Eigenes Auswahlfenster (das Fenster von iOS lässt sich nicht erweitern)
  photo.onclick = () => openSheet([
    ['📷  Foto aufnehmen', () => $('#file-cam').click()],
    ['🖼  Fotomediathek oder Datei', () => $('#file-lib').click()],
    ['🌐  Bild aus dem Web', () => openWebImage(f.title.value || d.title, async blob => {
      d.imageBlob = blob; d.removeImage = false; showPhoto(); toast('Bild übernommen ✓');
    })],
  ]);

  const drawCats = () => {
    $('#ecats').innerHTML = state.categories.map(c =>
      `<button type="button" class="chip ${d.category_ids.includes(c.id) ? 'on' : ''}" data-id="${c.id}">${esc(c.name)}</button>`).join('')
      || '<span class="muted small">Noch keine Kategorien – unten eine anlegen.</span>';
  };
  drawCats();
  $('#ecats').onclick = e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    const cid = b.dataset.id;
    d.category_ids = d.category_ids.includes(cid) ? d.category_ids.filter(x => x !== cid) : [...d.category_ids, cid];
    drawCats();
  };
  const addCat = async () => {
    const name = $('#newcat').value.trim(); if (!name) return;
    const exists = state.categories.find(c => c.name.toLowerCase() === name.toLowerCase());
    try {
      const c = exists || await state.api.addCategory(name);
      if (!exists) { state.categories.push(c); state.categories.sort((a, b) => a.name.localeCompare(b.name, 'de')); saveCache(); }
      if (!d.category_ids.includes(c.id)) d.category_ids.push(c.id);
      $('#newcat').value = '';
      drawCats();
    } catch (e) { toast(errMsg(e)); }
  };
  $('#addcat').onclick = addCat;

  const drawRel = () => {
    const rel = d.related.map(rid => state.recipes.find(x => x.id === rid)).filter(Boolean);
    $('#erel').innerHTML = rel.map(o => `<span class="chip on">${esc(o.title)} <button type="button" class="chip-x" data-rid="${o.id}" aria-label="Entfernen">×</button></span>`).join('')
      || '<span class="muted small">Noch nichts verknüpft.</span>';
  };
  drawRel();
  $('#erel').onclick = e => {
    const b = e.target.closest('[data-rid]'); if (!b) return;
    d.related = d.related.filter(x => x !== b.dataset.rid); drawRel();
  };
  $('#addrel').onclick = () => openRecipePicker({
    title: 'Passt dazu',
    exclude: [id, ...d.related],
    onPick: o => { d.related.push(o.id); drawRel(); },
  });
  $('#newcat').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addCat(); } };

  // Eingaben laufend in den Entwurf übernehmen (damit nichts verloren geht)
  f.oninput = () => {
    d.title = f.title.value;
    d.ingredients = f.ingredients.value;
    d.steps = f.steps.value;
    d.description = f.description.value;
    d.source_url = f.source_url.value;
    d.servings = f.servings.value ? parseInt(f.servings.value, 10) : null;
    d.total_minutes = f.total_minutes.value ? parseInt(f.total_minutes.value, 10) : null;
    d.tags = f.tags.value.split(',').map(t => t.trim().replace(/^#/, '')).filter(Boolean);
  };

  const trb = $('#trbtn');
  if (trb) trb.onclick = async () => {
    f.oninput();
    trb.disabled = true;
    if (await translateInto(d, recipeLang(d), trb)) { toast('Übersetzt ✓ – bitte kurz prüfen'); renderEdit(id); }
    else trb.disabled = false;
  };

  f.onsubmit = async e => {
    e.preventDefault();
    f.oninput();
    if (!d.title.trim()) { toast('Bitte einen Titel eingeben.'); return; }
    const btn = $('#save');
    btn.disabled = true; btn.textContent = 'Speichern…';
    try {
      const { imageBlob, removeImage, _for, imageData, related, ...rec } = d;
      rec.related_ids = related.filter(rid => state.recipes.some(x => x.id === rid));
      if (!rec.id) rec.added_by_name = state.api.me().name;
      rec.title = rec.title.trim();
      rec.source_url = rec.source_url?.trim() || null;
      const saved = await state.api.saveRecipe(rec, { imageBlob, removeImage });
      state.recipes = [saved, ...state.recipes.filter(x => x.id !== saved.id)];
      // Verknüpfungen, die von der anderen Seite aus gesetzt waren, ebenfalls lösen
      for (const o of state.recipes) {
        if (o.id !== saved.id && (o.related_ids || []).includes(saved.id) && !rec.related_ids.includes(o.id)) {
          o.related_ids = o.related_ids.filter(x => x !== saved.id);
          state.api.setRelated(o.id, o.related_ids).catch(() => {});
        }
      }
      markSeen(saved.id);
      saveCache();
      state.draft = null;
      toast('Gespeichert ✓');
      go(`#/r/${saved.id}`, true);
    } catch (err) {
      toast(errMsg(err));
      btn.disabled = false; btn.textContent = 'Speichern';
    }
  };
}

// ---------------- Import ----------------
function renderImport(mode) {
  const foto = mode === 'foto';
  setBar({ back: '#/', title: foto ? 'Import Foto' : 'Import Link' });
  const pre = state.sharePrefill || {};
  view.innerHTML = `
    <form class="card-form" id="imp">
      ${foto ? `
        <p class="muted small">Foto des Rezepts aufnehmen oder wählen. Die Texterkennung deines Handys liest den Text direkt im Foto – gedruckt oder gut lesbar von Hand geschrieben.</p>
        <div class="field">
          <div class="lbl-row"><span class="lbl">Foto des Rezepts</span>
            <button type="button" class="btn link small" id="imp-photo-rm" hidden>Entfernen</button></div>
          <label class="scan-pick" id="imp-photo-pick">
            <span id="imp-pick-txt">📷 Foto aufnehmen oder wählen</span>
            <input type="file" accept="image/*" hidden id="imp-file">
          </label>
          <div class="scan-wrap" id="scan-wrap" hidden>
            <img id="scan-img" alt="Rezeptfoto – Text gedrückt halten zum Markieren">
            <label class="scan-change">Anderes Foto<input type="file" accept="image/*" hidden id="imp-file2"></label>
          </div>
          <span hidden><span id="imp-photo-thumb"></span></span>
        </div>` : `
        <p class="muted small">Link von Instagram oder einer Rezept-Webseite einfügen. Bei Instagram zusätzlich den Beschreibungstext einfügen – dann klappt es am zuverlässigsten.</p>
        <div class="field">
          <div class="lbl-row"><span class="lbl">Link</span><button type="button" class="chip-btn" data-paste="url">📋 Einfügen</button></div>
          <input name="url" type="url" inputmode="url" placeholder="https://www.instagram.com/p/…" value="${esc(pre.url || '')}">
        </div>
        <div class="imp-photo" id="imp-photo" hidden>
          <div class="imp-photo-thumb" id="imp-photo-thumb"></div>
          <span class="small">Bild wird übernommen</span>
          <button type="button" class="btn link small" id="imp-photo-rm">Entfernen</button>
        </div>`}
      <div class="field">
        <div class="lbl-row">
          <span class="lbl">Text${foto ? '' : ' <small class="muted">optional</small>'}</span>
          ${foto ? '' : `<button type="button" class="chip-btn" data-paste="text">📋 Einfügen</button>`}
        </div>
        <div class="coach" id="coach" hidden></div>
        ${foto ? `<button type="button" class="btn scan-take" id="scan-take" hidden>✓ Text übernehmen</button>` : ''}
        <textarea name="text" rows="${foto ? 10 : 8}" placeholder="${foto ? 'Hier erscheint der gescannte Text…' : 'z. B. Instagram-Beschreibung einfügen…'}">${esc(pre.text || '')}</textarea>
      </div>
      ${foto ? '<input type="hidden" name="url" value="">' : ''}
      <button type="submit" class="btn primary" id="go">Rezept erkennen</button>
      ${foto ? '' : `<p class="muted small">Tipp: Bei Instagram auf «…» bzw. «Teilen» → «Link kopieren». Den Beschreibungstext lange antippen und kopieren.</p>`}
    </form>`;
  const f = $('#imp');

  const showImpPhoto = () => {
    const thumb = $('#imp-photo-thumb'), rm = $('#imp-photo-rm');
    if (!foto) $('#imp-photo').hidden = !state.importPhoto;
    thumb.style.backgroundImage = state.importPhoto ? `url("${URL.createObjectURL(state.importPhoto)}")` : '';
    thumb.textContent = state.importPhoto || !foto ? '' : '🖼';
    rm.hidden = !state.importPhoto;
    if (foto) {
      $('#scan-wrap').hidden = !state.importPhoto;
      $('#imp-photo-pick').hidden = !!state.importPhoto;
      if (state.importPhoto) $('#scan-img').src = URL.createObjectURL(state.importPhoto);
    }
  };
  showImpPhoto();
  $('#imp-photo-rm').onclick = () => { state.importPhoto = null; showImpPhoto(); if (foto) startScan(); };
  const onFile = async e => {
    const fl = e.target.files[0]; if (!fl) return;
    try {
      state.importPhoto = await compressImage(fl, 2200, 0.9);   // etwas grösser, damit die Texterkennung gut liest
      showImpPhoto();
      if (foto) { startScan(); $('#scan-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    } catch (err) { toast(errMsg(err)); }
  };
  ['#imp-file', '#imp-file2'].forEach(sel => { const el = $(sel); if (el) el.onchange = onFile; });

  // Einfügen direkt neben dem Feld
  const pasteInto = async (target) => {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (!t) return toast('Zwischenablage ist leer – zuerst den Text kopieren.');
      const url = (t.match(/https?:\/\/\S+/) || [])[0];
      if (target === 'url') {
        if (url && t.length - url.length < 15) f.url.value = url;
        else { f.url.value = url || ''; if (!url) return toast('Kein Link in der Zwischenablage.'); }
      } else {
        f.text.value = t;
        if (!foto && url && !f.url.value) f.url.value = url;
        hideCoach();
      }
    } catch {
      toast('Zugriff auf die Zwischenablage nicht möglich – bitte ins Feld tippen und «Einsetzen» wählen.');
      (target === 'url' ? f.url : f.text).focus();
    }
  };
  $$('[data-paste]', f).forEach(b => b.onclick = () => pasteInto(b.dataset.paste));

  // Scannen mit der Texterkennung des Handys – direkt im angezeigten Foto
  const coach = $('#coach');
  const take = $('#scan-take');
  let scanning = false, lastClip = '';
  const hideCoach = () => { if (coach) coach.hidden = true; if (take) take.hidden = true; scanning = false; };
  f.text.addEventListener('input', () => { if (f.text.value.trim()) hideCoach(); });

  const fillFromClipboard = async ({ silent = false } = {}) => {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (!t || (silent && t === lastClip)) { if (!silent) toast('Noch nichts kopiert – zuerst den Text im Foto markieren und «Kopieren» wählen.'); return; }
      f.text.value = t;
      hideCoach();
      toast('Text übernommen ✓');
      f.requestSubmit();
    } catch {
      if (!silent) toast('Zugriff auf die Zwischenablage nicht möglich – bitte ins Feld «Text» tippen und «Einsetzen» wählen.');
    }
  };

  function startScan() {
    if (!coach) return;
    if (!state.importPhoto) { coach.hidden = true; take.hidden = true; return; }
    scanning = true;
    navigator.clipboard?.readText?.().then(t => { lastClip = (t || '').trim(); }).catch(() => {});
    coach.innerHTML = isAndroid
      ? `<b>Schritt 1 – Text im Foto markieren und kopieren:</b> Foto oben gedrückt halten → <b>«Mit Google Lens suchen»</b> → <b>«Text»</b> → <b>«Alles auswählen»</b> → <b>«Kopieren»</b>.<br><b>Schritt 2 – übernehmen:</b> Zurück in die App und auf <b>«✓ Text übernehmen»</b> tippen – der Text wird ins Textfeld eingefügt.`
      : `<b>Schritt 1 – Text im Foto markieren und kopieren:</b> Finger auf den Text im Foto oben halten, bis er markiert ist → <b>«Alle auswählen»</b> → <b>«Kopieren»</b>.<br><b>Schritt 2 – übernehmen:</b> Auf <b>«✓ Text übernehmen»</b> tippen – der Text wird ins Textfeld eingefügt.`;
    coach.hidden = false;
    take.hidden = false;
  }
  if (foto) startScan();
  if (take) take.onclick = () => fillFromClipboard();
  // Android: nach der Rückkehr aus Google Lens automatisch übernehmen
  if (foto) {
    const onVis = () => { if (document.visibilityState === 'visible' && scanning && location.hash.startsWith('#/import/foto')) fillFromClipboard({ silent: true }); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('hashchange', () => document.removeEventListener('visibilitychange', onVis), { once: true });
  }

  f.onsubmit = async e => {
    e.preventDefault();
    const url = (f.url?.value || '').trim();
    const text = f.text.value.trim();
    if (!url && !text) return toast(foto ? 'Bitte zuerst den Text scannen oder einfügen.' : 'Bitte einen Link oder Text einfügen.');
    const btn = $('#go');
    btn.disabled = true; btn.textContent = 'Wird erkannt…';
    try {
      const draft = await buildDraft(url, text);
      const lang = recipeLang(draft);
      if (lang !== 'de') {
        const ok = await translateInto(draft, lang, btn, { quiet: true });
        if (!ok) setTimeout(() => toast(`${translateInto.lastError} Das Rezept bleibt vorerst im Original – übersetzen kannst du es später im Formular.`, 8000), 50);
      }
      state.sharePrefill = null;
      if (state.importPhoto) { draft.imageBlob = state.importPhoto; delete draft.imageData; state.importPhoto = null; }
      state.draft = { description: '', ingredients: '', steps: '', tags: [], category_ids: [], favorite: false, ...draft, _for: 'new' };
      go('#/new');
    } catch (err) {
      toast(errMsg(err), 8000);
      btn.disabled = false; btn.textContent = 'Rezept erkennen';
      showImpPhoto();
      if (!f.text.value.trim()) { f.text.focus(); f.text.scrollIntoView({ block: 'center' }); }
    }
  };

  if (!foto && pre.url && !pre.text && !pre._tried) { pre._tried = true; f.requestSubmit(); }
}

// Android: Texterkennung über Google Lens, danach einfügen
function openLensHelp(onPaste) {
  const s = $('#sheet');
  s.innerHTML = `
    <div class="sheet-panel help-panel">
      <b>Text mit Google Lens erkennen</b>
      <div class="help-body"><ol>
        <li>Rezept mit der Kamera fotografieren oder ein Foto in <b>Google Fotos</b> öffnen.</li>
        <li>Auf <b>«Lens»</b> tippen → <b>«Text»</b> → <b>«Alles auswählen»</b> → <b>«Kopieren»</b>.</li>
        <li>Zurück in die App und unten auf <b>«📋 Text einfügen»</b> tippen.</li>
      </ol>
      <p class="muted small">Auf Samsung-Handys geht es oft auch direkt: ins Feld tippen und auf der Tastatur «Text extrahieren» wählen.</p></div>
      <button class="btn primary" id="lens-paste">📋 Text einfügen</button>
      <button class="sheet-item cancel" id="lens-x">Schliessen</button>
    </div>`;
  s.classList.add('show');
  const close = () => s.classList.remove('show');
  s.onclick = e => { if (e.target === s) close(); };
  $('#lens-x').onclick = close;
  $('#lens-paste').onclick = () => { close(); onPaste(); };
}

async function buildDraft(url, text) {
  const fromText = t => {
    const p = parseRecipeText(t);
    if (!p.ingredients && !p.steps) p.description = t;   // nichts erkannt: alles als Notiz behalten
    return p;
  };

  if (text) {
    const draft = { ...fromText(text), source_url: url || '' };
    if (url) {                       // zusätzlich Foto holen (Fehler egal)
      try { const r = await state.api.importUrl(url); if (r?.imageData) draft.imageData = r.imageData; } catch { /* egal */ }
    }
    return draft;
  }

  const r = await state.api.importUrl(url);
  if (r.kind === 'recipe') {
    const { kind, imageUrl, ...rest } = r;
    return rest;
  }
  // Kein Text gefunden (häufig bei Instagram): Bild merken und zum Einfügen auffordern
  if (!String(r.text || '').trim()) {
    if (r.imageData) { try { state.importPhoto = await compressImage(r.imageData); } catch { /* egal */ } }
    throw new Error(`Der Beschreibungstext liess sich nicht automatisch holen${r.imageData ? ' (das Bild schon)' : ''}. Bitte im Beitrag den Text kopieren und unten ins Feld «Text» einfügen.`);
  }
  const draft = { ...fromText(r.text), source_url: url, imageData: r.imageData };
  const t = (r.title || '').replace(/\s*[|•–-]?\s*Instagram.*$/i, '').replace(/^Instagram$/i, '').trim();
  if (!draft.title && t) draft.title = t.slice(0, 90);
  if (!draft.title) draft.title = 'Neues Rezept';
  if (!draft.ingredients && !draft.steps) toast('Nur wenig erkannt – bitte im Formular ergänzen.', 5000);
  return draft;
}

// ---------------- Kategorien verwalten ----------------
function renderCategories() {
  setBar({ back: '#/more', title: 'Kategorien' });
  const count = id => state.recipes.filter(r => (r.category_ids || []).includes(id)).length;
  view.innerHTML = `
    <div class="card-form">
      <div class="inline-add">
        <input id="nc" placeholder="Neue Kategorie…">
        <button class="btn primary small" id="ncadd">Hinzufügen</button>
      </div>
      <ul class="catlist">
        ${state.categories.map(c => `
          <li data-id="${c.id}">
            <input value="${esc(c.name)}" aria-label="Name">
            <span class="muted small">${count(c.id)}</span>
            <button class="icon-btn danger" data-del aria-label="Löschen">🗑</button>
          </li>`).join('') || '<li class="muted">Noch keine Kategorien.</li>'}
      </ul>
      <p class="muted small">Namen antippen zum Umbenennen. Beim Löschen einer Kategorie bleiben die Rezepte erhalten.</p>
    </div>`;

  const add = async () => {
    const name = $('#nc').value.trim(); if (!name) return;
    try {
      const c = await state.api.addCategory(name);
      state.categories.push(c); state.categories.sort((a, b) => a.name.localeCompare(b.name, 'de'));
      saveCache(); renderCategories();
    } catch (e) { toast(errMsg(e)); }
  };
  $('#ncadd').onclick = add;
  $('#nc').onkeydown = e => { if (e.key === 'Enter') add(); };

  $$('.catlist li[data-id]').forEach(li => {
    const id = li.dataset.id;
    const c = state.categories.find(x => x.id === id);
    const inp = $('input', li);
    inp.onchange = async () => {
      const name = inp.value.trim();
      if (!name || name === c.name) { inp.value = c.name; return; }
      try { await state.api.renameCategory(id, name); c.name = name; saveCache(); toast('Umbenannt ✓'); }
      catch (e) { inp.value = c.name; toast(errMsg(e)); }
    };
    $('[data-del]', li).onclick = async () => {
      if (!confirm(`Kategorie «${c.name}» löschen?`)) return;
      try {
        await state.api.deleteCategory(id);
        state.categories = state.categories.filter(x => x.id !== id);
        state.recipes.forEach(r => { r.category_ids = (r.category_ids || []).filter(x => x !== id); });
        if (state.filter.cat === id) state.filter.cat = 'all';
        saveCache(); renderCategories();
      } catch (e) { toast(errMsg(e)); }
    };
  });
}

// ---------------- Mehr ----------------
function renderMore() {
  setBar({ title: 'Mehr' });
  view.innerHTML = `
    <div class="card-form">
      <p class="muted">Angemeldet als <b>${esc(state.session?.user?.email || '')}</b></p>
      <label>Dein Name <small>wird bei neuen Rezepten angezeigt</small>
        <div class="inline-add"><input id="myname" value="${esc(state.api.me().name || '')}" placeholder="z. B. Lisa"><button class="btn small" id="savename">Speichern</button></div>
      </label>
      <label>E-Mail für Übersetzungen <small>optional · erhöht das Gratis-Limit von 5'000 auf 50'000 Zeichen pro Tag</small>
        <input type="email" id="tremail" value="${esc(state.settings.trEmail || '')}" placeholder="name@beispiel.ch"></label>
      <label class="switch"><input type="checkbox" id="metric" ${state.settings.metric ? 'checked' : ''}> Englische Einheiten (cups, oz, °F) automatisch umrechnen</label>
      <a class="btn" href="#/categories">🏷 Kategorien verwalten</a>
      <button class="btn" id="reload">↻ Daten neu laden</button>
      <button class="btn" id="backup">⬇︎ Backup herunterladen</button>
      ${state.api.demo ? '' : '<button class="btn danger" id="logout">Abmelden</button>'}
      <p class="muted small">${state.recipes.length} Rezepte · ${state.categories.length} Kategorien · App-Version ${APP_VERSION}</p>
    </div>`;
  $('#tremail').onchange = e => { state.settings.trEmail = e.target.value.trim(); saveSettings(); toast('Gespeichert ✓'); };
  $('#metric').onchange = e => { state.settings.metric = e.target.checked; saveSettings(); };
  $('#savename').onclick = async () => {
    const name = $('#myname').value.trim(); if (!name) return;
    try { await state.api.setMyName(name); toast('Name gespeichert ✓'); } catch (e) { toast(errMsg(e)); }
  };
  $('#reload').onclick = async () => { await refresh(false); toast('Aktualisiert ✓'); };
  $('#backup').onclick = () => {
    const blob = new Blob([JSON.stringify({ exported: new Date().toISOString(), recipes: state.recipes, categories: state.categories, plan: state.plan, logs: state.logs }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `rezepte-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };
  const lo = $('#logout');
  if (lo) lo.onclick = async () => {
    await state.api.signOut();
    try { localStorage.removeItem('rezepte-cache'); } catch { /* egal */ }
    state.recipes = []; state.categories = [];
  };
}

// ---------------- Wer hat's hinzugefügt / Neu ----------------
let seen = { since: '', ids: [] };
function initSeen() {
  try { seen = JSON.parse(localStorage.getItem('rezepte-seen')) || seen; } catch { /* egal */ }
  if (!seen.since) { seen.since = new Date().toISOString(); saveSeen(); }   // ältere Rezepte nie als "Neu" zeigen
}
function saveSeen() { try { localStorage.setItem('rezepte-seen', JSON.stringify(seen)); } catch { /* egal */ } }
function isNew(r) {
  const me = state.api?.me().id;
  return !!(r.created_by && me && r.created_by !== me && r.created_at > seen.since && !seen.ids.includes(r.id));
}
function markSeen(id) { if (!seen.ids.includes(id)) { seen.ids.push(id); seen.ids = seen.ids.slice(-500); saveSeen(); } }

// ---------------- Passt dazu ----------------
function relatedOf(r) {
  const ids = new Set(r.related_ids || []);
  state.recipes.forEach(o => { if ((o.related_ids || []).includes(r.id)) ids.add(o.id); });
  ids.delete(r.id);
  return [...ids].map(id => state.recipes.find(o => o.id === id)).filter(Boolean);
}

// ---------------- Rezept auswählen (Blatt) ----------------
function openRecipePicker({ title, exclude = [], onPick }) {
  const s = $('#sheet');
  s.innerHTML = `
    <div class="sheet-panel picker-panel">
      <b>${esc(title)}</b>
      <input type="search" id="pk-q" placeholder="Rezept suchen…">
      <ul class="pk-list" id="pk-list"></ul>
      <button class="sheet-item cancel" id="pk-x">Abbrechen</button>
    </div>`;
  s.classList.add('show');
  const close = () => s.classList.remove('show');
  const draw = () => {
    const q = $('#pk-q').value.trim().toLowerCase();
    const list = state.recipes.filter(r => !exclude.includes(r.id) && (!q || r.title.toLowerCase().includes(q)));
    $('#pk-list').innerHTML = list.map(r => `
      <li><button data-id="${r.id}">
        <span class="pk-thumb" data-img="${esc(r.image_path || '')}"></span>
        <span>${esc(r.title)}</span>
      </button></li>`).join('') || '<li class="muted small pk-empty">Keine Rezepte gefunden.</li>';
    hydrateImages($('#pk-list'));
  };
  draw();
  $('#pk-q').oninput = draw;
  s.onclick = e => { if (e.target === s) close(); };
  $('#pk-x').onclick = close;
  $('#pk-list').onclick = e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    close();
    onPick(state.recipes.find(r => r.id === b.dataset.id));
  };
}

// ---------------- Wochenplan ----------------
const pad = n => String(n).padStart(2, '0');
const isoLocal = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const mondayOf = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); return addDays(x, -((x.getDay() + 6) % 7)); };
const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
function weekNo(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - new Date(Date.UTC(t.getUTCFullYear(), 0, 1))) / 864e5 + 1) / 7);
}
const fmtDay = d => d.toLocaleDateString('de-CH', { day: 'numeric', month: 'numeric' });

function planFactor(p, r) { return r.servings && p.servings ? p.servings / r.servings : 1; }

// Auf-/zugeklappte Tage merken (pro Gerät); standardmässig ist nur «heute» offen
let openDays = null;
function loadOpenDays() {
  if (openDays) return;
  try { openDays = new Set(JSON.parse(localStorage.getItem('rezepte-open-days')) || []); } catch { openDays = new Set(); }
  openDays.add(isoLocal(new Date()));
}
function saveOpenDays() { try { localStorage.setItem('rezepte-open-days', JSON.stringify([...openDays].slice(-60))); } catch { /* egal */ } }

function renderPlan(weekIso) {
  loadOpenDays();
  const mon = weekIso ? mondayOf(fromIso(weekIso)) : mondayOf(new Date());
  const days = [...Array(7)].map((_, i) => addDays(mon, i));
  const today = isoLocal(new Date());
  const inWeek = state.plan.filter(p => p.day >= isoLocal(days[0]) && p.day <= isoLocal(days[6]) && state.recipes.some(r => r.id === p.recipe_id));
  setBar({ title: 'Wochenplan' });

  view.innerHTML = `
    <div class="week-nav">
      <button class="icon-btn" id="wprev" aria-label="Vorherige Woche">‹</button>
      <div class="week-title"><b>KW ${weekNo(mon)}</b><span class="muted small">${fmtDay(days[0])} – ${days[6].toLocaleDateString('de-CH', { day: 'numeric', month: 'long' })}</span></div>
      <button class="icon-btn" id="wnext" aria-label="Nächste Woche">›</button>
    </div>
    ${isoLocal(mon) !== isoLocal(mondayOf(new Date())) ? `<button class="btn link small center" id="wtoday">Zur aktuellen Woche</button>` : ''}
    <div class="days">
      ${days.map((d, i) => {
        const iso = isoLocal(d);
        const items = inWeek.filter(p => p.day === iso);
        const open = openDays.has(iso);
        const names = items.map(p => state.recipes.find(x => x.id === p.recipe_id)?.title).filter(Boolean);
        return `
        <section class="day ${iso === today ? 'today' : ''} ${iso < today ? 'past' : ''} ${open ? 'open' : ''}" data-iso="${iso}">
          <div class="day-head" data-toggle="${iso}" role="button" aria-expanded="${open}">
            <span class="chev">›</span>
            <b>${DAYS[i]}</b><span class="muted small">${fmtDay(d)}</span>
            ${!open && items.length ? `<span class="day-count">${items.length}</span><span class="day-names">${esc(names.join(', '))}</span>` : '<span class="day-fill"></span>'}
            <button class="day-add" data-day="${iso}" aria-label="Rezept hinzufügen">＋</button>
          </div>
          <div class="day-body">
          ${items.length ? '' : '<div class="day-empty muted small">Noch nichts geplant</div>'}
          ${items.map(p => {
            const r = state.recipes.find(x => x.id === p.recipe_id);
            return `
            <div class="plan-item" data-pid="${p.id}">
              <a class="pi-thumb" href="#/r/${r.id}" data-img="${esc(r.image_path || '')}"><span>${esc(r.title[0] || '?')}</span></a>
              <a class="pi-title" href="#/r/${r.id}">${esc(r.title)}</a>
              ${r.servings ? `<div class="mini-stepper"><button data-act="minus">−</button><span>${p.servings || r.servings}</span><button data-act="plus">+</button></div>` : ''}
              <button class="pi-del" data-act="del" aria-label="Entfernen">×</button>
            </div>`;
          }).join('')}
          </div>
        </section>`;
      }).join('')}
    </div>
    <button class="btn primary week-bring" id="wbring" ${inWeek.length ? '' : 'disabled'}>🛒 Einkauf für diese Woche${inWeek.length ? ` (${inWeek.length} ${inWeek.length === 1 ? 'Rezept' : 'Rezepte'})` : ''}</button>`;

  const goWeek = d => go(`#/plan/${isoLocal(d)}`, true);
  $('#wprev').onclick = () => goWeek(addDays(mon, -7));
  $('#wnext').onclick = () => goWeek(addDays(mon, 7));
  const wt = $('#wtoday'); if (wt) wt.onclick = () => go('#/plan', true);

  $$('[data-toggle]').forEach(h => h.onclick = e => {
    if (e.target.closest('.day-add')) return;
    const iso = h.dataset.toggle;
    openDays.has(iso) ? openDays.delete(iso) : openDays.add(iso);
    saveOpenDays();
    renderPlan(weekIso);
  });

  $$('.day-add').forEach(b => b.onclick = e => { e.stopPropagation(); openDays.add(b.dataset.day); saveOpenDays(); openRecipePicker({
    title: `${DAYS[days.findIndex(d => isoLocal(d) === b.dataset.day)]} – Rezept wählen`,
    onPick: r => addToPlan(r, b.dataset.day, r.servings || null, () => renderPlan(weekIso)),
  }); });

  $$('.plan-item').forEach(el => el.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act; if (!act) return;
    const p = state.plan.find(x => x.id === el.dataset.pid);
    const r = state.recipes.find(x => x.id === p.recipe_id);
    try {
      if (act === 'del') {
        await state.api.removePlan(p.id);
        state.plan = state.plan.filter(x => x.id !== p.id);
      } else {
        const cur = p.servings || r.servings;
        const next = act === 'plus' ? cur + 1 : Math.max(1, cur - 1);
        if (next === cur) return;
        p.servings = next;
        await state.api.updatePlan(p.id, { servings: next });
      }
      saveCache(); renderPlan(weekIso);
    } catch (err) { toast(errMsg(err)); }
  });

  $('#wbring').onclick = () => {
    const all = inWeek.flatMap(p => { const r = state.recipes.find(x => x.id === p.recipe_id); return recipeItems(r, planFactor(p, r)); });
    openBring(mergeItems(all).map(shopRound), `KW ${weekNo(mon)}, ${inWeek.length} ${inWeek.length === 1 ? 'Rezept' : 'Rezepte'}`);
  };
  hydrateImages();
}

async function addToPlan(r, day, servings, after) {
  try {
    const p = await state.api.addPlan({ day, recipe_id: r.id, servings });
    state.plan.push(p);
    saveCache();
    toast(`«${r.title}» am ${fromIso(day).toLocaleDateString('de-CH', { weekday: 'long' })} eingeplant ✓`);
    after?.();
  } catch (e) { toast(errMsg(e)); }
}

function openPlanDay(r, servings) {
  const start = new Date();
  const opts = [...Array(8)].map((_, i) => {
    const d = addDays(start, i);
    const label = i === 0 ? 'Heute' : i === 1 ? 'Morgen' : d.toLocaleDateString('de-CH', { weekday: 'long', day: 'numeric', month: 'numeric' });
    return [`${label}`, () => addToPlan(r, isoLocal(d), servings)];
  });
  opts.push(['📅 Ganzen Wochenplan öffnen', () => go('#/plan')]);
  openSheet(opts);
}

// ---------------- Timer ----------------
let audioCtx = null;
function unlockAudio() {
  try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume?.(); } catch { /* egal */ }
}
function beep() {
  if (!audioCtx) return;
  const t0 = audioCtx.currentTime;
  for (let i = 0; i < 3; i++) {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = 880; o.connect(g); g.connect(audioCtx.destination);
    g.gain.setValueAtTime(0.0001, t0 + i * 0.5);
    g.gain.exponentialRampToValueAtTime(0.4, t0 + i * 0.5 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.5 + 0.35);
    o.start(t0 + i * 0.5); o.stop(t0 + i * 0.5 + 0.4);
  }
}

function withTimers(text, label = '') {
  const times = findTimes(text);
  let out = '', pos = 0;
  for (const t of times) {
    out += esc(text.slice(pos, t.index));
    out += `<button class="tmr" data-sec="${t.seconds}" data-label="${esc(label)}">⏱ ${esc(t.text)}</button>`;
    pos = t.index + t.length;
  }
  return out + esc(text.slice(pos));
}

function bindTimers(root) {
  $$('.tmr', root).forEach(b => b.onclick = e => {
    e.preventDefault();
    startTimer(+b.dataset.sec, `${b.dataset.label ? b.dataset.label + ': ' : ''}${b.textContent.replace('⏱ ', '')}`);
  });
}

function startTimer(sec, label) {
  unlockAudio();
  state.timers.push({ id: crypto.randomUUID(), label, end: Date.now() + sec * 1000, done: false });
  toast(`Timer gestartet: ${label}`);
  tickTimers();
}

const fmtLeft = ms => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`;
};

function tickTimers() {
  const box = $('#timers');
  const now = Date.now();
  for (const t of state.timers) {
    if (!t.done && t.end <= now) {
      t.done = true;
      beep();
      try { navigator.vibrate?.([400, 200, 400, 200, 400]); } catch { /* egal */ }
      speak(`Timer abgelaufen. ${t.label}`);
      toast(`⏰ Fertig: ${t.label}`, 6000);
    }
  }
  box.hidden = !state.timers.length;
  box.innerHTML = state.timers.map(t => `
    <button class="timer ${t.done ? 'done' : ''}" data-tid="${t.id}" title="Antippen zum Beenden">
      <b>${t.done ? '⏰ Fertig' : fmtLeft(t.end - now)}</b><span>${esc(t.label)}</span><i>×</i>
    </button>`).join('');
}
document.addEventListener('click', e => {
  const t = e.target.closest('#timers [data-tid]'); if (!t) return;
  state.timers = state.timers.filter(x => x.id !== t.dataset.tid);
  tickTimers();
});

// ---------------- Vorlesen ----------------
let deVoice = null;
function pickVoice() {
  const vs = window.speechSynthesis?.getVoices() || [];
  deVoice = vs.find(v => v.lang === 'de-CH') || vs.find(v => /^de/i.test(v.lang)) || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
function speak(text) {
  if (!('speechSynthesis' in window) || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = deVoice?.lang || 'de-DE';
  if (deVoice) u.voice = deVoice;
  u.rate = 0.95;
  speechSynthesis.speak(u);
}
function stopSpeaking() { try { window.speechSynthesis?.cancel(); } catch { /* egal */ } }

// ---------------- Kochmodus ----------------
function renderCook(id) {
  const r = state.recipes.find(x => x.id === id);
  if (!r) return go('#/', true);
  if (!state.cook || state.cook.id !== id) state.cook = { id, i: 0, factor: 1 };
  const c = state.cook;

  // Folien: Zutaten, dann jeder Schritt (Zwischentitel wandern zum nächsten Schritt)
  const slides = [];
  if (r.ingredients) slides.push({ kind: 'ings' });
  let head = '';
  for (const l of lines(r.steps)) {
    if (isHeading(l)) { head = l.replace(/:\s*$/, ''); continue; }
    slides.push({ kind: 'step', text: l, head });
    head = '';
  }
  slides.push({ kind: 'done' });
  c.i = Math.min(Math.max(0, c.i), slides.length - 1);
  const stepCount = slides.filter(x => x.kind === 'step').length;
  const sl = slides[c.i];
  const stepNo = slides.slice(0, c.i + 1).filter(x => x.kind === 'step').length;

  setBar({ back: `#/r/${id}`, title: r.title });
  if (!state.wakeLock && 'wakeLock' in navigator) navigator.wakeLock.request('screen').then(w => { state.wakeLock = w; }).catch(() => {});

  let body = '';
  if (sl.kind === 'ings') {
    body = `<div class="cook-label">Zutaten bereitstellen</div>
      <ul class="cook-ings">${lines(r.ingredients).map(l => isHeading(l) ? `<li class="sub">${esc(l)}</li>` : `<li>${esc(scaleLine(conv(l), c.factor))}</li>`).join('')}</ul>`;
  } else if (sl.kind === 'step') {
    body = `<div class="cook-label">Schritt ${stepNo} von ${stepCount}${sl.head ? ` · ${esc(sl.head)}` : ''}</div>
      <div class="cook-text">${withTimers(convT(sl.text), r.title)}</div>`;
  } else {
    body = `<div class="cook-done"><div class="big">🎉</div><div class="cook-text">En Guete!</div>
      <button class="btn primary" id="cook-log">✓ Im Kochtagebuch eintragen</button>
      <button class="btn" id="cook-back">Zurück zum Rezept</button></div>`;
  }

  view.innerHTML = `
    <div class="cook">
      <div class="cook-progress"><div style="width:${Math.round(c.i / (slides.length - 1) * 100)}%"></div></div>
      <div class="cook-body" id="cook-body">${body}</div>
      <div class="cook-nav">
        <button class="btn" id="cprev" ${c.i === 0 ? 'disabled' : ''}>‹ Zurück</button>
        <button class="btn icon ${c.autoRead ? 'on' : ''}" id="cspeak" aria-label="Vorlesen">🔊</button>
        <button class="btn primary" id="cnext" ${c.i === slides.length - 1 ? 'disabled' : ''}>Weiter ›</button>
      </div>
      ${'speechSynthesis' in window ? `<label class="cook-auto"><input type="checkbox" id="cauto" ${c.autoRead ? 'checked' : ''}> Jeden Schritt automatisch vorlesen</label>` : ''}
    </div>`;

  const textOf = () => sl.kind === 'step' ? `Schritt ${stepNo}. ${convT(sl.text)}`
    : sl.kind === 'ings' ? 'Zutaten: ' + lines(r.ingredients).filter(l => !isHeading(l)).map(l => scaleLine(conv(l), c.factor)).join(', ')
    : 'Fertig. En Guete!';
  const move = d => { c.i += d; renderCook(id); if (c.autoRead) speak(textOf.call(null)); };
  $('#cprev').onclick = () => move(-1);
  $('#cnext').onclick = () => move(1);
  $('#cspeak').onclick = () => speak(textOf());
  const ca = $('#cauto');
  if (ca) ca.onchange = () => { c.autoRead = ca.checked; $('#cspeak').classList.toggle('on', c.autoRead); if (c.autoRead) speak(textOf()); else stopSpeaking(); };
  const cbk = $('#cook-back'); if (cbk) cbk.onclick = () => go(`#/r/${id}`, true);
  const clg = $('#cook-log'); if (clg) clg.onclick = () => openLogSheet(r, () => go(`#/r/${id}`, true));
  bindTimers(view);

  // Wischen
  const el = $('#cook-body');
  let x0 = null;
  el.ontouchstart = e => { x0 = e.touches[0].clientX; };
  el.ontouchend = e => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (dx < -60 && c.i < slides.length - 1) move(1);
    else if (dx > 60 && c.i > 0) move(-1);
  };
}
document.addEventListener('keydown', e => {
  if (!location.hash.startsWith('#/cook') || /input|textarea/i.test(e.target.tagName)) return;
  if (e.key === 'ArrowRight') $('#cnext')?.click();
  if (e.key === 'ArrowLeft') $('#cprev')?.click();
});

// ---------------- Kochtagebuch ----------------
const logsOf = id => state.logs.filter(l => l.recipe_id === id);
function statsOf(id) {
  const ls = logsOf(id);
  const rated = ls.filter(l => l.rating);
  return {
    count: ls.length,
    last: ls.reduce((m, l) => (!m || l.cooked_on > m ? l.cooked_on : m), null),
    avg: rated.length ? rated.reduce((a, l) => a + l.rating, 0) / rated.length : null,
  };
}
const daysAgo = iso => Math.round((fromIso(isoLocal(new Date())) - fromIso(iso)) / 864e5);
function agoText(iso) {
  const d = daysAgo(iso);
  if (d <= 0) return 'heute';
  if (d === 1) return 'gestern';
  if (d < 14) return `vor ${d} Tagen`;
  if (d < 60) return `vor ${Math.round(d / 7)} Wochen`;
  return `vor ${Math.round(d / 30)} Monaten`;
}
const stars = n => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));

function openLogSheet(r, after) {
  let rating = 0;
  const s = $('#sheet');
  s.innerHTML = `
    <div class="sheet-panel form-panel">
      <b>«${esc(r.title)}» gekocht</b>
      <label>Datum<input type="date" id="lg-date" value="${isoLocal(new Date())}" max="${isoLocal(new Date())}"></label>
      <div class="field"><span class="lbl">Wie war's?</span>
        <div class="star-pick" id="lg-stars">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-n="${n}" aria-label="${n} Sterne">☆</button>`).join('')}</div>
      </div>
      <label>Notiz <small>z. B. «nächstes Mal weniger Salz»</small><textarea id="lg-note" rows="3"></textarea></label>
      <button class="btn primary" id="lg-save">Eintragen</button>
      <button class="sheet-item cancel" id="lg-x">Abbrechen</button>
    </div>`;
  s.classList.add('show');
  const close = () => s.classList.remove('show');
  s.onclick = e => { if (e.target === s) close(); };
  $('#lg-x').onclick = close;
  const drawStars = () => $$('#lg-stars button').forEach(b => { b.textContent = +b.dataset.n <= rating ? '★' : '☆'; b.classList.toggle('on', +b.dataset.n <= rating); });
  $('#lg-stars').onclick = e => { const b = e.target.closest('[data-n]'); if (!b) return; rating = +b.dataset.n === rating ? 0 : +b.dataset.n; drawStars(); };
  $('#lg-save').onclick = async () => {
    const btn = $('#lg-save'); btn.disabled = true;
    try {
      const l = await state.api.addLog({
        recipe_id: r.id,
        cooked_on: $('#lg-date').value || isoLocal(new Date()),
        rating: rating || null,
        note: $('#lg-note').value.trim(),
        cooked_by_name: state.api.me().name,
      });
      state.logs.unshift(l);
      state.logs.sort((a, b) => b.cooked_on.localeCompare(a.cooked_on));
      saveCache(); close(); toast('Im Kochtagebuch eingetragen ✓'); after?.();
    } catch (e) { toast(errMsg(e)); btn.disabled = false; }
  };
}

// ---------------- Zufallsvorschlag ----------------
function openRandom() {
  const pool = filtered();
  if (!pool.length) return toast('Keine Rezepte für diese Auswahl.');
  // Lange nicht (oder nie) Gekochtes kommt häufiger dran
  const weight = r => { const l = statsOf(r.id).last; return 1 + Math.min(l ? daysAgo(l) : 60, 60) / 10; };
  let lastId = null;
  const pick = () => {
    const cands = pool.length > 1 ? pool.filter(r => r.id !== lastId) : pool;
    const total = cands.reduce((a, r) => a + weight(r), 0);
    let x = Math.random() * total;
    for (const r of cands) { x -= weight(r); if (x <= 0) return r; }
    return cands[cands.length - 1];
  };
  const s = $('#sheet');
  let first = true;
  const show = () => {
    const r = pick(); lastId = r.id;
    const st = statsOf(r.id);
    s.innerHTML = `
      <div class="sheet-panel form-panel random-panel ${first ? '' : 'noanim'}">
        <span class="muted small">🎲 Wie wär's mit …${state.filter.cat !== 'all' || state.filter.q ? ' (aus deiner Auswahl)' : ''}</span>
        <div class="rnd-thumb" data-img="${esc(r.image_path || '')}"><span>${esc(r.title[0] || '?')}</span></div>
        <h2 class="rnd-title">${esc(r.title)}</h2>
        <p class="muted small">${[fmtMin(r.total_minutes), st.last ? 'zuletzt ' + agoText(st.last) : 'noch nie gekocht', st.avg ? '★ ' + st.avg.toFixed(1).replace('.', ',') : ''].filter(Boolean).join(' · ')}</p>
        <div class="row2">
          <button class="btn" id="rnd-again">🎲 Nochmal</button>
          <button class="btn primary" id="rnd-open">Öffnen</button>
        </div>
        <button class="btn" id="rnd-plan">📅 Heute einplanen</button>
        <button class="sheet-item cancel" id="rnd-x">Schliessen</button>
      </div>`;
    hydrateImages(s);
    $('#rnd-again').onclick = show;
    $('#rnd-open').onclick = () => { s.classList.remove('show'); go(`#/r/${r.id}`); };
    $('#rnd-plan').onclick = () => { s.classList.remove('show'); addToPlan(r, isoLocal(new Date()), r.servings || null); };
    $('#rnd-x').onclick = () => s.classList.remove('show');
    first = false;
  };
  show();
  s.classList.add('show');
  s.onclick = e => { if (e.target === s) s.classList.remove('show'); };
}

// ---------------- Was habe ich zuhause? ----------------
const stem = w => { w = w.toLowerCase().trim(); return w.length > 4 ? w.replace(/(en|n|e|s)$/, '') : w; };

function renderFridge() {
  setBar({ back: '#/', title: 'Was habe ich zuhause?' });
  view.innerHTML = `
    <div class="card-form">
      <p class="muted small">Zutaten eingeben, die weg müssen oder die du gerade da hast. Die passendsten Rezepte erscheinen oben.</p>
      <div class="inline-add">
        <input id="fz" placeholder="z. B. Lauch" enterkeyhint="done">
        <button class="btn primary small" id="fzadd">＋</button>
      </div>
      <div class="chips wrap" id="fchips"></div>
    </div>
    <div id="fres" class="fres"></div>`;
  const draw = () => {
    $('#fchips').innerHTML = state.fridge.map((t, i) => `<span class="chip on">${esc(t)} <button class="chip-x" data-i="${i}" aria-label="Entfernen">×</button></span>`).join('');
    const terms = state.fridge.map(t => ({ t, s: stem(t) }));
    if (!terms.length) { $('#fres').innerHTML = ''; return; }
    const res = state.recipes.map(r => {
      const ing = lines(r.ingredients).filter(l => !isHeading(l));
      const low = ing.map(l => l.toLowerCase());
      const hit = terms.filter(x => low.some(l => l.includes(x.s)));
      const covered = low.filter(l => terms.some(x => l.includes(x.s))).length;
      return { r, hit, covered, total: ing.length };
    }).filter(x => x.hit.length)
      .sort((a, b) => b.hit.length - a.hit.length || (b.covered / (b.total || 1)) - (a.covered / (a.total || 1)));
    $('#fres').innerHTML = res.length ? res.map(({ r, hit, covered, total }) => `
      <a class="fitem" href="#/r/${r.id}">
        <div class="pi-thumb" data-img="${esc(r.image_path || '')}"><span>${esc(r.title[0] || '?')}</span></div>
        <div class="fitem-body">
          <b>${esc(r.title)}</b>
          <span class="small"><span class="ok">✓ ${hit.map(h => esc(h.t)).join(', ')}</span>
          ${hit.length < terms.length ? `<span class="muted"> · ohne ${terms.filter(x => !hit.includes(x)).map(x => esc(x.t)).join(', ')}</span>` : ''}</span>
          <span class="muted small">${covered} von ${total} Zutaten vorhanden</span>
        </div>
      </a>`).join('') : '<div class="empty"><p>Kein Rezept mit diesen Zutaten gefunden.</p></div>';
    hydrateImages($('#fres'));
  };
  const add = () => {
    const vals = $('#fz').value.split(/[,;]/).map(v => v.trim()).filter(Boolean);
    for (const v of vals) if (!state.fridge.some(t => t.toLowerCase() === v.toLowerCase())) state.fridge.push(v);
    $('#fz').value = ''; draw(); $('#fz').focus();
  };
  $('#fzadd').onclick = add;
  $('#fz').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  $('#fchips').onclick = e => { const b = e.target.closest('[data-i]'); if (!b) return; state.fridge.splice(+b.dataset.i, 1); draw(); };
  draw();
}

// ---------------- Teilen ----------------
function recipeText(r, factor, servings) {
  const ing = lines(r.ingredients).map(l => isHeading(l) ? `\n${l}` : `• ${scaleLine(conv(l), factor)}`).join('\n').trim();
  let n = 0;
  const steps = lines(r.steps).map(l => isHeading(l) ? `\n${l}` : `${++n}. ${convT(l)}`).join('\n').trim();
  return [
    `🍲 ${r.title}`,
    [servings ? `${servings} Portionen` : '', fmtMin(r.total_minutes)].filter(Boolean).join(' · '),
    ing && `\nZutaten:\n${ing}`,
    steps && `\nZubereitung:\n${steps}`,
    r.description && `\n${r.description}`,
    safeUrl(r.source_url) && `\nQuelle: ${r.source_url}`,
  ].filter(Boolean).join('\n');
}

function openShare(r, factor, servings) {
  openSheet([
    ['📝 Als Text teilen (z. B. WhatsApp)', () => shareText(r, factor, servings)],
    ['🖼 Als Bild teilen', () => openShareImage(r, factor, servings)],
  ]);
}

async function shareText(r, factor, servings) {
  const text = recipeText(r, factor, servings);
  if (navigator.share) {
    try { await navigator.share({ title: r.title, text }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(text); toast('Rezept in die Zwischenablage kopiert ✓'); }
  catch { toast('Teilen wird auf diesem Gerät nicht unterstützt.'); }
}

function wrapText(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const w of para.split(' ')) {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = w; } else line = t;
    }
    out.push(line);
  }
  return out;
}

async function renderRecipeImage(r, factor, servings, withPhoto) {
  const W = 1080, P = 80, IW = W - 2 * P;
  const font = (w, s) => `${w} ${s}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const css = getComputedStyle(document.documentElement);
  const accent = '#c8553d';
  let photo = null;
  if (withPhoto && r.image_path && state.imgCache[r.image_path]) {
    photo = await new Promise(res => {
      const im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = () => res(im); im.onerror = () => res(null);
      im.src = state.imgCache[r.image_path];
    });
  }
  const meas = document.createElement('canvas').getContext('2d');
  const blocks = [];   // [font, color, lines, lineHeight, gapBefore]
  meas.font = font(800, 64);
  blocks.push([font(800, 64), '#2b2420', wrapText(meas, r.title, IW), 76, 0]);
  const meta = [servings ? `${servings} Portionen` : '', fmtMin(r.total_minutes)].filter(Boolean).join('  ·  ');
  if (meta) blocks.push([font(500, 34), '#8a7d73', [meta], 44, 10]);
  const ing = lines(r.ingredients);
  if (ing.length) {
    blocks.push([font(800, 42), accent, ['Zutaten'], 54, 44]);
    meas.font = font(400, 36);
    for (const l of ing) blocks.push(isHeading(l) ? [font(700, 36), '#2b2420', [l], 50, 12] : [font(400, 36), '#2b2420', wrapText(meas, '•  ' + scaleLine(conv(l), factor), IW), 50, 0]);
  }
  const st = lines(r.steps);
  if (st.length) {
    blocks.push([font(800, 42), accent, ['Zubereitung'], 54, 44]);
    meas.font = font(400, 36);
    let n = 0;
    for (const l of st) blocks.push(isHeading(l) ? [font(700, 36), '#2b2420', [l], 50, 12] : [font(400, 36), '#2b2420', wrapText(meas, `${++n}.  ${convT(l)}`, IW), 50, 10]);
  }
  const photoH = photo ? Math.round(W * 0.62) : 0;
  const H = photoH + P + blocks.reduce((a, b) => a + b[4] + b[2].length * b[3], 0) + P + 60;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#faf6f0'; ctx.fillRect(0, 0, W, H);
  if (photo) {
    const sc = Math.max(W / photo.naturalWidth, photoH / photo.naturalHeight);
    const pw = photo.naturalWidth * sc, ph = photo.naturalHeight * sc;
    ctx.drawImage(photo, (W - pw) / 2, (photoH - ph) / 2, pw, ph);
  }
  let y = photoH + P;
  ctx.textBaseline = 'top';
  for (const [f, col, ls, lh, gap] of blocks) {
    y += gap; ctx.font = f; ctx.fillStyle = col;
    for (const l of ls) { ctx.fillText(l, P, y); y += lh; }
  }
  ctx.font = font(600, 28); ctx.fillStyle = '#b8aa9d';
  ctx.fillText('🍲 Unsere Rezepte', P, H - P);
  return new Promise((res, rej) => { try { c.toBlob(b => b ? res(b) : rej(new Error('Bild fehlgeschlagen')), 'image/png'); } catch (e) { rej(e); } });
}

async function openShareImage(r, factor, servings) {
  const s = $('#sheet');
  s.innerHTML = `<div class="sheet-panel form-panel"><b>Bild wird erstellt…</b></div>`;
  s.classList.add('show');
  let blob;
  try { blob = await renderRecipeImage(r, factor, servings, true); }
  catch { try { blob = await renderRecipeImage(r, factor, servings, false); } catch (e) { s.classList.remove('show'); return toast(errMsg(e)); } }
  const file = new File([blob], `${r.title.replace(/[^\p{L}\d]+/gu, '-').slice(0, 40)}.png`, { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  const canShare = navigator.canShare?.({ files: [file] });
  s.innerHTML = `
    <div class="sheet-panel form-panel share-panel">
      <b>Rezept als Bild</b>
      <img class="share-prev" src="${url}" alt="Vorschau">
      ${canShare ? `<button class="btn primary" id="sh-go">↗ Teilen</button>` : ''}
      <a class="btn ${canShare ? '' : 'primary'}" href="${url}" download="${esc(file.name)}">⬇︎ Bild speichern</a>
      <button class="sheet-item cancel" id="sh-x">Schliessen</button>
    </div>`;
  s.onclick = e => { if (e.target === s) s.classList.remove('show'); };
  $('#sh-x').onclick = () => s.classList.remove('show');
  const g = $('#sh-go');
  if (g) g.onclick = async () => {
    try { await navigator.share({ files: [file], title: r.title }); s.classList.remove('show'); }
    catch (e) { if (e.name !== 'AbortError') toast('Teilen nicht möglich – bitte «Bild speichern» nutzen.'); }
  };
}

// ---------------- Start ----------------
function readShare() {
  const p = new URLSearchParams(location.search);
  if (!(p.has('text') || p.has('url') || p.has('title'))) return;
  const all = [p.get('title'), p.get('text'), p.get('url')].filter(Boolean).join('\n');
  const url = p.get('url') || (all.match(/https?:\/\/\S+/) || [])[0] || '';
  let text = all.split(url).join('').trim();
  if (text.length < 25) text = '';      // nur Titel/Link geteilt
  state.sharePrefill = { url, text };
  history.replaceState(null, '', location.pathname + '#/import');
}

async function start() {
  readShare();
  try {
    state.api = await createApi();
  } catch {
    view.innerHTML = `<div class="empty"><p>Die App konnte nicht geladen werden. Bitte Internetverbindung prüfen und neu öffnen.</p></div>`;
    return;
  }
  loadCache();
  state.session = await state.api.getSession();
  state.api.onAuth(s => {
    const was = !!state.session;
    state.session = s;
    if (!!s !== was) { if (s) refresh(); route(); }
  });
  initSeen();
  setInterval(tickTimers, 1000);
  window.addEventListener('hashchange', route);
  route();
  if (state.session) refresh();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.session && !location.hash.startsWith('#/edit') && !location.hash.startsWith('#/new')) refresh();
  });
  if ('serviceWorker' in navigator) {
    // Neue Version sofort übernehmen: sobald ein neuer Service Worker aktiv wird, einmal neu laden
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded || /^#\/(edit|new|import|cook)/.test(location.hash)) return;
      reloaded = true; location.reload();
    });
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(reg => { reg.update(); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update(); }); })
      .catch(() => {});
  }
}

start();
