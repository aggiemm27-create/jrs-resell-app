import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, moneyToCents, toIsoDate, guessMapping, rowsFromCsv, suggestMatches } from '../js/depop-import.js';

test('csv parsing handles quotes and commas', () => {
  const rows = parseCsv('a,b\n"Tee, black","$1,200.50"\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['Tee, black', '$1,200.50']]);
});

test('money and dates', () => {
  assert.equal(moneyToCents('$1,200.50'), 120050);
  assert.equal(moneyToCents('(3.00)'), -300);
  assert.equal(moneyToCents(''), null);
  assert.equal(toIsoDate('3/4/2027'), '2027-03-04');
  assert.equal(toIsoDate('2027-03-04 10:00'), '2027-03-04');
});

test('column guessing on a typical export', () => {
  const m = guessMapping(['Date of sale', 'Description', 'Item price', 'Depop fee', 'Payment fee', 'Total']);
  assert.equal(m.date, 0);
  assert.equal(m.title, 1);
  assert.equal(m.price, 2);
  assert.equal(m.payout, 5);
  assert.deepEqual(m.fees, [3, 4]);
});

test('payout falls back to price minus fees', () => {
  const csv = 'Date,Item,Price,Fee\n2027-03-01,Black cargo pants,$40.00,$1.50\n';
  const { rows } = rowsFromCsv(csv);
  assert.equal(rows[0].payoutCents, 3850);
  assert.equal(rows[0].salePriceCents, 4000);
  assert.ok(rows[0].valid);
});

test('matching: suggestion, exact duplicate, and near duplicate', () => {
  const csv = 'Date,Item,Price,Total\n2027-03-01,Black cargo pants y2k,$40.00,$38.50\n2027-03-02,Graphic tee,$22,$22\n';
  const { rows } = rowsFromCsv(csv);
  const items = [
    { id: 'a', name: 'Black cargo pants', status: 'unsold' },
    { id: 'b', name: 'Graphic tee', status: 'sold', soldDate: '2027-03-01', payoutCents: 2200 }
  ];
  const out = suggestMatches(rows, items);
  assert.equal(out[0].suggestion, 'a');
  assert.equal(out[1].duplicateOf, 'b');
  const again = suggestMatches(rows, [{ id: 'c', name: 'x', status: 'sold', importKey: rows[0].importKey }]);
  assert.equal(again[0].duplicateOf, 'c');
});
