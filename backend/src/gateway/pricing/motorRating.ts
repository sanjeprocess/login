/**
 * Motor rating used by the MacroAdapter. It applies the rate tables of
 * docs/pricing/Insurer_A_Motor_Pricing.xlsx in code (the workbook macro is not executed).
 * Pure functions only: no I/O, so the same code prices quotes, test runs and unit tests.
 */

export type RatingCategory = 'Private Car' | 'Dual Purpose / Van' | 'Motorcycle' | 'Three Wheeler' | 'Lorry / Commercial';
export type PlanCode = 'COMP' | 'TPFT' | 'TP';
export type AddOnCode = 'SRCC' | 'TERR' | 'FLOOD' | 'PA' | 'WIND' | 'TOW';
export type PolicyType = 'Individual' | 'Corporate';
export type Usage = 'Private' | 'Business';

export const PLAN_NAMES: Record<PlanCode, string> = {
  COMP: 'Comprehensive',
  TPFT: 'Third Party Fire & Theft',
  TP: 'Third Party'
};

export const ADD_ON_NAMES: Record<AddOnCode, string> = {
  SRCC: 'SRCC',
  TERR: 'Terrorism',
  FLOOD: 'Flood',
  PA: 'Personal Accident',
  WIND: 'Windscreen',
  TOW: 'Towing'
};

export const ADD_ON_CODES = Object.keys(ADD_ON_NAMES) as AddOnCode[];

export interface CategoryRates {
  /** Comprehensive rate, percent of vehicle value. */
  compPct: number;
  /** Third party fire and theft rate, percent of vehicle value (plus the TP premium). */
  tpftPct: number;
  /** Third party premium, LKR. */
  tpPremium: number;
  /** Comprehensive minimum premium before add-ons, LKR. */
  minComp: number;
}

export interface MotorRates {
  categories: Record<RatingCategory, CategoryRates>;
  /** Add-ons, Comprehensive only: percent of value, or a flat LKR amount. */
  addOns: Record<AddOnCode, { pctOfValue?: number; flat?: number }>;
  policyFee: number;
}

export const BASE_MOTOR_RATES: MotorRates = {
  categories: {
    'Private Car': { compPct: 2.5, tpftPct: 1.0, tpPremium: 2500, minComp: 15000 },
    'Dual Purpose / Van': { compPct: 2.75, tpftPct: 1.1, tpPremium: 3000, minComp: 18000 },
    Motorcycle: { compPct: 3.5, tpftPct: 1.5, tpPremium: 1200, minComp: 5000 },
    'Three Wheeler': { compPct: 4.0, tpftPct: 1.6, tpPremium: 1800, minComp: 8000 },
    'Lorry / Commercial': { compPct: 3.0, tpftPct: 1.2, tpPremium: 5000, minComp: 25000 }
  },
  addOns: {
    SRCC: { pctOfValue: 0.05 },
    TERR: { pctOfValue: 0.025 },
    FLOOD: { pctOfValue: 0.1 },
    PA: { flat: 1500 },
    WIND: { flat: 1000 },
    TOW: { flat: 500 }
  },
  policyFee: 500
};

/** Rates of another insurer: comprehensive rates moved by `compPoints` percentage points, own policy fee. */
export function adjustRates(base: MotorRates, change: { compPoints?: number; policyFee?: number }): MotorRates {
  const categories = Object.fromEntries(
    Object.entries(base.categories).map(([name, rates]) => [name, { ...rates, compPct: round(rates.compPct + (change.compPoints ?? 0), 4) }])
  ) as Record<RatingCategory, CategoryRates>;
  return { ...base, categories, policyFee: change.policyFee ?? base.policyFee };
}

export const TAX = { vat: 0.18, sscl: 0.025, roadSafetyLevy: 0.01 } as const;
export const LOADINGS = { commercialUse: 0.15, youngDriver: 0.1 } as const;
export const REFERRAL_LIMITS = { maxVehicleAge: 15, minDriverAge: 25, maxClaims: 2, maxValue: 30_000_000 } as const;

export interface RatingInput {
  category: RatingCategory;
  plan: PlanCode;
  policyType: PolicyType;
  usage: Usage;
  yearOfManufacture: number;
  vehicleValue: number;
  driverAge: number;
  claimsLast3Years: number;
  addOns: AddOnCode[];
  /** Quote date, YYYY-MM-DD (Sri Lanka). */
  quoteDate: string;
}

export interface RatingResult {
  plan: PlanCode;
  base: number;
  loadings: { commercialUse: number; vehicleAge: number; youngDriver: number; claims: number };
  minimumTopUp: number;
  addOns: { code: AddOnCode; name: string; amount: number; withTaxes: number }[];
  addOnTotal: number;
  net: number;
  policyFee: number;
  vat: number;
  sscl: number;
  roadSafetyLevy: number;
  taxes: number;
  final: number;
  /** Net price of every add-on for this vehicle (Comprehensive only; empty otherwise). */
  addOnPrices: { code: AddOnCode; name: string; amount: number; withTaxes: number }[];
  referral: { refer: boolean; reasons: string[] };
  vehicleAge: number;
  /** End of the quote day, Sri Lanka time. */
  validUntil: string;
}

export function round(value: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round((value + Number.EPSILON) * f) / f;
}

