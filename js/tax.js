// Pure calculation functions: no Firebase, no DOM. Money is in integer cents.
// Dates are 'YYYY-MM-DD' strings.

export const yearOf = (date) => (date ? Number(String(date).slice(0, 4)) : null);

const itemCost = (it) => (it.costCents || 0) + (it.dutiesCents || 0);

// Items are resolved when sold, kept (withdrawn for personal use) or disposed.
function resolvedOn(it) {
  if (it.status === 'sold') return it.soldDate || null;
  if (it.status === 'kept' || it.status === 'disposed') return it.resolvedDate || null;
  return null;
}

export function taxFromBrackets(taxableCents, brackets) {
  let remaining = Math.max(0, taxableCents);
  let lower = 0;
  let tax = 0;
  for (const [upper, rate] of brackets) {
    if (remaining <= 0) break;
    const width = upper === null ? remaining : Math.max(0, upper - lower);
    const portion = Math.min(remaining, width);
    tax += portion * rate;
    remaining -= portion;
    if (upper !== null) lower = upper;
  }
  return Math.round(tax);
}

// Business numbers for one year (Schedule C view).
export function businessSummary(year, { items = [], expenses = [] }) {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;

  const sold = items.filter((it) => it.status === 'sold' && yearOf(it.soldDate) === year);
  const disposed = items.filter((it) => it.status === 'disposed' && yearOf(it.resolvedDate) === year);
  const kept = items.filter((it) => it.status === 'kept' && yearOf(it.resolvedDate) === year);

  const payouts = sold.reduce((s, it) => s + (it.payoutCents || 0), 0);
  const grossSales = sold.reduce((s, it) => s + (it.salePriceCents ?? it.payoutCents ?? 0), 0);
  const fees = sold.reduce((s, it) => s + (it.salePriceCents != null ? it.salePriceCents - (it.payoutCents || 0) : 0), 0);

  const costOfSold = sold.reduce((s, it) => s + itemCost(it), 0);
  const costOfDisposed = disposed.reduce((s, it) => s + itemCost(it), 0);
  const cogs = costOfSold + costOfDisposed;

  const yearExpenses = expenses.filter((e) => yearOf(e.date) === year);
  const expenseByCategory = {};
  for (const e of yearExpenses) {
    expenseByCategory[e.category || 'other'] = (expenseByCategory[e.category || 'other'] || 0) + (e.amountCents || 0);
  }
  const expensesTotal = yearExpenses.reduce((s, e) => s + (e.amountCents || 0), 0);

  // Inventory roll-forward (Schedule C Part III).
  const openAt = (it, dateExclusive) => {
    const r = resolvedOn(it);
    return it.boughtDate && it.boughtDate < dateExclusive && (!r || r >= dateExclusive);
  };
  const beginningInventory = items.filter((it) => openAt(it, start)).reduce((s, it) => s + itemCost(it), 0);
  const purchases = items.filter((it) => yearOf(it.boughtDate) === year).reduce((s, it) => s + itemCost(it), 0);
  const withdrawn = kept.reduce((s, it) => s + itemCost(it), 0);
  const nextDay = `${year + 1}-01-01`;
  const endingInventory = items.filter((it) => openAt(it, nextDay)).reduce((s, it) => s + itemCost(it), 0);
  const cogsCheck = beginningInventory + purchases - withdrawn - endingInventory;

  const netProfit = payouts - cogs - expensesTotal;
  const unsoldItems = items.filter((it) => it.status === 'unsold' && it.boughtDate && it.boughtDate <= end);

  return {
    year,
    soldCount: sold.length,
    payouts,
    grossSales,
    fees,
    cogs,
    expensesTotal,
    expenseByCategory,
    netProfit,
    inventory: { beginningInventory, purchases, withdrawn, endingInventory, cogsCheck, balanced: cogsCheck === cogs },
    unsoldCount: unsoldItems.length,
    unsoldCost: unsoldItems.reduce((s, it) => s + itemCost(it), 0)
  };
}

// Closet (personal-use) sales: a gain is a capital gain; a loss counts as nothing.
// A loss on one item never offsets a gain on another.
export function closetSummary(year, closet = []) {
  const rows = closet.filter((c) => yearOf(c.soldDate) === year);
  const gross = rows.reduce((s, c) => s + (c.payoutCents || 0), 0);
  const gains = rows.reduce((s, c) => s + Math.max(0, (c.payoutCents || 0) - (c.originalCostCents || 0)), 0);
  return { count: rows.length, gross, gains, gainRows: rows.filter((c) => (c.payoutCents || 0) > (c.originalCostCents || 0)) };
}

