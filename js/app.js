import { DEFAULT_SETTINGS, mergeSettings } from './settings-defaults.js';
import { yearOf, businessSummary, closetSummary, computeTaxes, warnings } from './tax.js';
import { rowsFromCsv, suggestMatches } from './depop-import.js';

// Local testing uses an in-memory stand-in for Firebase (never on the live site).
const params = new URLSearchParams(location.search);
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
const api = isLocal && params.has('mock')
  ? await import('../tests/mock-backend.js')
  : await import('./backend-firebase.js');

const EDIT_DAYS = 7;
const CATEGORIES = { shipping: 'Shipping supplies', boost: 'Boosted listing', other: 'Other' };

const state = {
  user: null,
  role: null,
  authChecked: false,
  items: [],
  closet: [],
  expenses: [],
  settingsDocs: {},
  year: new Date().getFullYear(),
  filter: 'all',
  importData: null,
  toast: '',
  error: '',
  unsubs: []
};

// ---------- helpers ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (c, sign = false) => {
  const n = (c || 0) / 100;
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (sign) return (n < 0 ? '−$' : '+$') + s;
  return (n < 0 ? '−$' : '$') + s;
};
const moneyPlain = (c) => (c == null ? '' : ((c || 0) / 100).toFixed(2));
function parseMoney(v, { required = false } = {}) {
  const s = String(v ?? '').trim().replace(/[$,\s]/g, '');
  if (s === '') return required ? NaN : null;
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return NaN;
  return Math.round(parseFloat(s) * 100);
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fmtDate = (iso, withYear = false) => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-US', withYear ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
};
const toDate = (ts) => (ts && ts.toDate ? ts.toDate() : ts instanceof Date ? ts : ts ? new Date(ts) : null);
const firstName = (n) => String(n || '').split(/[\s@]/)[0] || 'there';
const isAdmin = () => state.role === 'admin';
const lockedYears = () => (state.settingsDocs.app && state.settingsDocs.app.lockedYears) || [];
const isLocked = (y) => lockedYears().includes(Number(y));
const itemCost = (it) => (it.costCents || 0) + (it.dutiesCents || 0);
function taxYearOfItem(it) {
  if (it.status === 'sold') return yearOf(it.soldDate);
  if (it.status === 'kept' || it.status === 'disposed') return yearOf(it.resolvedDate);
  return yearOf(it.boughtDate);
}
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

const ICON = {
  back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  plus: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  dollar: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>',
  minus: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>',
  edit: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  hanger: '<svg width="40" height="40" viewBox="0 0 512 512" fill="none" stroke="currentColor" stroke-width="40" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M200 152a56 56 0 1 1 56 56v44M256 252 66 366a20 20 0 0 0 10 38h360a20 20 0 0 0 10-38Z"/></svg>',
  user: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>'
};

function meta(create = false) {
  const m = { updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid };
  if (create) Object.assign(m, { createdAt: api.SERVER_TIME(), createdBy: state.user.uid, createdByName: state.user.name });
  return m;
}

function settingsFor(year) {
  const docs = state.settingsDocs;
  if (docs[String(year)]) return { settings: mergeSettings(docs[String(year)]), sourceYear: year };
  const years = Object.keys(docs).filter((k) => /^\d{4}$/.test(k)).map(Number).filter((y) => y <= year).sort((a, b) => b - a);
  if (years.length) return { settings: mergeSettings(docs[String(years[0])]), sourceYear: years[0] };
  return { settings: mergeSettings(null), sourceYear: DEFAULT_SETTINGS.taxYear };
}

function yearNumbers(year) {
  const { settings, sourceYear } = settingsFor(year);
  const business = businessSummary(year, { items: state.items, expenses: state.expenses });
  const closet = closetSummary(year, state.closet);
  const taxes = computeTaxes(business, closet, settings);
  const warns = warnings(business, closet, taxes, settings);
  return { settings, sourceYear, business, closet, taxes, warns };
}

// Who may change an entry, and how much of it.
function editAccess(col, d) {
  const y = col === 'items' ? taxYearOfItem(d) : yearOf(col === 'closet' ? d.soldDate : d.date);
  if (isLocked(y)) return { mode: 'none', reason: `The ${y} books are locked.` };
  if (isAdmin()) return { mode: 'full' };
  const created = toDate(d.createdAt) || new Date();
  const fresh = Date.now() - created.getTime() < EDIT_DAYS * 86400000;
  if (d.createdBy === state.user.uid && fresh) return { mode: 'full' };
  if (col === 'items' && d.status === 'sold' && d.soldBy === state.user.uid) {
    const sold = toDate(d.soldAt) || new Date();
    if (Date.now() - sold.getTime() < EDIT_DAYS * 86400000) return { mode: 'sale' };
  }
  return { mode: 'none', reason: 'Only Dad can change this after 7 days.' };
}

// One list of everything that happened, newest first.
function activity({ year = null } = {}) {
  const out = [];
  const by = (d, key = 'createdByName') => d[key] || (d.source === 'depop' ? 'Depop file' : '');
  for (const it of state.items) {
    out.push({ col: 'items', id: it.id, type: 'Bought', date: it.boughtDate, name: it.name, amount: -itemCost(it), by: by(it), year: yearOf(it.boughtDate), review: false, ts: toDate(it.createdAt) });
    if (it.status === 'sold') {
      out.push({ col: 'items', id: it.id, type: 'Sold', date: it.soldDate, name: it.name, amount: it.payoutCents || 0, by: it.source === 'depop' ? 'Depop file' : by(it), year: yearOf(it.soldDate), review: !!it.needsReview, ts: toDate(it.soldAt) });
    } else if (it.status === 'kept' || it.status === 'disposed') {
      out.push({ col: 'items', id: it.id, type: it.status === 'kept' ? 'Kept' : 'Donated/tossed', date: it.resolvedDate, name: it.name, amount: 0, by: by(it), year: yearOf(it.resolvedDate), review: !!it.needsReview, ts: null });
    }
  }
  for (const c of state.closet) {
    out.push({ col: 'closet', id: c.id, type: 'Closet sale', date: c.soldDate, name: c.name, amount: c.payoutCents || 0, by: by(c), year: yearOf(c.soldDate), review: !!c.needsReview, estimated: !!c.originalCostEstimated, ts: toDate(c.createdAt) });
  }
  for (const e of state.expenses) {
    out.push({ col: 'expenses', id: e.id, type: 'Spent', date: e.date, name: CATEGORIES[e.category] || 'Other', note: e.note, amount: -(e.amountCents || 0), by: by(e), year: yearOf(e.date), review: false, ts: toDate(e.createdAt) });
  }
  const list = year == null ? out : out.filter((a) => a.year === year);
  return list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || ((b.ts ? b.ts.getTime() : 0) - (a.ts ? a.ts.getTime() : 0)));
}

function yearsWithData() {
  const ys = new Set([new Date().getFullYear()]);
  for (const a of activity()) if (a.year) ys.add(a.year);
  return [...ys].sort((a, b) => b - a);
}