export function vehicleAgeLoading(age: number): number {
  if (age <= 5) return 0;
  if (age <= 10) return 0.05;
  if (age <= 15) return 0.1;
  return 0.2;
}

export function claimsLoading(claims: number): number {
  if (claims <= 0) return -0.1;
  if (claims === 1) return 0;
  return 0.15;
}

export function referralReasons(input: Pick<RatingInput, 'yearOfManufacture' | 'quoteDate' | 'policyType' | 'driverAge' | 'claimsLast3Years' | 'vehicleValue'>): string[] {
  const reasons: string[] = [];
  const age = Number(input.quoteDate.slice(0, 4)) - input.yearOfManufacture;
  if (age > REFERRAL_LIMITS.maxVehicleAge) reasons.push(`Vehicle is ${age} years old (over ${REFERRAL_LIMITS.maxVehicleAge})`);
  if (input.policyType === 'Individual' && input.driverAge < REFERRAL_LIMITS.minDriverAge) reasons.push(`Main driver is ${input.driverAge} (under ${REFERRAL_LIMITS.minDriverAge})`);
  if (input.claimsLast3Years >= REFERRAL_LIMITS.maxClaims) reasons.push(`${input.claimsLast3Years} claims in the last 3 years`);
  if (input.vehicleValue > REFERRAL_LIMITS.maxValue) reasons.push('Vehicle value is over LKR 30,000,000');
  return reasons;
}

function addOnAmount(code: AddOnCode, rates: MotorRates, value: number): number {
  const rule = rates.addOns[code];
  return round(rule.flat ?? (value * (rule.pctOfValue ?? 0)) / 100);
}

/** What an add-on adds to the final premium once VAT, SSCL and the road safety levy are on it. */
function withTaxes(amount: number): number {
  return round(amount * (1 + TAX.vat + TAX.sscl + TAX.roadSafetyLevy));
}

export function rateMotor(input: RatingInput, rates: MotorRates): RatingResult {
  const cat = rates.categories[input.category];
  if (!cat) throw new Error(`No rates for vehicle category "${input.category}".`);
  const value = input.vehicleValue;
  const vehicleAge = Math.max(0, Number(input.quoteDate.slice(0, 4)) - input.yearOfManufacture);

  const base = input.plan === 'COMP'
    ? round((value * cat.compPct) / 100)
    : input.plan === 'TPFT'
      ? round((value * cat.tpftPct) / 100 + cat.tpPremium)
      : cat.tpPremium;

  const isTP = input.plan === 'TP';
  const loadings = {
    commercialUse: input.usage === 'Business' ? round(base * LOADINGS.commercialUse) : 0,
    vehicleAge: isTP ? 0 : round(base * vehicleAgeLoading(vehicleAge)),
    youngDriver: input.policyType === 'Individual' && input.driverAge < 25 ? round(base * LOADINGS.youngDriver) : 0,
    claims: isTP ? 0 : round(base * claimsLoading(input.claimsLast3Years))
  };
  let net = round(base + loadings.commercialUse + loadings.vehicleAge + loadings.youngDriver + loadings.claims);

  let minimumTopUp = 0;
  if (input.plan === 'COMP' && net < cat.minComp) {
    minimumTopUp = round(cat.minComp - net);
    net = cat.minComp;
  }

  const addOnPrices = input.plan === 'COMP'
    ? (Object.keys(rates.addOns) as AddOnCode[]).map((code) => {
        const amount = addOnAmount(code, rates, value);
        return { code, name: ADD_ON_NAMES[code], amount, withTaxes: withTaxes(amount) };
      })
    : [];
  const wanted = new Set(input.addOns);
  const addOns = addOnPrices.filter((a) => wanted.has(a.code));
  const addOnTotal = round(addOns.reduce((sum, a) => sum + a.amount, 0));
  net = round(net + addOnTotal);

  const policyFee = rates.policyFee;
  const vat = round((net + policyFee) * TAX.vat);
  const sscl = round((net + policyFee) * TAX.sscl);
  const roadSafetyLevy = round(net * TAX.roadSafetyLevy);
  const taxes = round(vat + sscl + roadSafetyLevy);
  const final = Math.round(net + policyFee + taxes);

  const reasons = referralReasons(input);
  return {
    plan: input.plan,
    base,
    loadings,
    minimumTopUp,
    addOns,
    addOnTotal,
    net,
    policyFee,
    vat,
    sscl,
    roadSafetyLevy,
    taxes,
    final,
    addOnPrices,
    referral: { refer: reasons.length > 0, reasons },
    vehicleAge,
    validUntil: `${input.quoteDate}T23:59:59+05:30`
  };
}

/** The design's vehicle categories (wizard step 4) mapped to the rating categories. */
export const DESIGN_CATEGORIES: Record<string, RatingCategory> = {
  'Motor car': 'Private Car',
  'SUV / Jeep': 'Private Car',
  'Dual purpose (van / cab)': 'Dual Purpose / Van',
  Motorcycle: 'Motorcycle',
  'Three-wheeler': 'Three Wheeler',
  Lorry: 'Lorry / Commercial'
};

/** Today's date in Sri Lanka (UTC+05:30), YYYY-MM-DD. */
export function sriLankaDate(now = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}
