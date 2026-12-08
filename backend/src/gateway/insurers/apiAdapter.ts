import type { RatingInput } from '../pricing/motorRating.js';
import type { BindRequest, BindResult, InsurerAdapter, InsurerConfig, QuoteBreakdown } from './adapter.js';

export class InsurerNotConfiguredError extends Error {
  constructor(insurer: string, what: 'pricing' | 'binding') {
    super(`${insurer} ${what} API is not configured.`);
    this.name = 'InsurerNotConfiguredError';
  }
}

/**
 * Insurer API pricing and binding. An option per insurer, called directly from the backend
 * (never from WorkHub24). Not built yet: every call throws "not configured".
 */
export class ApiAdapter implements InsurerAdapter {
  constructor(private readonly insurer: InsurerConfig) {}

  async price(_input: RatingInput): Promise<QuoteBreakdown> {
    throw new InsurerNotConfiguredError(this.insurer.name, 'pricing');
  }

  async bind(_request: BindRequest): Promise<BindResult> {
    throw new InsurerNotConfiguredError(this.insurer.name, 'binding');
  }
}
