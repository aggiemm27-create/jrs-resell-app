// Default tax settings. All money is in cents. Rates are decimals.
// These are the 2026 figures (verified Dec 2026). The admin can edit every
// value in Tax settings, and save a copy for a new year when figures change.

export const DEFAULT_SETTINGS = {
  taxYear: 2026,
  claimedAsDependent: true,

  federal: {
    standardDeduction: 1610000,      // $16,100 single (Rev. Proc. 2025-32)
    dependentMinimum: 135000,        // $1,350
    dependentEarnedAdd: 45000,       // earned income + $450
    // [upper limit of bracket in cents (null = no limit), rate]
    brackets: [
      [1240000, 0.10],
      [5040000, 0.12],
      [10570000, 0.22],
      [20177500, 0.24],
      [25622500, 0.32],
      [64060000, 0.35],
      [null, 0.37]
    ],
    estimatedPaymentThreshold: 100000 // owe $1,000+ for the year -> quarterly payments
  },

  selfEmployment: {
    netEarningsFactor: 0.9235,
    filingThreshold: 40000,           // $400 of net earnings from self-employment
    socialSecurityRate: 0.124,
    medicareRate: 0.029,
    socialSecurityWageBase: 18450000  // $184,500 (SSA, 2026)
  },

  nj: {
    filingThreshold: 1000000,         // $10,000 gross income (N.J.S.A. 54A:2-4)
    personalExemption: 100000,        // $1,000
    brackets: [
      [2000000, 0.014],
      [3500000, 0.0175],
      [4000000, 0.035],
      [7500000, 0.05525],
      [50000000, 0.0637],
      [100000000, 0.0897],
      [null, 0.1075]
    ],
    estimatedPaymentThreshold: 40000, // $400 of NJ tax (confirm with NJ-1040-ES)
    form1099KThreshold: 100000        // NJ 1099-K reporting at $1,000
  },

  federal1099K: { amount: 2000000, transactions: 200 },

  otherIncome: { wages: 0, interest: 0, other: 0 },
  payoutAccount: 'Joint (JR and Mark)'
};

export function mergeSettings(saved) {
  // Fill any missing keys from the defaults so older saved settings keep working.
  const out = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!saved) return out;
  for (const key of Object.keys(saved)) {
    const v = saved[key];
    if (v && typeof v === 'object' && !Array.isArray(v) && out[key] && typeof out[key] === 'object') {
      out[key] = { ...out[key], ...v };
    } else {
      out[key] = v;
    }
  }
  return out;
}
