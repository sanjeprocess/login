import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import type { InsurerAdapter, InsurerConfig } from './adapter.js';
import { ApiAdapter } from './apiAdapter.js';
import { MacroAdapter } from './macroAdapter.js';
import { makeInsurerWorkbook, WorkbookEngine, type CompiledWorkbook } from './WorkbookEngine.js';

export const DEFAULT_INSURERS_FILE = fileURLToPath(new URL('../../../config/gateway-insurers.json', import.meta.url));
export const DEFAULT_PRICING_WORKBOOK = fileURLToPath(new URL('../../../../docs/pricing/Insurer_A_Motor_Pricing.xlsx', import.meta.url));

const SEED_VARIANTS: Record<string, { compPoints: number; policyFee: number }> = {
  'INS-A': { compPoints: 0, policyFee: 500 },
  'INS-B': { compPoints: 0.2, policyFee: 750 },
  'INS-C': { compPoints: -0.1, policyFee: 600 }
};

export function loadInsurerConfig(file = DEFAULT_INSURERS_FILE): InsurerConfig[] {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { insurers: InsurerConfig[] };
  return parsed.insurers.map((insurer) => ({ ...insurer }));
}

/** Chooses each insurer's pricing and binding implementation and caches compiled workbooks. */
export class InsurerRegistry {
  private readonly insurers = new Map<string, InsurerConfig>();
  private readonly live = new Map<string, { version: string; modelKey: string }>();
  private readonly models = new Map<string, Promise<CompiledWorkbook>>();
  private seedModels?: Promise<void>;
  private readonly engine = new WorkbookEngine();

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

  private async ensureSeedModels() {
    if (!this.seedModels) {
      this.seedModels = (async () => {
        const sample = await readFile(DEFAULT_PRICING_WORKBOOK);
        for (const insurer of this.insurers.values()) {
          if (this.models.has(insurer.pricingVersion)) continue;
          const variant = SEED_VARIANTS[insurer.code] ?? { compPoints: 0, policyFee: 500 };
          const workbook = await makeInsurerWorkbook(sample, {
            insurerCode: insurer.code,
            version: insurer.pricingVersion,
            ...variant
          });
          this.models.set(insurer.pricingVersion, this.engine.load(workbook));
        }
      })();
    }
    await this.seedModels;
  }

  async modelForVersion(version: string, fileRef?: string): Promise<CompiledWorkbook> {
    let model = this.models.get(version);
    if (!model && fileRef) {
      model = readFile(fileRef).then((buffer) => this.engine.load(buffer));
      this.models.set(version, model);
    }
    if (!model) {
      await this.ensureSeedModels();
      model = this.models.get(version);
    }
    if (!model) throw new Error(`No compiled workbook is registered for pricing version ${version}.`);
    return model;
  }

  /** The workbook an insurer prices with now: its Live version, or the seeded workbook when none is Live. */
  async currentModel(code: string): Promise<CompiledWorkbook> {
    const insurer = this.insurers.get(code);
    if (!insurer) throw new Error(`Unknown insurer ${code}.`);
    const live = this.live.get(code);
    return this.modelForVersion(live?.modelKey ?? live?.version ?? insurer.pricingVersion);
  }

  registerVersion(versionId: string, model: CompiledWorkbook): void {
    this.models.set(versionId, Promise.resolve(model));
  }

  setLive(code: string, version: string, model: CompiledWorkbook, modelKey = version): void {
    this.models.set(modelKey, Promise.resolve(model));
    this.live.set(code, { version, modelKey });
    const insurer = this.insurers.get(code);
    if (insurer) insurer.pricingVersion = version;
  }

  pricingAdapter(code: string): InsurerAdapter {
    const insurer = this.insurers.get(code);
    if (!insurer) throw new Error(`Unknown insurer ${code}.`);
    if (insurer.pricingMethod === 'API') return new ApiAdapter(insurer);
    const live = this.live.get(code);
    const version = live?.version ?? insurer.pricingVersion;
    return new MacroAdapter(insurer, this.modelForVersion(live?.modelKey ?? version));
  }

  bindingAdapter(code: string): InsurerAdapter {
    const insurer = this.insurers.get(code);
    if (!insurer) throw new Error(`Unknown insurer ${code}.`);
    if (insurer.bindingMethod === 'API') return new ApiAdapter(insurer);
    const live = this.live.get(code);
    const version = live?.version ?? insurer.pricingVersion;
    return new MacroAdapter(insurer, this.modelForVersion(live?.modelKey ?? version));
  }
}
