/** Workbook-facing motor rating types and the single UI-to-workbook category mapping. */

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
  make?: string;
  model?: string;
  requestRef?: string;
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

/** Design labels from the wizard translated to the category names in insurer workbooks. */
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