// ---------- rendering ----------
const app = document.getElementById('app');
const FORM_ROUTES = new Set(['bought', 'sold', 'spent', 'edit', 'settings', 'import', 'item']);
const route = () => {
  const parts = (location.hash.replace(/^#\/?/, '') || 'home').split('/');
  return { name: parts[0] || 'home', args: parts.slice(1) };
};

function render() {
  let html;
  if (!state.authChecked) html = '<div class="screen"><p class="muted">Loading…</p></div>';
  else if (!state.user) html = viewSignIn();
  else if (!state.role) html = viewNotAllowed();
  else {
    const { name, args } = route();
    const views = { home: viewHome, bought: viewBought, sold: viewSold, spent: viewSpent, items: viewItems, item: viewItem, add: viewAdd, edit: viewEdit };
    const adminViews = { admin: viewAdmin, settings: viewSettings, report: viewReport, import: viewImport };
    if (adminViews[name]) html = isAdmin() ? adminViews[name](args) : viewHome();
    else html = (views[name] || viewHome)(args);
  }
  app.innerHTML = html + (state.toast ? `<div class="toast" role="status">${esc(state.toast)}</div>` : '');
  window.scrollTo(0, 0);
}

let renderQueued = false;
function dataChanged() {
  // Don't wipe a form someone is filling in when new data arrives.
  if (state.user && state.role && FORM_ROUTES.has(route().name)) return;
  if (renderQueued) return;
  renderQueued = true;
  queueMicrotask(() => { renderQueued = false; render(); });
}

function toast(msg) {
  state.toast = msg;
  const el = document.querySelector('.toast');
  if (el) el.textContent = msg; else app.insertAdjacentHTML('beforeend', `<div class="toast" role="status">${esc(msg)}</div>`);
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { state.toast = ''; const t = document.querySelector('.toast'); if (t) t.remove(); }, 2800);
}

function go(hash) {
  if (location.hash === hash) render(); else location.hash = hash;
}

const backBtn = (to = '#/home') => `<a class="icon-btn" href="${to}" aria-label="Back">${ICON.back}</a>`;
const header = (title, to) => `<div class="row">${backBtn(to)}<h1 class="grow">${esc(title)}</h1></div>`;
const field = (id, label, input) => `<div class="field"><label for="${id}">${label}</label>${input}</div>`;
const errorBox = () => '<p class="notice alert small" data-error hidden></p>';

function viewSignIn() {
  return `<div class="screen signin">
    <div class="stack" style="margin-top:12vh">
      <div class="logo" role="img" aria-label="JR's Resell">${ICON.hanger}</div>
      <h1 style="font-size:40px;line-height:1.05">JR's<br>Resell</h1>
      <p class="muted" style="margin:0;line-height:1.5">Track what you buy, what you sell, and what you keep.</p>
    </div>
    <div class="stack">
      ${state.error ? `<p class="notice alert small">${esc(state.error)}</p>` : ''}
      <button class="btn" style="background:var(--text);color:var(--bg);min-height:58px;border:none;font-size:17px" data-action="signin">${ICON.user}&nbsp; Sign in with Google</button>
      <p class="small muted center" style="margin:0">Only approved accounts can sign in.</p>
    </div>
  </div>`;
}

function viewNotAllowed() {
  return `<div class="screen">
    <h1>Not approved</h1>
    <p class="muted" style="line-height:1.5">You're signed in as <strong>${esc(state.user.email)}</strong>, but this account isn't on the approved list.</p>
    <p class="small muted">If this should be allowed, ask Dad to add this email in Firebase.</p>
    <button class="btn" data-action="signout">Sign out</button>
  </div>`;
}

function noticeList(warns) {
  return warns.map((w) => `<p class="notice ${w.level === 'alert' ? 'alert' : w.level === 'info' ? 'info' : ''}" style="margin:0">${esc(w.text)}</p>`).join('');
}

function viewHome() {
  const y = new Date().getFullYear();
  const n = yearNumbers(y);
  const recent = activity().slice(0, 6);
  return `<div class="screen">
    <div class="row between">
      <h1 style="font-size:30px">Hey ${esc(firstName(state.user.name))}</h1>
      <span class="pill">${y} SEASON</span>
    </div>
    <div class="hero">
      <div class="label" style="color:var(--on-accent)">Profit</div>
      <div class="big">${money(n.business.netProfit)}</div>
      <div style="font-weight:500">Set aside for tax: ${money(n.taxes.setAside)}</div>
    </div>
    <div class="grid2">
      <a class="card stat" href="#/items" style="text-decoration:none;color:inherit"><div class="label">Unsold</div><div class="val">${n.business.unsoldCount}</div></a>
      <div class="card stat"><div class="label">Sold</div><div class="val">${n.business.soldCount}</div></div>
    </div>
    ${noticeList(n.warns)}
    <div class="stack">
      <a class="big-btn" href="#/bought" style="text-decoration:none">Bought something ${ICON.plus}</a>
      <a class="big-btn" href="#/sold" style="text-decoration:none">Sold something ${ICON.dollar}</a>
      <a class="big-btn" href="#/spent" style="text-decoration:none">Spent money ${ICON.minus}</a>
      ${isAdmin() ? '<a class="btn primary" href="#/admin" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Admin</a>' : ''}
    </div>
    <h2>Recent</h2>
    ${recent.length ? `<div class="list">${recent.map(activityRow).join('')}</div>` : '<p class="muted small">Nothing yet. Log your first purchase with "Bought something."</p>'}
    <button class="btn small" data-action="signout" style="align-self:center;background:none;border:none;color:var(--muted)">Sign out</button>
  </div>`;
}

function activityRow(a) {
  const doc = findDoc(a.col, a.id);
  const access = doc ? editAccess(a.col, doc) : { mode: 'none' };
  const sub = [a.type, fmtDate(a.date), a.estimated ? 'est. cost' : '', a.by].filter(Boolean).join(' · ');
  return `<div class="item">
    <div class="grow"><p class="title">${esc(a.name)}</p><p class="sub ${a.review ? 'flag' : ''}">${esc(sub)}${a.review ? ' · review' : ''}</p></div>
    <span class="num ${a.amount > 0 ? 'pos' : ''}">${a.amount === 0 ? '—' : money(a.amount, true)}</span>
    ${access.mode !== 'none' ? `<a class="icon-btn plain" href="#/edit/${a.col}/${a.id}" aria-label="Edit ${esc(a.name)}">${ICON.edit}</a>` : ''}
  </div>`;
}

function findDoc(col, id) {
  return (state[col] || []).find((d) => d.id === id) || null;
}

function viewAdd() {
  return `<div class="screen">${header('Add entry', '#/admin')}
    <a class="big-btn" href="#/bought" style="text-decoration:none">Bought something ${ICON.plus}</a>
    <a class="big-btn" href="#/sold" style="text-decoration:none">Sold something ${ICON.dollar}</a>
    <a class="big-btn" href="#/spent" style="text-decoration:none">Spent money ${ICON.minus}</a>
  </div>`;
}

function viewBought() {
  return `<form class="screen" data-form="bought" novalidate>
    ${header('Bought something')}
    ${field('b-name', 'What is it?', '<input id="b-name" name="name" type="text" maxlength="120" placeholder="Black cargo pants" autocomplete="off">')}
    ${field('b-cost', 'What did you pay, with shipping?', '<input id="b-cost" name="cost" class="money" type="text" inputmode="decimal" placeholder="$0.00">')}
    ${field('b-duty', 'Duties or customs fees <span style="text-transform:none;letter-spacing:0;font-weight:400">(optional)</span>', '<input id="b-duty" name="duties" type="text" inputmode="decimal" placeholder="Add later if you don’t know yet">')}
    ${field('b-date', 'Date', `<input id="b-date" name="date" type="date" value="${today()}">`)}
    ${errorBox()}
    <button class="btn primary save" type="submit">Save</button>
  </form>`;
}

function unsoldOptions(selectedId = '') {
  const unsold = state.items.filter((it) => it.status === 'unsold').sort((a, b) => a.name.localeCompare(b.name));
  return unsold.map((it) => `<option value="${it.id}" ${it.id === selectedId ? 'selected' : ''}>${esc(it.name)} (cost ${money(itemCost(it))})</option>`).join('');
}

function viewSold() {
  const hasUnsold = state.items.some((it) => it.status === 'unsold');
  return `<form class="screen" data-form="sold" novalidate>
    ${header('Sold something')}
    <input type="hidden" name="mode" value="resale">
    <div class="toggle" role="group" aria-label="What kind of sale">
      <button type="button" data-action="sold-mode" data-mode="resale" aria-pressed="true">Resale item</button>
      <button type="button" data-action="sold-mode" data-mode="closet" aria-pressed="false">From my closet</button>
    </div>
    <div class="stack" data-section="resale">
      ${hasUnsold
        ? field('s-item', 'Which item?', `<select id="s-item" name="itemId"><option value="">Pick an item</option>${unsoldOptions()}</select>`)
        : '<p class="notice info small" style="margin:0">No unsold items yet. Log the purchase first with "Bought something."</p>'}
    </div>
    <div class="stack" data-section="closet" hidden>
      ${field('s-cname', 'What is it?', '<input id="s-cname" name="closetName" type="text" maxlength="120" placeholder="Old hoodie" autocomplete="off">')}
      ${field('s-orig', 'About what did you pay for it originally?', '<input id="s-orig" name="originalCost" type="text" inputmode="decimal" placeholder="$0.00">')}
      <label class="check"><input type="checkbox" name="estimated" checked> That’s a best guess</label>
    </div>
    ${field('s-got', 'How much landed in your account?', '<input id="s-got" name="payout" class="money" type="text" inputmode="decimal" placeholder="$0.00">')}
    ${field('s-date', 'Date sold', `<input id="s-date" name="date" type="date" value="${today()}">`)}
    <p class="small muted" style="margin:0">If you logged it under "Bought something," it’s a resale item, even if you wore it.</p>
    ${errorBox()}
    <button class="btn primary save" type="submit">Save</button>
  </form>`;
}

function viewSpent() {
  return `<form class="screen" data-form="spent" novalidate>
    ${header('Spent money')}
    ${field('x-amt', 'How much?', '<input id="x-amt" name="amount" class="money" type="text" inputmode="decimal" placeholder="$0.00">')}
    <div class="stack">
      <div class="label">What was it for?</div>
      <input type="hidden" name="category" value="shipping">
      ${Object.entries(CATEGORIES).map(([k, v], i) => `<button type="button" class="choice" data-action="spent-cat" data-cat="${k}" aria-pressed="${i === 0}">${v}</button>`).join('')}
    </div>
    ${field('x-note', 'Note <span style="text-transform:none;letter-spacing:0;font-weight:400">(optional)</span>', '<input id="x-note" name="note" type="text" maxlength="200" placeholder="Poly mailers, 50 pack">')}
    ${field('x-date', 'Date', `<input id="x-date" name="date" type="date" value="${today()}">`)}
    ${errorBox()}
    <button class="btn primary save" type="submit">Save</button>
  </form>`;
}

function viewItems() {
  const unsold = state.items.filter((it) => it.status === 'unsold').sort((a, b) => (b.boughtDate || '').localeCompare(a.boughtDate || ''));
  const done = state.items.filter((it) => it.status !== 'unsold').sort((a, b) => ((b.soldDate || b.resolvedDate || '')).localeCompare(a.soldDate || a.resolvedDate || '')).slice(0, 15);
  const label = { sold: 'Sold', kept: 'Kept', disposed: 'Donated/tossed' };
  return `<div class="screen">
    ${header('Your items')}
    <h2>Unsold (${unsold.length})</h2>
    ${unsold.length ? `<div class="list">${unsold.map((it) => `<a class="item" href="#/item/${it.id}" style="text-decoration:none;color:inherit">
      <div class="grow"><p class="title">${esc(it.name)}</p><p class="sub">Bought ${fmtDate(it.boughtDate)}${it.dutiesCents ? ' · duties included' : ''}</p></div>
      <span class="num">${money(itemCost(it))}</span></a>`).join('')}</div>` : '<p class="muted small">No unsold items.</p>'}
    ${done.length ? `<h2>Finished</h2><div class="list">${done.map((it) => `<div class="item"><div class="grow"><p class="title">${esc(it.name)}</p><p class="sub">${label[it.status]} ${fmtDate(it.soldDate || it.resolvedDate)}</p></div><span class="num ${it.status === 'sold' ? 'pos' : ''}">${it.status === 'sold' ? money(it.payoutCents, true) : '—'}</span></div>`).join('')}</div>` : ''}
  </div>`;
}

function viewItem([id]) {
  const it = findDoc('items', id);
  if (!it) return `<div class="screen">${header('Item', '#/items')}<p class="muted">This item no longer exists.</p></div>`;
  const locked = isLocked(taxYearOfItem(it));
  const canDuties = it.status === 'unsold' && !it.dutiesCents && !locked;
  return `<div class="screen">
    ${header(it.name, '#/items')}
    <div class="card stack">
      <div class="row between"><span class="muted">Bought</span><span>${fmtDate(it.boughtDate, true)}</span></div>
      <div class="row between"><span class="muted">Paid with shipping</span><span class="num">${money(it.costCents)}</span></div>
      <div class="row between"><span class="muted">Duties</span><span class="num">${money(it.dutiesCents || 0)}</span></div>
    </div>
    ${canDuties ? `<form class="stack" data-form="duties" data-id="${it.id}" novalidate>
      ${field('d-amt', 'Add duties or customs fees', '<input id="d-amt" name="duties" type="text" inputmode="decimal" placeholder="$0.00">')}
      ${errorBox()}
      <button class="btn" type="submit">Save duties</button>
    </form>` : ''}
    ${it.status === 'unsold' && !locked ? `
      <a class="btn primary" href="#/sold" style="display:flex;align-items:center;justify-content:center;text-decoration:none">I sold it</a>
      <button class="btn" data-action="resolve" data-status="kept" data-id="${it.id}">I'm keeping it</button>
      <button class="btn" data-action="resolve" data-status="disposed" data-id="${it.id}">Donated or tossed</button>
      <p class="small muted" style="margin:0">Keeping it takes it out of the business. Donated or tossed items count as a business cost.</p>` : ''}
    ${locked ? '<p class="notice info small" style="margin:0">That year’s books are locked.</p>' : ''}
  </div>`;
}

function viewEdit([col, id]) {
  const d = findDoc(col, id);
  if (!d || !['items', 'closet', 'expenses'].includes(col)) return `<div class="screen">${header('Edit')}<p class="muted">This entry no longer exists.</p></div>`;
  const access = editAccess(col, d);
  const back = isAdmin() ? '#/admin' : '#/home';
  const ro = access.mode === 'none';
  const dis = ro ? 'disabled' : '';
  let body = '';
  if (col === 'items') {
    const full = access.mode === 'full';
    const fd = full ? '' : 'disabled';
    body += field('e-name', 'Item', `<input id="e-name" name="name" type="text" maxlength="120" value="${esc(d.name)}" ${fd}>`);
    body += field('e-cost', 'Paid with shipping', `<input id="e-cost" name="cost" type="text" inputmode="decimal" value="${moneyPlain(d.costCents)}" ${fd}>`);
    body += field('e-duty', 'Duties', `<input id="e-duty" name="duties" type="text" inputmode="decimal" value="${moneyPlain(d.dutiesCents || 0)}" ${fd}>`);
    body += field('e-bdate', 'Date bought', `<input id="e-bdate" name="boughtDate" type="date" value="${esc(d.boughtDate)}" ${fd}>`);
    if (isAdmin()) {
      body += field('e-status', 'Status', `<select id="e-status" name="status" ${dis}>${['unsold', 'sold', 'kept', 'disposed'].map((s) => `<option value="${s}" ${d.status === s ? 'selected' : ''}>${{ unsold: 'Unsold', sold: 'Sold', kept: 'Kept', disposed: 'Donated/tossed' }[s]}</option>`).join('')}</select>`);
      body += field('e-rdate', 'Date kept or donated (if so)', `<input id="e-rdate" name="resolvedDate" type="date" value="${esc(d.resolvedDate || '')}" ${dis}>`);
    }
    if (d.status === 'sold' || isAdmin()) {
      const sd = access.mode === 'none' ? 'disabled' : '';
      body += field('e-sdate', 'Date sold', `<input id="e-sdate" name="soldDate" type="date" value="${esc(d.soldDate || '')}" ${sd}>`);
      body += field('e-pay', 'Landed in account', `<input id="e-pay" name="payout" type="text" inputmode="decimal" value="${moneyPlain(d.payoutCents)}" ${sd}>`);
      if (isAdmin()) body += field('e-price', 'Sale price before fees (from Depop file)', `<input id="e-price" name="salePrice" type="text" inputmode="decimal" value="${moneyPlain(d.salePriceCents)}" ${dis}>`);
    }
  } else if (col === 'closet') {
    body += field('e-name', 'Item', `<input id="e-name" name="name" type="text" maxlength="120" value="${esc(d.name)}" ${dis}>`);
    body += field('e-orig', 'Originally paid', `<input id="e-orig" name="originalCost" type="text" inputmode="decimal" value="${moneyPlain(d.originalCostCents)}" ${dis}>`);
    body += `<label class="check"><input type="checkbox" name="estimated" ${d.originalCostEstimated ? 'checked' : ''} ${dis}> Original cost is a best guess</label>`;
    body += field('e-pay', 'Landed in account', `<input id="e-pay" name="payout" type="text" inputmode="decimal" value="${moneyPlain(d.payoutCents)}" ${dis}>`);
    body += field('e-sdate', 'Date sold', `<input id="e-sdate" name="soldDate" type="date" value="${esc(d.soldDate)}" ${dis}>`);
  } else {
    body += field('e-amt', 'Amount', `<input id="e-amt" name="amount" type="text" inputmode="decimal" value="${moneyPlain(d.amountCents)}" ${dis}>`);
    body += field('e-cat', 'Category', `<select id="e-cat" name="category" ${dis}>${Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}" ${d.category === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`);
    body += field('e-note', 'Note', `<input id="e-note" name="note" type="text" maxlength="200" value="${esc(d.note || '')}" ${dis}>`);
    body += field('e-date', 'Date', `<input id="e-date" name="date" type="date" value="${esc(d.date)}" ${dis}>`);
  }
  const info = `<p class="small muted" style="margin:0">Entered by ${esc(d.createdByName || (d.source === 'depop' ? 'Depop file' : 'unknown'))}${d.createdAt ? ` on ${toDate(d.createdAt).toLocaleDateString('en-US')}` : ''}.</p>`;
  return `<form class="screen" data-form="edit" data-col="${col}" data-id="${id}" data-mode="${access.mode}" novalidate>
    ${header('Edit entry', back)}
    ${ro ? `<p class="notice info small" style="margin:0">${esc(access.reason)}</p>` : ''}
    ${d.needsReview ? '<p class="notice small" style="margin:0">Flagged for review.</p>' : ''}
    ${body}
    ${info}
    ${errorBox()}
    ${ro ? '' : '<button class="btn primary save" type="submit">Save changes</button>'}
    ${isAdmin() && !ro && d.needsReview ? `<button type="button" class="btn" data-action="reviewed" data-col="${col}" data-id="${id}">Mark reviewed</button>` : ''}
    ${isAdmin() && !ro ? `<button type="button" class="btn danger" data-action="delete" data-col="${col}" data-id="${id}">Delete entry</button>` : ''}
  </form>`;
}

function yearSelect(name, current) {
  const ys = yearsWithData();
  if (!ys.includes(current)) ys.push(current);
  return `<select name="${name}" data-action-change="${name}" aria-label="Tax year" style="min-height:44px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:var(--text);padding:0 12px">${ys.sort((a, b) => b - a).map((y) => `<option value="${y}" ${y === current ? 'selected' : ''}>${y}</option>`).join('')}</select>`;
}

function viewAdmin() {
  const y = state.year;
  const n = yearNumbers(y);
  const all = activity({ year: y });
  const counts = { review: all.filter((a) => a.review).length };
  const filters = { all: () => true, sales: (a) => a.type === 'Sold', bought: (a) => a.type === 'Bought', spent: (a) => a.type === 'Spent', closet: (a) => a.type === 'Closet sale', review: (a) => a.review };
  const rows = all.filter(filters[state.filter] || filters.all);
  const chip = (k, label) => `<button class="chip ${k === 'review' ? 'review' : ''}" data-action="filter" data-filter="${k}" aria-pressed="${state.filter === k}">${label}</button>`;
  const locked = isLocked(y);
  const table = `<div class="table-wrap only-wide"><table>
    <thead><tr><th>Date</th><th>Type</th><th>Item</th><th class="amt">Amount</th><th>Entered by</th><th><span class="sr-only" style="position:absolute;left:-9999px">Edit</span></th></tr></thead>
    <tbody>${rows.map((a) => `<tr>
      <td>${fmtDate(a.date)}</td><td>${esc(a.type)}${a.review ? ' <span class="flag">• review</span>' : ''}</td>
      <td>${esc(a.name)}${a.note ? ` <span class="muted">(${esc(a.note)})</span>` : ''}${a.estimated ? ' <span class="muted">est. cost</span>' : ''}</td>
      <td class="amt num ${a.amount > 0 ? 'pos' : ''}">${a.amount === 0 ? '—' : money(a.amount, true)}</td>
      <td class="muted">${esc(a.by)}</td>
      <td><a class="icon-btn plain" href="#/edit/${a.col}/${a.id}" aria-label="Edit ${esc(a.name)}">${ICON.edit}</a></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No entries.</td></tr>'}</tbody></table></div>`;
  return `<div class="screen wide">
    <div class="row between">
      <div class="row">${backBtn()}<h1>Admin</h1></div>
      <div class="row">${yearSelect('admin-year', y)}<span class="pill">${esc(firstName(state.user.name)).toUpperCase()}</span></div>
    </div>
    ${n.sourceYear !== y ? `<p class="notice small" style="margin:0">Using ${n.sourceYear} tax figures for ${y}. Update them in Tax settings when the new numbers come out.</p>` : ''}
    <div class="grid2 summary">
      <div class="card stat"><div class="label">Profit</div><div class="val">${money(n.business.netProfit)}</div></div>
      <div class="card stat"><div class="label">Set aside</div><div class="val">${money(n.taxes.setAside)}</div></div>
      <div class="card stat"><div class="label">Gross sales</div><div class="val">${money(n.business.grossSales + n.closet.gross)}</div></div>
      <div class="card stat"><div class="label">Unsold</div><div class="val">${n.business.unsoldCount} <span class="small muted">${money(n.business.unsoldCost)}</span></div></div>
    </div>
    ${noticeList(n.warns)}
    <div class="grid2 admin-actions">
      <a class="btn primary" href="#/import" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Upload Depop sales</a>
      <a class="btn" href="#/add" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Add entry</a>
      <a class="btn" href="#/settings" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Tax settings</a>
      <a class="btn" href="#/report" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Year-end report</a>
    </div>
    <div class="chips" role="group" aria-label="Filter entries">
      ${chip('all', 'All')}${chip('sales', 'Sales')}${chip('bought', 'Bought')}${chip('spent', 'Spent')}${chip('closet', 'Closet')}${chip('review', `Review (${counts.review})`)}
    </div>
    ${table}
    <div class="list only-narrow">${rows.length ? rows.map(activityRow).join('') : '<p class="muted small">No entries.</p>'}</div>
    <div class="row between card">
      <span class="grow"><span style="display:block">Download everything</span><span class="small muted">Every entry from every year, plus tax settings. Use it as a backup, or upload it to Claude for tax forms.</span></span>
      <button class="btn small" data-action="export-all">Download</button>
    </div>
    <div class="row between card">
      <span>${y} books ${locked ? '<strong>locked</strong>' : ''}</span>
      <button class="btn small" data-action="lock" data-year="${y}">${locked ? 'Unlock year' : 'Lock year'}</button>
    </div>
  </div>`;
}

function bracketsToText(brackets) {
  return brackets.map(([u, r]) => `${u === null ? 'no limit' : (u / 100).toFixed(0)}, ${+(r * 100).toFixed(4)}%`).join('\n');
}
function textToBrackets(text) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (const line of lines) {
    const m = line.match(/^(no limit|\$?[\d,]+(?:\.\d+)?)\s*,\s*([\d.]+)\s*%?$/i);
    if (!m) throw new Error(`Couldn't read the bracket line "${line}". Use: 12400, 10%`);
    const upper = /no limit/i.test(m[1]) ? null : Math.round(parseFloat(m[1].replace(/[$,]/g, '')) * 100);
    out.push([upper, parseFloat(m[2]) / 100]);
  }
  if (!out.length || out[out.length - 1][0] !== null) throw new Error('The last bracket line must start with "no limit".');
  return out;
}

