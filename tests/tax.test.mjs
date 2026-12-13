import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, mergeSettings } from '../js/settings-defaults.js';
import { taxFromBrackets, businessSummary, closetSummary, computeTaxes, warnings, profitForSeThreshold } from '../js/tax.js';

const S = DEFAULT_SETTINGS;
const item = (o) => ({ id: o.id || Math.random().toString(36).slice(2), name: 'x', costCents: 0, dutiesCents: 0, status: 'unsold', ...o });

test('bracket math', () => {
  assert.equal(taxFromBrackets(0, S.federal.brackets), 0);
  assert.equal(taxFromBrackets(1000000, S.federal.brackets), 100000);          // $10,000 at 10%
  assert.equal(taxFromBrackets(1340000, S.federal.brackets), 124000 + 12000);  // $12,400@10% + $1,000@12%
  assert.equal(taxFromBrackets(1000000, S.nj.brackets), 14000);               // $10,000 at 1.4%
});

test('profit needed for SE tax is $433.14', () => {
  assert.equal(profitForSeThreshold(S), 43314);
});

test('cost counts in the year an item sells, not when bought', () => {
  const items = [
    item({ costCents: 1000, boughtDate: '2026-11-01', status: 'sold', soldDate: '2027-02-01', payoutCents: 3000 }),
    item({ costCents: 2000, boughtDate: '2026-12-01' }) // unsold at end of 2026 and 2027
  ];
  const y26 = businessSummary(2026, { items, expenses: [] });
  assert.equal(y26.cogs, 0);
  assert.equal(y26.netProfit, 0);
  assert.equal(y26.inventory.endingInventory, 3000);
  assert.ok(y26.inventory.balanced);
  const y27 = businessSummary(2027, { items, expenses: [] });
  assert.equal(y27.cogs, 1000);
  assert.equal(y27.netProfit, 2000);
  assert.equal(y27.inventory.beginningInventory, 3000);
  assert.equal(y27.inventory.endingInventory, 2000);
  assert.ok(y27.inventory.balanced);
});

test('duties are part of cost; kept items leave inventory without being deducted; disposed items are deducted', () => {
  const items = [
    item({ costCents: 1000, dutiesCents: 250, boughtDate: '2027-01-05', status: 'sold', soldDate: '2027-03-01', payoutCents: 4000, salePriceCents: 4500 }),
    item({ costCents: 800, boughtDate: '2027-01-05', status: 'kept', resolvedDate: '2027-04-01' }),
    item({ costCents: 600, boughtDate: '2027-01-05', status: 'disposed', resolvedDate: '2027-05-01' })
  ];
  const b = businessSummary(2027, { items, expenses: [{ date: '2027-02-01', amountCents: 500, category: 'shipping' }] });
  assert.equal(b.cogs, 1250 + 600);
  assert.equal(b.fees, 500);
  assert.equal(b.grossSales, 4500);
  assert.equal(b.netProfit, 4000 - 1850 - 500);
  assert.equal(b.inventory.withdrawn, 800);
  assert.ok(b.inventory.balanced);
});

test('closet: losses ignored, gains taxable, no netting between items', () => {
  const c = closetSummary(2027, [
    { soldDate: '2027-01-01', payoutCents: 1500, originalCostCents: 6000 },
    { soldDate: '2027-02-01', payoutCents: 9000, originalCostCents: 5000 }
  ]);
  assert.equal(c.gains, 4000);
  assert.equal(c.gross, 10500);
});

test('small profit: SE tax owed, no federal income tax, no NJ tax', () => {
  const b = { netProfit: 170000, grossSales: 300000, unsoldCount: 0 };
  const t = computeTaxes(b, { gains: 0, gross: 0 }, S);
  // SE: 1700 * .9235 = 1569.95 -> 156995 cents; tax = 156995 * .153 = 24020
  assert.equal(t.seNetEarnings, 156995);
  assert.equal(t.seTax, 24020);
  assert.equal(t.federalIncomeTax, 0);
  assert.equal(t.njTax, 0);
  assert.equal(t.njMustFile, false);
  assert.equal(t.federalMustFile, true);
  assert.equal(t.setAside, 24020);
});

test('under the SE line: nothing owed', () => {
  const t = computeTaxes({ netProfit: 43000 }, { gains: 0, gross: 0 }, S);
  assert.equal(t.seApplies, false);
  assert.equal(t.seTax, 0);
});

test('dependent standard deduction caps at $16,100 and income tax starts above it', () => {
  const t = computeTaxes({ netProfit: 2000000 }, { gains: 0, gross: 0 }, S);
  assert.equal(t.standardDeduction, 1610000);
  assert.ok(t.federalIncomeTax > 0);
});

test('NJ cliff: $10,000 owes nothing; $11,000 is taxed on $10,000 after the exemption', () => {
  const a = computeTaxes({ netProfit: 1000000 }, { gains: 0, gross: 0 }, S);
  assert.equal(a.njTax, 0);
  const b = computeTaxes({ netProfit: 1100000 }, { gains: 0, gross: 0 }, S);
  assert.equal(b.njTax, 14000);
});

test('NJ ignores a business loss; other income still counts', () => {
  const s = mergeSettings({ otherIncome: { wages: 500000, interest: 0, other: 0 } });
  const t = computeTaxes({ netProfit: -20000 }, { gains: 0, gross: 0 }, s);
  assert.equal(t.njGross, 500000);
});

test('warnings fire near the lines', () => {
  const b = { netProfit: 35000, grossSales: 85000, unsoldCount: 3 };
  const c = { gains: 0, gross: 0 };
  const t = computeTaxes(b, c, S);
  const w = warnings(b, c, t, S, new Date('2027-12-01T12:00:00'));
  const keys = w.map((x) => x.key);
  assert.ok(keys.includes('se'));
  assert.ok(keys.includes('1099k'));
  assert.ok(keys.includes('carry'));
  assert.match(w.find((x) => x.key === 'se').text, /\$83\.14 more profit/);
});
