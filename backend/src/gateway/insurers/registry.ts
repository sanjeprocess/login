import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { adjustRates, BASE_MOTOR_RATES, type MotorRates } from '../pricing/motorRating.js';
import type { InsurerAdapter, InsurerConfig } from './adapter.js';
import { ApiAdapter } from './apiAdapter.js';
import { MacroAdapter } from './macroAdapter.js';

export const DEFAULT_INSURERS_FILE = fileURLToPath(new URL('../../../config/gateway-insurers.json', import.meta.url));

export function loadInsurerConfig(file = DEFAULT_INSURERS_FILE): InsurerConfig[] {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { insurers: InsurerConfig[] };
  return parsed.insurers.map((insurer) => ({ ...insurer }));
}

/**
 * The insurers the gateway prices with, and the live rates of each. Pricing and binding
 * adapters are chosen by the insurer's pricing_method (API | Macro) and binding_method (API | Portal).
 */
export class InsurerRegistry {
  private readonly insurers = new Map<string, InsurerConfig>();
  private readonly live = new Map<string, { version: string; rates: MotorRates }>();

  constructor(insurers: InsurerConfig[] = loadInsurerConfig()) {
    for (const insurer of insurers) this.insurers.set(insurer.code, { ...insurer });
  }

  list(): InsurerConfig[] {
    return [...this.insurers.values()];
  }

  active(): InsurerConfig[] {
    return this.list().filter((insurer) => insurer.active);
  }

  get(code: string): InsurerConfig | undefined {
    return this.insurers.get(code);
  }

  update(code: string, patch: Partial<Omit<InsurerConfig, 'code'>>): InsurerConfig {
    const current = this.insurers.get(code);
    if (!current) throw new Error(`Unknown insurer ${code}.`);
    const next = { ...current, ...patch, code };
    this.insurers.set(code, next);
    return next;
  }

  /** The live rates: an approved pricing version, else the base workbook adjusted by the insurer's config. */
  liveRates(code: string): { version: string; rates: MotorRates } {
    const live = this.live.get(code);
    if (live) return live;
    const insurer = this.insurers.get(code);
    if (!insurer) throw new Error(`Unknown insurer ${code}.`);
    return { version: insurer.pricingVersion, rates: adjustRates(BASE_MOTOR_RATES, insurer.rates) };
  }

  setLive(code: string, version: string, rates: MotorRates): void {
    this.live.set(code, { version, rates });
    const insurer = this.insurers.get(code);
    if (insurer) insurer.pricingVersion = version;
  }

  pricingAdapter(code: string): InsurerAdapter {
    const insurer = this.insurers.get(code);
    if (!insurer) throw new Error(`Unknown insurer ${code}.`);
    if (insurer.pricingMethod === 'API') return new ApiAdapter(insurer);
    const { version, rates } = this.liveRates(code);
    return new MacroAdapter(insurer, rates, version);
  }

  bindingAdapter(code: string): InsurerAdapter {
    const insurer = this.insurers.get(code);
    if (!insurer) throw new Error(`Unknown insurer ${code}.`);
    if (insurer.bindingMethod === 'API') return new ApiAdapter(insurer);
    const { version, rates } = this.liveRates(code);
    return new MacroAdapter(insurer, rates, version);
  }
}