function viewSettings() {
  const y = state.year;
  const { settings: s, sourceYear } = settingsFor(y);
  const m = (name, label, cents) => field(`st-${name}`, label, `<input id="st-${name}" name="${name}" type="text" inputmode="decimal" value="${moneyPlain(cents)}">`);
  const pct = (name, label, rate) => field(`st-${name}`, label + ' (%)', `<input id="st-${name}" name="${name}" type="text" inputmode="decimal" value="${+(rate * 100).toFixed(4)}">`);
  return `<form class="screen" data-form="settings" data-year="${y}" novalidate>
    <div class="row between"><div class="row">${backBtn('#/admin')}<h1>Tax settings</h1></div>${yearSelect('settings-year', y)}</div>
    ${sourceYear !== y ? `<p class="notice small" style="margin:0">No settings saved for ${y} yet, so these are the ${sourceYear} figures. Saving stores them as ${y}.</p>` : ''}
    <h2>General</h2>
    ${field('st-payout', 'Depop payout account is in whose name?', `<input id="st-payout" name="payoutAccount" type="text" value="${esc(s.payoutAccount)}">`)}
    <label class="check"><input type="checkbox" name="claimedAsDependent" ${s.claimedAsDependent ? 'checked' : ''}> JR is claimed as a dependent</label>
    <h2>JR's other income for ${y}</h2>
    ${m('wages', 'Wages from a job (W-2)', s.otherIncome.wages)}
    ${m('interest', 'Bank interest', s.otherIncome.interest)}
    ${m('otherInc', 'Other income', s.otherIncome.other)}
    <h2>Federal</h2>
    ${m('stdDed', 'Standard deduction (single)', s.federal.standardDeduction)}
    ${m('depMin', 'Dependent minimum deduction', s.federal.dependentMinimum)}
    ${m('depAdd', 'Dependent: earned income plus', s.federal.dependentEarnedAdd)}
    ${m('fedEst', 'Quarterly payments start when tax owed reaches', s.federal.estimatedPaymentThreshold)}
    ${field('st-fedBr', 'Brackets (top of bracket, rate)', `<textarea id="st-fedBr" name="fedBrackets">${esc(bracketsToText(s.federal.brackets))}</textarea>`)}
    <h2>Self-employment tax</h2>
    ${m('seThr', 'Filing threshold (net earnings)', s.selfEmployment.filingThreshold)}
    ${pct('seFactor', 'Share of profit counted', s.selfEmployment.netEarningsFactor)}
    ${pct('ssRate', 'Social Security rate', s.selfEmployment.socialSecurityRate)}
    ${pct('medRate', 'Medicare rate', s.selfEmployment.medicareRate)}
    ${m('wageBase', 'Social Security wage base', s.selfEmployment.socialSecurityWageBase)}
    <h2>New Jersey</h2>
    ${m('njThr', 'No NJ tax at or under', s.nj.filingThreshold)}
    ${m('njEx', 'Personal exemption', s.nj.personalExemption)}
    ${m('njEst', 'Estimated payments start when NJ tax is over', s.nj.estimatedPaymentThreshold)}
    ${m('nj1099', 'NJ 1099-K threshold', s.nj.form1099KThreshold)}
    ${field('st-njBr', 'Brackets (top of bracket, rate)', `<textarea id="st-njBr" name="njBrackets">${esc(bracketsToText(s.nj.brackets))}</textarea>`)}
    ${errorBox()}
    <button class="btn primary save" type="submit">Save ${y} settings</button>
  </form>`;
}

