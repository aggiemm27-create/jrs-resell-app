// In-memory stand-in for Firebase, used only for local testing
// (index.html?mock on localhost). It mirrors the security rules' main limits
// so the app's handling of a refused change can be tested too.
const params = new URLSearchParams(location.search);
const role = params.get('role') || 'admin';
const users = {
  admin: { uid: 'u-mark', email: 'mark@example.com', name: 'Mark Ward' },
  seller: { uid: 'u-jr', email: 'jr@example.com', name: 'JR Ward' }
};

const db = { items: new Map(), closet: new Map(), expenses: new Map(), settings: new Map() };
const listeners = { items: [], closet: [], expenses: [], settings: [] };
let authCb = null;
let current = params.has('signedout') ? null : users[role] || users.admin;
let nextId = 1;

export const SERVER_TIME = () => new Date();

function emit(name) {
  const rows = [...db[name].entries()].map(([id, d]) => ({ id, ...d }));
  listeners[name].forEach((cb) => cb(rows));
}

function seed() {
  const daysAgo = (n) => new Date(Date.now() - n * 86400000);
  const y = new Date().getFullYear();
  const mk = (col, data) => { db[col].set(`s${nextId++}`, data); };
  const jr = { createdBy: 'u-jr', createdByName: 'JR Ward' };
  mk('items', { name: 'Black cargo pants', costCents: 1200, dutiesCents: 220, boughtDate: `${y}-02-20`, status: 'sold', soldDate: `${y}-03-03`, payoutCents: 3850, salePriceCents: 4200, soldBy: 'u-jr', soldAt: daysAgo(20), taxYear: y, source: 'depop', ...jr, createdAt: daysAgo(30) });
  mk('items', { name: 'Graphic tee', costCents: 940, dutiesCents: 0, boughtDate: `${y}-03-01`, status: 'unsold', taxYear: y, ...jr, createdAt: daysAgo(2) });
  mk('items', { name: 'Vintage windbreaker', costCents: 1800, dutiesCents: 0, boughtDate: `${y}-03-05`, status: 'unsold', taxYear: y, ...jr, createdAt: daysAgo(12) });
  mk('closet', { name: 'Old hoodie', originalCostCents: 4500, originalCostEstimated: true, payoutCents: 1500, soldDate: `${y}-03-02`, taxYear: y, needsReview: false, ...jr, createdAt: daysAgo(1) });
  mk('expenses', { amountCents: 899, category: 'shipping', note: 'Poly mailers', date: `${y}-02-25`, taxYear: y, ...jr, createdAt: daysAgo(9) });
}
if (params.has('seed')) seed();

function allowed(name, op, before, after) {
  if (role === 'admin') return true;
  if (name === 'settings') return false;
  if (op === 'delete') return false;
  if (op === 'create') return after.createdBy === current.uid;
  const fresh = before.createdBy === current.uid && Date.now() - new Date(before.createdAt).getTime() < 7 * 86400000;
  if (fresh) return true;
  const keys = Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
  const only = (list) => keys.every((k) => list.includes(k));
  if (name === 'items') {
    if (before.status === 'unsold' && after.status === 'sold' && only(['status', 'soldDate', 'payoutCents', 'soldBy', 'soldAt', 'taxYear', 'updatedAt', 'updatedBy'])) return true;
    if (before.status === 'unsold' && ['kept', 'disposed'].includes(after.status) && only(['status', 'resolvedDate', 'taxYear', 'needsReview', 'updatedAt', 'updatedBy'])) return true;
    if (before.status === 'unsold' && !before.dutiesCents && only(['dutiesCents', 'updatedAt', 'updatedBy'])) return true;
    if (before.status === 'sold' && before.soldBy === current.uid && Date.now() - new Date(before.soldAt).getTime() < 7 * 86400000 && only(['soldDate', 'payoutCents', 'taxYear', 'updatedAt', 'updatedBy'])) return true;
  }
  return false;
}
const denied = () => Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });

export function onAuth(cb) { authCb = cb; setTimeout(() => cb(current), 0); return () => {}; }
export async function signIn() { current = users[role] || users.admin; authCb && authCb(current); }
export async function signOut() { current = null; authCb && authCb(null); }
export async function getRole(email) {
  if (params.get('role') === 'none') return null;
  return email === users.admin.email ? 'admin' : email === users.seller.email ? 'seller' : null;
}
export function subscribe(name, cb) {
  listeners[name].push(cb);
  setTimeout(() => emit(name), 0);
  return () => { listeners[name] = listeners[name].filter((x) => x !== cb); };
}
export async function add(name, data) {
  if (!allowed(name, 'create', null, data)) throw denied();
  const id = `m${nextId++}`;
  db[name].set(id, { ...data });
  emit(name);
  return { id };
}
export async function update(name, id, data) {
  const before = db[name].get(id);
  const after = { ...before, ...data };
  if (!allowed(name, 'update', before, after)) throw denied();
  db[name].set(id, after);
  emit(name);
}
export async function remove(name, id) {
  if (!allowed(name, 'delete', db[name].get(id), null)) throw denied();
  db[name].delete(id);
  emit(name);
}
export async function getDocData(name, id) { return db[name].get(id) || null; }
export async function setDocData(name, id, data) {
  if (!allowed(name, 'set', db[name].get(id) || {}, data)) throw denied();
  db[name].set(id, { ...data });
  emit(name);
}
