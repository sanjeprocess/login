import type { AddOnCode, PlanCode, RatingInput, RatingResult } from '../pricing/motorRating.js';

export type PricingMethod = 'API' | 'Macro';
export type BindingMethod = 'API' | 'Portal';

export interface InsurerConfig {
  code: string;
  name: string;
  active: boolean;
  products: string;
  pricingMethod: PricingMethod;
  bindingMethod: BindingMethod;
  pricingVersion: string;
  rates: { compPoints: number; policyFee: number };
  acceptReferrals: boolean;
  referralHours: number;
  /** Insurer quote API (API pricing only). Called from the backend, never from WorkHub24. */
  quoteApiUrl: string;
  excess: Record<PlanCode, number>;
  exclusions: Record<PlanCode, string[]>;
}

/** One insurer's price for one plan. */
export interface QuoteBreakdown extends RatingResult {
  insurerCode: string;
  insurerName: string;
  planName: string;
  /** Vehicle value for Comprehensive and TPFT; null for Third Party (liability only). */
  sumInsured: number | null;
  excess: number;
  exclusions: string[];
  pricingVersion: string;
  pricingMethod: PricingMethod;
}

export interface BindRequest {
  requestNo: string;
  insurerCode: string;
  coverStart: string;
  quote: QuoteBreakdown;
}

export interface BindResult {
  /** Portal: the insurer approves on the gateway's binding screen; API: bound by the insurer's API. */
  method: BindingMethod;
  status: 'awaiting_portal' | 'bound';
  reference?: string;
}

export interface InsurerAdapter {
  price(input: RatingInput): Promise<QuoteBreakdown>;
  bind(request: BindRequest): Promise<BindResult>;
}

export type { AddOnCode, PlanCode };
