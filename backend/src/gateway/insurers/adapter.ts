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
  contactEmail: string;
  acceptReferrals: boolean;
  referralHours: number;
  /** Insurer quote API (API pricing only). Called from the backend, never from WorkHub24. */
  quoteApiUrl: string;
  /** The partner's commission as a percentage of the net premium, before the policy fee and taxes (management dashboard). */
  partnerCommissionPct?: number;
  /** Kept for policy documents; not shown on plan tiles. */
  excess: Record<PlanCode, number>;
  /** "What's covered": 3-5 short lines per plan, shown on plan tiles. */
  coverage: Record<PlanCode, string[]>;
  /** Key exclusions per plan; an empty list hides the tile's exclusions dropdown. */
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
  coverage: string[];
  exclusions: string[];
  pricingVersion: string;
  pricingMethod: PricingMethod;
}

/** A priced quote as the plan tiles get it: no excess (the excess stays on the stored quote for documents). */
export type PricedQuote = Omit<QuoteBreakdown, 'excess'>;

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

/** A policy change reported by an insurer's API (renewal, endorsement or cancellation). */
export interface InsurerPolicyUpdate {
  change: 'Renewal' | 'Endorsement' | 'Cancellation';
  startDate?: string;
  endDate?: string;
  premium?: number;
  note: string;
  documentUrl?: string;
}

export interface InsurerAdapter {
  price(input: RatingInput): Promise<QuoteBreakdown>;
  bind(request: BindRequest): Promise<BindResult>;
  /**
   * API insurers: the latest change to an issued policy from the insurer's API (null = no change).
   * Not built yet. Portal insurers update policies on the gateway's "Update policy" screen instead.
   */
  updatePolicy(policyNo: string): Promise<InsurerPolicyUpdate | null>;
}

export type { AddOnCode, PlanCode };
