import { PLAN_NAMES, rateMotor, type MotorRates, type RatingInput } from '../pricing/motorRating.js';
import type { BindRequest, BindResult, InsurerAdapter, InsurerConfig, QuoteBreakdown } from './adapter.js';

/** Macro pricing: the insurer's rating workbook applied in code with that insurer's live rates. */
export class MacroAdapter implements InsurerAdapter {
  constructor(
    private readonly insurer: InsurerConfig,
    private readonly rates: MotorRates,
    private readonly version: string
  ) {}

  async price(input: RatingInput): Promise<QuoteBreakdown> {
    const result = rateMotor(input, this.rates);
    return {
      ...result,
      insurerCode: this.insurer.code,
      insurerName: this.insurer.name,
      planName: PLAN_NAMES[input.plan],
      sumInsured: input.plan === 'TP' ? null : input.vehicleValue,
      excess: this.insurer.excess[input.plan] ?? 0,
      exclusions: this.insurer.exclusions[input.plan] ?? [],
      pricingVersion: this.version,
      pricingMethod: 'Macro'
    };
  }

  /** Portal binding: nothing to call; the insurer approves on the binding screen. */
  async bind(_request: BindRequest): Promise<BindResult> {
    return { method: 'Portal', status: 'awaiting_portal' };
  }
}