export function computeTaxes(business, closet, settings) {
  const s = settings;
  const other = s.otherIncome || {};
  const wages = other.wages || 0;
  const interest = other.interest || 0;
  const otherIncome = other.other || 0;

  // Self-employment tax (Schedule SE).
  const profit = business.netProfit;
  const seNetEarnings = profit > 0 ? Math.round(profit * s.selfEmployment.netEarningsFactor) : 0;
  const seApplies = seNetEarnings >= s.selfEmployment.filingThreshold;
  let seTax = 0;
  if (seApplies) {
    const ssBase = Math.max(0, Math.min(seNetEarnings, s.selfEmployment.socialSecurityWageBase - wages));
    seTax = Math.round(ssBase * s.selfEmployment.socialSecurityRate + seNetEarnings * s.selfEmployment.medicareRate);
  }
  const halfSeDeduction = Math.round(seTax / 2);

  // Federal income tax.
  const earnedIncome = wages + profit - halfSeDeduction;
  const fullStd = s.federal.standardDeduction;
  const standardDeduction = s.claimedAsDependent
    ? Math.min(fullStd, Math.max(s.federal.dependentMinimum, earnedIncome + s.federal.dependentEarnedAdd))
    : fullStd;
  const agi = profit + wages + interest + otherIncome + closet.gains - halfSeDeduction;
  const federalTaxable = Math.max(0, agi - standardDeduction);
  const federalIncomeTax = taxFromBrackets(federalTaxable, s.federal.brackets);
  const federalTotal = federalIncomeTax + seTax;

  // New Jersey: no tax at all at or under the threshold; above it, the whole
  // amount (less the exemption) is taxed. A net business loss counts as zero.
  const njGross = Math.max(0, profit) + wages + interest + otherIncome + closet.gains;
  const njMustFile = njGross > s.nj.filingThreshold;
  const njTaxable = njMustFile ? Math.max(0, njGross - s.nj.personalExemption) : 0;
  const njTax = njMustFile ? taxFromBrackets(njTaxable, s.nj.brackets) : 0;

  return {
    seNetEarnings,
    seApplies,
    seTax,
    halfSeDeduction,
    earnedIncome,
    standardDeduction,
    agi,
    federalTaxable,
    federalIncomeTax,
    federalTotal,
    federalMustFile: seApplies || earnedIncome > fullStd,
    federalEstimatedPayments: federalTotal >= s.federal.estimatedPaymentThreshold,
    njGross,
    njMustFile,
    njTaxable,
    njTax,
    njEstimatedPayments: njTax > s.nj.estimatedPaymentThreshold,
    setAside: federalTotal + njTax
  };
}

// Profit at which net earnings from self-employment reach the $400 line.
export function profitForSeThreshold(settings) {
  return Math.ceil(settings.selfEmployment.filingThreshold / settings.selfEmployment.netEarningsFactor);
}

export function warnings(business, closet, taxes, settings, today = new Date()) {
  const out = [];
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const seLine = profitForSeThreshold(settings);

  if (taxes.seApplies) {
    out.push({ level: 'alert', key: 'se', text: 'You made enough profit to owe self-employment tax. You’ll need to file a tax return.' });
  } else if (business.netProfit > 0 && seLine - business.netProfit <= 10000) {
    out.push({ level: 'warn', key: 'se', text: `${money(seLine - business.netProfit)} more profit and you’ll need to file a tax return.` });
  }

  const depopGross = business.grossSales + closet.gross;
  if (depopGross >= settings.nj.form1099KThreshold) {
    out.push({ level: 'info', key: '1099k', text: 'Gross sales passed $1,000. Expect a Form 1099-K from Depop in January.' });
  } else if (depopGross >= settings.nj.form1099KThreshold - 20000) {
    out.push({ level: 'warn', key: '1099k', text: `Gross sales are ${money(depopGross)}. At $1,000, expect a Form 1099-K.` });
  }

  if (taxes.njMustFile) {
    out.push({ level: 'alert', key: 'nj', text: 'Income is over NJ’s $10,000 line. A NJ return and NJ tax are due.' });
  } else if (taxes.njGross >= settings.nj.filingThreshold - 150000) {
    out.push({ level: 'warn', key: 'nj', text: `NJ income is ${money(taxes.njGross)}. Over $10,000, NJ tax starts.` });
  }

  if (taxes.federalEstimatedPayments) {
    out.push({ level: 'alert', key: 'fedest', text: 'Federal tax for the year is $1,000 or more. Quarterly estimated payments may be due.' });
  } else if (taxes.federalTotal >= settings.federal.estimatedPaymentThreshold - 20000) {
    out.push({ level: 'warn', key: 'fedest', text: 'Federal tax is getting close to $1,000, when quarterly payments start.' });
  }
  if (taxes.njEstimatedPayments) {
    out.push({ level: 'alert', key: 'njest', text: 'NJ tax for the year is over $400. NJ estimated payments may be due.' });
  }

  const month = today.getMonth() + 1;
  if ((month === 11 || month === 12) && business.unsoldCount > 0) {
    out.push({ level: 'info', key: 'carry', text: `${business.unsoldCount} unsold items carry into next year. Their cost counts when they sell.` });
  }
  return out;
}