function line(label, value) {
  return `<div class="line"><span>${label}</span><span>${value}</span></div>`;
}

function viewReport() {
  const y = state.year;
  const { settings, business: b, closet: c, taxes: t, sourceYear } = yearNumbers(y);
  const ex = b.expenseByCategory;
  const totalExp = (ex.boost || 0) + b.fees + (ex.shipping || 0) + (ex.other || 0);
  const inv = b.inventory;
  const depopGross = b.grossSales + c.gross;
  return `<div class="screen report">
    <div class="row between no-print"><div class="row">${backBtn('#/admin')}<h1>Year-end</h1></div>${yearSelect('report-year', y)}</div>
    <div class="card">
      <h3>JR's Resell · ${y} summary</h3>
      <p class="small muted" style="margin:4px 0 0">Estimates for review, not a filed return. Tax figures: ${sourceYear}. Printed ${new Date().toLocaleDateString('en-US')}.</p>
    </div>
    <div class="card"><h3>Schedule C (business)</h3>
      ${line('Line 1 · Gross receipts', money(b.grossSales))}
      ${line('Line 4 · Cost of goods sold', money(b.cogs))}
      ${line('Line 7 · Gross income', money(b.grossSales - b.cogs))}
      ${line('Line 8 · Advertising (boosts)', money(ex.boost || 0))}
      ${line('Line 10 · Commissions and fees', money(b.fees))}
      ${line('Line 22 · Supplies (shipping)', money(ex.shipping || 0))}
      ${line('Line 27a · Other expenses', money(ex.other || 0))}
      ${line('Line 28 · Total expenses', money(totalExp))}
      ${line('<strong>Line 31 · Net profit</strong>', `<strong>${money(b.netProfit)}</strong>`)}
    </div>
    <div class="card"><h3>Schedule C, Part III (inventory)</h3>
      ${line('Line 35 · Inventory at start of year', money(inv.beginningInventory))}
      ${line('Line 36 · Purchases, less items kept', money(inv.purchases - inv.withdrawn))}
      ${line('Line 41 · Inventory at end of year', money(inv.endingInventory))}
      ${line('Line 42 · Cost of goods sold', money(inv.cogsCheck))}
      ${inv.balanced ? '' : '<p class="notice small">The inventory roll-forward doesn’t match the cost of items sold. Check for items with missing dates.</p>'}
    </div>
    <div class="card"><h3>Schedule SE (self-employment tax)</h3>
      ${line('Net earnings from self-employment', money(t.seNetEarnings))}
      ${line('Self-employment tax', money(t.seTax))}
      ${line('Deduction for half of SE tax', money(t.halfSeDeduction))}
    </div>
    <div class="card"><h3>Federal income tax (estimate)</h3>
      ${line('Adjusted gross income', money(t.agi))}
      ${line(`Standard deduction${settings.claimedAsDependent ? ' (dependent)' : ''}`, money(t.standardDeduction))}
      ${line('Taxable income', money(t.federalTaxable))}
      ${line('Income tax', money(t.federalIncomeTax))}
      ${line('<strong>Total federal (income + SE tax)</strong>', `<strong>${money(t.federalTotal)}</strong>`)}
      ${line('Federal return required?', t.federalMustFile ? 'Yes' : 'Not on these numbers')}
    </div>
    <div class="card"><h3>Closet sales (personal items)</h3>
      ${line('Items sold', c.count)}
      ${line('Money received', money(c.gross))}
      ${line('Taxable gains (Form 8949 / Schedule D)', money(c.gains))}
      ${c.gainRows.map((g) => line(`${esc(g.name)} · sold ${fmtDate(g.soldDate)} · cost ${money(g.originalCostCents)}${g.originalCostEstimated ? ' (est.)' : ''}`, money((g.payoutCents || 0) - (g.originalCostCents || 0)))).join('')}
      <p class="small muted">Items sold for less than they cost aren’t income, and those losses can’t be deducted.</p>
    </div>
    <div class="card"><h3>New Jersey</h3>
      ${line('Net profits from business (NJ-BUS-1)', money(Math.max(0, b.netProfit)))}
      ${line('Net gains from disposition of property', money(c.gains))}
      ${line('Other income entered', money((settings.otherIncome.wages || 0) + (settings.otherIncome.interest || 0) + (settings.otherIncome.other || 0)))}
      ${line('NJ gross income', money(t.njGross))}
      ${line('NJ return required?', t.njMustFile ? 'Yes' : `No (at or under ${money(settings.nj.filingThreshold)})`)}
      ${line('<strong>NJ tax</strong>', `<strong>${money(t.njTax)}</strong>`)}
    </div>
    <div class="card"><h3>Forms 1099-K</h3>
      ${line('Depop gross sales, including closet sales', money(depopGross))}
      ${line('Sales counted', b.soldCount + c.count)}
      ${line('Expect a NJ-threshold 1099-K?', depopGross >= settings.nj.form1099KThreshold ? 'Likely' : 'Unlikely')}
      <p class="small muted">Payout account: ${esc(settings.payoutAccount)}. If a 1099-K is issued in a parent’s name, the parent reports it as received in error (Schedule 1, lines 8z and 24z), and JR reports the actual income on his return.</p>
    </div>
    <div class="card"><h3>Carrying into next year</h3>
      ${line('Unsold items', b.unsoldCount)}
      ${line('Their cost (deducted when they sell)', money(b.unsoldCost))}
    </div>
    <div class="grid2 no-print">
      <button class="btn" data-action="print">Print</button>
      <button class="btn primary" data-action="csv" data-year="${y}">Download CSV</button>
    </div>
    <button class="btn no-print" data-action="export-all">Download everything (all years)</button>
  </div>`;
}

