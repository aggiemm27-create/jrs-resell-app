// Reads a sales export file (CSV) and suggests a match for each row.
// Depop's column names may change, so columns are detected by keyword and the
// admin can correct the mapping before anything is saved.

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export function moneyToCents(value) {
  if (value == null) return null;
  const str = String(value).trim();
  if (str === '') return null;
  const negative = /^\(.*\)$/.test(str) || str.includes('-');
  const cleaned = str.replace(/[^0-9.]/g, '');
  if (cleaned === '' || cleaned === '.') return null;
  const cents = Math.round(parseFloat(cleaned) * 100);
  return negative ? -cents : cents;
}

export function toIsoDate(value) {
  const str = String(value || '').trim();
  let m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); // US month/day/year
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  const d = new Date(str);
  if (!isNaN(d)) return d.toISOString().slice(0, 10);
  return null;
}

// Guess which column holds what. Returns column indexes (or -1).
export function guessMapping(headers) {
  const h = headers.map((x) => String(x).toLowerCase().trim());
  const find = (test) => h.findIndex(test);
  const date = find((x) => /date/.test(x) && !/ship/.test(x));
  const title = find((x) => /(description|title|item name|item|product|listing)/.test(x) && !/(price|fee|cost|id)/.test(x));
  const price = find((x) => /(item price|sale price|price|subtotal)/.test(x) && !/(fee|ship|postage)/.test(x));
  const payout = find((x) => /(net|earnings|payout|you received|you earned|total)/.test(x) && !/(fee|ship)/.test(x));
  const fees = h.map((x, i) => (/fee/.test(x) ? i : -1)).filter((i) => i >= 0);
  return { date, title, price, payout, fees };
}

function simpleHash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function rowsFromCsv(text, mapping) {
  const all = parseCsv(text);
  if (all.length < 2) return { headers: all[0] || [], rows: [], mapping: mapping || guessMapping(all[0] || []) };
  const headers = all[0];
  const map = mapping || guessMapping(headers);
  const rows = all.slice(1).map((cells, index) => {
    const get = (i) => (i >= 0 && i < cells.length ? cells[i] : '');
    const salePriceCents = moneyToCents(get(map.price));
    const feeCents = (map.fees || []).reduce((s, i) => s + Math.abs(moneyToCents(get(i)) || 0), 0);
    let payoutCents = map.payout >= 0 ? moneyToCents(get(map.payout)) : null;
    if (payoutCents == null && salePriceCents != null) payoutCents = salePriceCents - feeCents;
    const date = toIsoDate(get(map.date));
    const title = String(get(map.title)).trim();
    return {
      index,
      date,
      title,
      salePriceCents,
      payoutCents,
      feeCents,
      importKey: simpleHash(`${date}|${title}|${salePriceCents}|${payoutCents}`),
      valid: !!date && payoutCents != null
    };
  });
  return { headers, rows, mapping: map };
}

const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1);

function similarity(a, b) {
  const wa = new Set(words(a));
  const wb = new Set(words(b));
  if (!wa.size || !wb.size) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return common / Math.max(wa.size, wb.size);
}

// For each row: is it already recorded (duplicate), and which unsold item is the best guess?
export function suggestMatches(rows, items, closet = []) {
  return rows.map((row) => {
    const exact = items.find((it) => it.importKey && it.importKey === row.importKey)
      || closet.find((c) => c.importKey && c.importKey === row.importKey);
    if (exact) return { ...row, duplicateOf: exact.id, suggestion: null, reason: 'Already imported' };

    const sameSale = items.find((it) => it.status === 'sold'
      && it.payoutCents === row.payoutCents
      && it.soldDate && row.date
      && Math.abs(new Date(it.soldDate) - new Date(row.date)) <= 3 * 86400000);
    if (sameSale) return { ...row, duplicateOf: sameSale.id, suggestion: null, reason: 'Possible duplicate of a sale JR logged' };

    const candidates = items
      .filter((it) => it.status === 'unsold')
      .map((it) => ({ id: it.id, score: similarity(it.name, row.title) }))
      .filter((c) => c.score > 0)
      .sort((a, b) => b.score - a.score);
    return { ...row, duplicateOf: null, suggestion: candidates[0] ? candidates[0].id : null, reason: candidates[0] ? 'Best name match' : 'No match found' };
  });
}
