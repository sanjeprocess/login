import { PLAN_NAMES, type RatingInput } from '../pricing/motorRating.js';
import type { BindRequest, BindResult, InsurerAdapter, InsurerConfig, InsurerPolicyUpdate, QuoteBreakdown } from './adapter.js';
import type { CompiledWorkbook } from './WorkbookEngine.js';

/** Macro pricing: the insurer's rating workbook applied in code with that insurer's live rates. */
export class MacroAdapter implements InsurerAdapter {
  constructor(
    private readonly insurer: InsurerConfig,
    private readonly workbook: Promise<CompiledWorkbook>
  ) {}

  async price(input: RatingInput): Promise<QuoteBreakdown> {
    const model = await this.workbook;
    const result = model.price(input);
    return {
      ...result,
      insurerCode: this.insurer.code,
      insurerName: this.insurer.name,
      planName: PLAN_NAMES[input.plan],
      sumInsured: input.plan === 'TP' ? null : input.vehicleValue,
      excess: this.insurer.excess[input.plan] ?? 0,
      coverage: this.insurer.coverage?.[input.plan] ?? [],
      exclusions: this.insurer.exclusions[input.plan] ?? [],
      pricingVersion: result.pricingVersion,
      pricingMethod: 'Macro'
    };
  }

  /** Portal binding: nothing to call; the insurer approves on the binding screen. */
  async bind(_request: BindRequest): Promise<BindResult> {
    return { method: 'Portal', status: 'awaiting_portal' };
  }

  /** Portal insurers update policies on the gateway's "Update policy" screen: nothing to fetch. */
  async updatePolicy(_policyNo: string): Promise<InsurerPolicyUpdate | null> {
    return null;
  }
}