function viewImport() {
  const d = state.importData;
  let body = `<div class="field"><label for="imp-file">Depop sales file (.csv)</label><input id="imp-file" type="file" accept=".csv,text/csv" data-action-change="import-file" style="padding:14px 16px"></div>`;
  if (d) {
    const opts = (sel) => `<option value="-1">(none)</option>` + d.headers.map((h, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${esc(h)}</option>`).join('');
    body += `<div class="card stack">
      <div class="label">Columns found (fix any that are wrong)</div>
      <div class="grid2 summary">
        ${field('map-date', 'Date', `<select id="map-date" data-map="date">${opts(d.mapping.date)}</select>`)}
        ${field('map-title', 'Item', `<select id="map-title" data-map="title">${opts(d.mapping.title)}</select>`)}
        ${field('map-price', 'Sale price', `<select id="map-price" data-map="price">${opts(d.mapping.price)}</select>`)}
        ${field('map-payout', 'Amount you received', `<select id="map-payout" data-map="payout">${opts(d.mapping.payout)}</select>`)}
      </div>
      <div class="label">Fee columns</div>
      <div class="chips">${d.headers.map((h, i) => `<label class="check" style="min-height:36px;font-size:14px;margin-right:10px"><input type="checkbox" data-fee="${i}" ${d.mapping.fees.includes(i) ? 'checked' : ''}> ${esc(h)}</label>`).join('')}</div>
      <button type="button" class="btn small" data-action="import-remap" style="align-self:flex-start">Re-read with these columns</button>
    </div>`;
    const unsold = state.items.filter((it) => it.status === 'unsold');
    body += `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Item in file</th><th class="amt">Price</th><th class="amt">Received</th><th>Match to</th><th>Closet: paid</th></tr></thead><tbody>
      ${d.rows.map((r, i) => {
        const locked = r.date && isLocked(yearOf(r.date));
        const def = !r.valid || locked || r.duplicateOf ? 'skip' : r.suggestion || 'skip';
        return `<tr>
        <td>${r.date ? fmtDate(r.date, true) : '<span class="flag">no date</span>'}</td>
        <td>${esc(r.title)}<div class="small ${r.duplicateOf ? 'flag' : 'muted'}">${esc(locked ? 'Year is locked' : r.valid ? r.reason : 'Missing date or amount')}</div></td>
        <td class="amt">${r.salePriceCents != null ? money(r.salePriceCents) : ''}</td>
        <td class="amt">${r.payoutCents != null ? money(r.payoutCents) : ''}</td>
        <td><select data-row="${i}" aria-label="Match for ${esc(r.title)}" style="min-height:40px;border-radius:10px;border:1px solid var(--line);background:var(--card-2);color:var(--text);max-width:220px">
          <option value="skip" ${def === 'skip' ? 'selected' : ''}>Skip</option>
          <option value="closet">Closet item</option>
          ${unsold.map((it) => `<option value="${it.id}" ${def === it.id ? 'selected' : ''}>${esc(it.name)}</option>`).join('')}
        </select></td>
        <td><input data-closet-cost="${i}" type="text" inputmode="decimal" placeholder="$0.00" aria-label="Original cost for ${esc(r.title)}" style="width:90px;min-height:40px;border-radius:10px;border:1px solid var(--line);background:var(--card-2);color:var(--text);padding:0 8px"></td>
      </tr>`; }).join('') || '<tr><td colspan="6" class="muted">No rows found in this file.</td></tr>'}
    </tbody></table></div>
    <p class="small muted" style="margin:0">Possible duplicates start on Skip. Each item can be matched once. Closet items need roughly what JR originally paid.</p>
    ${errorBox()}
    <button type="button" class="btn primary save" data-action="import-save">Save matched rows</button>`;
  }
  return `<form class="screen wide" data-form="import" novalidate onsubmit="return false">
    <div class="row">${backBtn('#/admin')}<h1>Upload Depop sales</h1></div>
    <p class="small muted" style="margin:0">Download your sales file from Depop, then choose it here. Nothing is saved until you press Save.</p>
    ${body}
  </form>`;
}

// ---------- actions ----------
function showError(form, msg) {
  const box = form.querySelector('[data-error]');
  if (box) { box.textContent = msg; box.hidden = false; box.scrollIntoView({ block: 'center' }); }
}

async function guard(form, fn) {
  const btn = form.querySelector('button[type="submit"], [data-action="import-save"]');
  if (btn) btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    console.error(err);
    const msg = err && err.code === 'permission-denied'
      ? 'Not allowed. This change may be past the 7-day window or in a locked year.'
      : (err && err.message) || 'Something went wrong. Try again.';
    showError(form, msg);
  } finally {
    if (btn) btn.disabled = false;
  }
}

const SUBMITS = {
  async bought(form, f) {
    const name = f.get('name').trim();
    const cost = parseMoney(f.get('cost'), { required: true });
    const duties = parseMoney(f.get('duties'));
    const date = f.get('date');
    if (!name) return showError(form, 'Add what the item is.');
    if (Number.isNaN(cost)) return showError(form, 'Enter what you paid, like 12.50.');
    if (Number.isNaN(duties)) return showError(form, 'Duties should be a dollar amount, like 3.20.');
    if (!validDate(date)) return showError(form, 'Pick a date.');
    if (isLocked(yearOf(date))) return showError(form, `The ${yearOf(date)} books are locked.`);
    await api.add('items', { name, costCents: cost, dutiesCents: duties || 0, boughtDate: date, status: 'unsold', taxYear: yearOf(date), source: 'manual', needsReview: false, ...meta(true) });
    toast('Saved');
    go('#/home');
  },
  async sold(form, f) {
    const mode = f.get('mode');
    const payout = parseMoney(f.get('payout'), { required: true });
    const date = f.get('date');
    if (Number.isNaN(payout)) return showError(form, 'Enter how much landed in your account, like 38.50.');
    if (!validDate(date)) return showError(form, 'Pick a date.');
    if (isLocked(yearOf(date))) return showError(form, `The ${yearOf(date)} books are locked.`);
    if (mode === 'resale') {
      const id = f.get('itemId');
      const it = id && findDoc('items', id);
      if (!it) return showError(form, 'Pick which item sold.');
      if (it.status !== 'unsold') return showError(form, 'That item is already marked sold.');
      await api.update('items', id, { status: 'sold', soldDate: date, payoutCents: payout, soldBy: state.user.uid, soldAt: api.SERVER_TIME(), taxYear: yearOf(date), updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid });
    } else {
      const name = (f.get('closetName') || '').trim();
      const orig = parseMoney(f.get('originalCost'), { required: true });
      if (!name) return showError(form, 'Add what the item is.');
      if (Number.isNaN(orig)) return showError(form, 'Enter about what you paid for it originally. A guess is fine.');
      const estimated = f.get('estimated') === 'on';
      await api.add('closet', { name, originalCostCents: orig, originalCostEstimated: estimated, payoutCents: payout, soldDate: date, taxYear: yearOf(date), needsReview: estimated && payout > orig, ...meta(true) });
    }
    toast('Saved');
    go('#/home');
  },
  async spent(form, f) {
    const amount = parseMoney(f.get('amount'), { required: true });
    const category = f.get('category');
    const date = f.get('date');
    const note = (f.get('note') || '').trim();
    if (Number.isNaN(amount) || amount <= 0) return showError(form, 'Enter how much you spent, like 8.99.');
    if (!CATEGORIES[category]) return showError(form, 'Pick what it was for.');
    if (!validDate(date)) return showError(form, 'Pick a date.');
    if (isLocked(yearOf(date))) return showError(form, `The ${yearOf(date)} books are locked.`);
    await api.add('expenses', { amountCents: amount, category, note, date, taxYear: yearOf(date), ...meta(true) });
    toast('Saved');
    go('#/home');
  },
  async duties(form, f) {
    const id = form.dataset.id;
    const duties = parseMoney(f.get('duties'), { required: true });
    if (Number.isNaN(duties) || duties <= 0) return showError(form, 'Enter the duties, like 3.20.');
    await api.update('items', id, { dutiesCents: duties, updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid });
    toast('Duties saved');
    go('#/items');
  },
  async edit(form, f) {
    const { col, id, mode } = form.dataset;
    const d = findDoc(col, id);
    if (!d || mode === 'none') return;
    const upd = {};
    const num = (key, label, req = true) => {
      const v = parseMoney(f.get(key), { required: req });
      if (Number.isNaN(v)) throw new Error(`${label} should be a dollar amount.`);
      return v;
    };
    if (col === 'items') {
      if (mode === 'full') {
        upd.name = (f.get('name') || '').trim();
        if (!upd.name) throw new Error('The item needs a name.');
        upd.costCents = num('cost', 'Cost');
        upd.dutiesCents = num('duties', 'Duties', false) || 0;
        upd.boughtDate = f.get('boughtDate');
        if (!validDate(upd.boughtDate)) throw new Error('Pick the date bought.');
      }
      const status = isAdmin() ? f.get('status') : d.status;
      if (isAdmin()) {
        upd.status = status;
        if (status === 'kept' || status === 'disposed') {
          upd.resolvedDate = f.get('resolvedDate') || today();
          if (!validDate(upd.resolvedDate)) throw new Error('Pick the date it was kept or donated.');
        }
        const sp = parseMoney(f.get('salePrice'));
        if (Number.isNaN(sp)) throw new Error('Sale price should be a dollar amount.');
        if (status === 'sold') upd.salePriceCents = sp;
      }
      if (status === 'sold') {
        upd.soldDate = f.get('soldDate');
        if (!validDate(upd.soldDate)) throw new Error('Pick the date sold.');
        upd.payoutCents = num('payout', 'Amount received');
      }
      const merged = { ...d, ...upd };
      upd.taxYear = taxYearOfItem(merged);
      if (status === 'sold' && !d.soldAt) { upd.soldAt = api.SERVER_TIME(); upd.soldBy = d.soldBy || state.user.uid; }
    } else if (col === 'closet') {
      upd.name = (f.get('name') || '').trim();
      if (!upd.name) throw new Error('The item needs a name.');
      upd.originalCostCents = num('originalCost', 'Original cost');
      upd.originalCostEstimated = f.get('estimated') === 'on';
      upd.payoutCents = num('payout', 'Amount received');
      upd.soldDate = f.get('soldDate');
      if (!validDate(upd.soldDate)) throw new Error('Pick the date sold.');
      upd.taxYear = yearOf(upd.soldDate);
    } else {
      upd.amountCents = num('amount', 'Amount');
      upd.category = f.get('category');
      upd.note = (f.get('note') || '').trim();
      upd.date = f.get('date');
      if (!validDate(upd.date)) throw new Error('Pick a date.');
      upd.taxYear = yearOf(upd.date);
    }
    if (isLocked(upd.taxYear)) throw new Error(`The ${upd.taxYear} books are locked.`);
    Object.assign(upd, { updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid });
    await api.update(col, id, upd);
    toast('Changes saved');
    go(isAdmin() ? '#/admin' : '#/home');
  },
  async settings(form, f) {
    const y = Number(form.dataset.year);
    const { settings: base } = settingsFor(y);
    const m = (k, label) => {
      const v = parseMoney(f.get(k), { required: true });
      if (Number.isNaN(v)) throw new Error(`${label} should be a dollar amount.`);
      return v;
    };
    const p = (k, label) => {
      const v = parseFloat(String(f.get(k)).replace('%', ''));
      if (!Number.isFinite(v) || v < 0 || v > 100) throw new Error(`${label} should be a percent between 0 and 100.`);
      return v / 100;
    };
    const s = {
      ...base,
      taxYear: y,
      payoutAccount: (f.get('payoutAccount') || '').trim(),
      claimedAsDependent: f.get('claimedAsDependent') === 'on',
      otherIncome: { wages: m('wages', 'Wages'), interest: m('interest', 'Interest'), other: m('otherInc', 'Other income') },
      federal: { standardDeduction: m('stdDed', 'Standard deduction'), dependentMinimum: m('depMin', 'Dependent minimum'), dependentEarnedAdd: m('depAdd', 'Dependent add'), estimatedPaymentThreshold: m('fedEst', 'Quarterly threshold'), brackets: textToBrackets(f.get('fedBrackets')) },
      selfEmployment: { filingThreshold: m('seThr', 'SE threshold'), netEarningsFactor: p('seFactor', 'Share of profit'), socialSecurityRate: p('ssRate', 'Social Security rate'), medicareRate: p('medRate', 'Medicare rate'), socialSecurityWageBase: m('wageBase', 'Wage base') },
      nj: { filingThreshold: m('njThr', 'NJ threshold'), personalExemption: m('njEx', 'NJ exemption'), estimatedPaymentThreshold: m('njEst', 'NJ estimated threshold'), form1099KThreshold: m('nj1099', 'NJ 1099-K threshold'), brackets: textToBrackets(f.get('njBrackets')) }
    };
    await api.setDocData('settings', String(y), { ...s, updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid });
    toast(`${y} settings saved`);
    go('#/admin');
  }
};

async function importSave(form) {
  const d = state.importData;
  if (!d) return;
  const used = new Set();
  const jobs = [];
  for (const sel of form.querySelectorAll('select[data-row]')) {
    const i = Number(sel.dataset.row);
    const r = d.rows[i];
    const choice = sel.value;
    if (choice === 'skip') continue;
    if (!r.valid) throw new Error(`Row ${i + 1} is missing a date or amount.`);
    if (isLocked(yearOf(r.date))) throw new Error(`Row ${i + 1} is in a locked year.`);
    if (choice === 'closet') {
      const cost = parseMoney(form.querySelector(`[data-closet-cost="${i}"]`).value, { required: true });
      if (Number.isNaN(cost)) throw new Error(`Row ${i + 1} (${r.title}): enter roughly what JR originally paid.`);
      jobs.push(() => api.add('closet', { name: r.title || 'Closet item', originalCostCents: cost, originalCostEstimated: true, payoutCents: r.payoutCents, salePriceCents: r.salePriceCents, soldDate: r.date, taxYear: yearOf(r.date), importKey: r.importKey, source: 'depop', needsReview: r.payoutCents > cost, ...meta(true) }));
    } else {
      if (used.has(choice)) throw new Error('The same item is matched to two rows. Each item can only sell once.');
      used.add(choice);
      jobs.push(() => api.update('items', choice, { status: 'sold', soldDate: r.date, payoutCents: r.payoutCents, salePriceCents: r.salePriceCents, soldBy: state.user.uid, soldAt: api.SERVER_TIME(), taxYear: yearOf(r.date), importKey: r.importKey, source: 'depop', updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid }));
    }
  }
  if (!jobs.length) throw new Error('Nothing is matched yet. Pick an item or "Closet item" for at least one row.');
  for (const j of jobs) await j();
  state.importData = null;
  toast(`Saved ${jobs.length} sale${jobs.length === 1 ? '' : 's'}`);
  go('#/admin');
}

function csvDownload(year) {
  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const dollars = (c) => (c == null ? '' : (c / 100).toFixed(2));
  const rows = [['Type', 'Date', 'Item', 'Paid', 'Duties', 'Date bought', 'Sale price', 'Received', 'Category', 'Note', 'Original cost (closet)', 'Estimated', 'Entered by']];
  for (const a of activity({ year })) {
    const d = findDoc(a.col, a.id) || {};
    rows.push([a.type, a.date, a.col === 'expenses' ? '' : d.name, a.col === 'items' ? dollars(d.costCents) : '', a.col === 'items' ? dollars(d.dutiesCents || 0) : '', a.col === 'items' ? d.boughtDate : '', a.type === 'Sold' || a.col === 'closet' ? dollars(d.salePriceCents) : '', a.type === 'Sold' || a.col === 'closet' ? dollars(d.payoutCents) : '', a.col === 'expenses' ? CATEGORIES[d.category] : '', a.col === 'expenses' ? d.note : '', a.col === 'closet' ? dollars(d.originalCostCents) : '', a.col === 'closet' ? (d.originalCostEstimated ? 'yes' : 'no') : '', a.by]);
    if (a.col === 'expenses') rows[rows.length - 1][3] = dollars(d.amountCents);
  }
  const blob = new Blob([rows.map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `JRs-Resell-${year}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function plainValue(v) {
  // Firestore timestamps become ISO date strings so the file is readable anywhere.
  if (v && typeof v.toDate === 'function') return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(plainValue);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plainValue(x)]));
  return v;
}

function fullExport() {
  const stamp = today();
  const data = {
    app: "JR's Resell",
    format: 1,
    exportedAt: new Date().toISOString(),
    exportedBy: state.user.email,
    note: 'Money amounts are in cents (1250 = $12.50).',
    items: state.items.map(plainValue),
    closet: state.closet.map(plainValue),
    expenses: state.expenses.map(plainValue),
    settings: plainValue(state.settingsDocs)
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `JRs-Resell-everything-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Download started');
}

function armed(btn, label) {
  // Two taps to confirm anything that can't be undone easily.
  if (btn.dataset.armed === '1') return true;
  btn.dataset.armed = '1';
  btn.dataset.label = btn.textContent;
  btn.textContent = label;
  setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = ''; btn.textContent = btn.dataset.label; } }, 4000);
  return false;
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  try {
    if (a === 'signin') {
      state.error = '';
      await api.signIn();
    } else if (a === 'signout') {
      await api.signOut();
      location.hash = '';
    } else if (a === 'sold-mode') {
      const form = el.closest('form');
      form.querySelectorAll('[data-action="sold-mode"]').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
      form.elements.mode.value = el.dataset.mode;
      form.querySelector('[data-section="resale"]').hidden = el.dataset.mode !== 'resale';
      form.querySelector('[data-section="closet"]').hidden = el.dataset.mode !== 'closet';
    } else if (a === 'spent-cat') {
      const form = el.closest('form');
      form.querySelectorAll('[data-action="spent-cat"]').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
      form.elements.category.value = el.dataset.cat;
    } else if (a === 'filter') {
      state.filter = el.dataset.filter;
      render();
    } else if (a === 'resolve') {
      const label = el.dataset.status === 'kept' ? 'Tap again to keep it' : 'Tap again to confirm';
      if (!armed(el, label)) return;
      const d = today();
      await api.update('items', el.dataset.id, { status: el.dataset.status, resolvedDate: d, taxYear: yearOf(d), needsReview: el.dataset.status === 'disposed', updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid });
      toast('Saved');
      go('#/items');
    } else if (a === 'delete') {
      if (!armed(el, 'Tap again to delete')) return;
      await api.remove(el.dataset.col, el.dataset.id);
      toast('Deleted');
      go('#/admin');
    } else if (a === 'reviewed') {
      await api.update(el.dataset.col, el.dataset.id, { needsReview: false, updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid });
      toast('Marked reviewed');
      go('#/admin');
    } else if (a === 'lock') {
      const y = Number(el.dataset.year);
      const locked = isLocked(y);
      if (!armed(el, locked ? 'Tap again to unlock' : 'Tap again to lock')) return;
      const list = locked ? lockedYears().filter((x) => x !== y) : [...lockedYears(), y];
      await api.setDocData('settings', 'app', { ...(state.settingsDocs.app || {}), lockedYears: list, updatedAt: api.SERVER_TIME(), updatedBy: state.user.uid });
      toast(locked ? `${y} unlocked` : `${y} locked`);
    } else if (a === 'print') {
      window.print();
    } else if (a === 'csv') {
      csvDownload(Number(el.dataset.year));
    } else if (a === 'export-all') {
      fullExport();
    } else if (a === 'import-remap') {
      const form = el.closest('form');
      const map = { fees: [] };
      form.querySelectorAll('[data-map]').forEach((s) => { map[s.dataset.map] = Number(s.value); });
      form.querySelectorAll('[data-fee]').forEach((c) => { if (c.checked) map.fees.push(Number(c.dataset.fee)); });
      loadImport(state.importData.text, map);
    } else if (a === 'import-save') {
      const form = el.closest('form');
      await guard(form, () => importSave(form));
    }
  } catch (err) {
    console.error(err);
    if (a === 'signin') {
      state.error = err && err.code === 'auth/popup-closed-by-user' ? '' : 'Sign-in didn’t finish. Try again.';
      render();
    } else {
      toast(err && err.code === 'permission-denied' ? 'Not allowed.' : 'Something went wrong.');
    }
  }
});

document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-action-change]');
  if (!el) return;
  const a = el.dataset.actionChange;
  if (a === 'admin-year' || a === 'report-year' || a === 'settings-year') {
    state.year = Number(el.value);
    render();
  } else if (a === 'import-file') {
    const file = el.files && el.files[0];
    if (!file) return;
    file.text().then((text) => loadImport(text, null));
  }
});

function loadImport(text, mapping) {
  const parsed = rowsFromCsv(text, mapping);
  const rows = suggestMatches(parsed.rows, state.items, state.closet);
  state.importData = { text, headers: parsed.headers, mapping: parsed.mapping, rows };
  render();
}

document.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const handler = SUBMITS[form.dataset.form];
  if (!handler) return;
  const box = form.querySelector('[data-error]');
  if (box) box.hidden = true;
  guard(form, () => handler(form, new FormData(form)));
});

window.addEventListener('hashchange', () => {
  if (route().name !== 'import') state.importData = null;
  render();
});

// ---------- start ----------
function stopListening() {
  state.unsubs.forEach((u) => { try { u(); } catch (_) { /* ignore */ } });
  state.unsubs = [];
}

api.onAuth(async (user) => {
  stopListening();
  state.user = user;
  state.role = null;
  state.items = []; state.closet = []; state.expenses = []; state.settingsDocs = {};
  if (user) {
    state.role = await api.getRole(user.email);
    if (state.role) {
      const onErr = (err) => { console.error(err); toast('Couldn’t load data. Check your connection.'); };
      for (const name of ['items', 'closet', 'expenses']) {
        state.unsubs.push(api.subscribe(name, (rows) => { state[name] = rows; dataChanged(); }, onErr));
      }
      state.unsubs.push(api.subscribe('settings', (rows) => {
        state.settingsDocs = Object.fromEntries(rows.map((r) => [r.id, r]));
        dataChanged();
      }, onErr));
    }
  }
  state.authChecked = true;
  render();
});

