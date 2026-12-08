import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';

import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { InsurerRegistry, DEFAULT_PRICING_WORKBOOK } from '../src/gateway/insurers/registry.js';
import { ApiAdapter, InsurerNotConfiguredError } from '../src/gateway/insurers/apiAdapter.js';
import { WorkbookEngine } from '../src/gateway/insurers/WorkbookEngine.js';
import { pricingTestSet, runPricingTest } from '../src/gateway/service.js';
import type { RatingInput } from '../src/gateway/pricing/motorRating.js';

const case1: RatingInput = {
  category: 'Private Car',
  plan: 'COMP',
  policyType: 'Individual',
  usage: 'Private',
  yearOfManufacture: 2019,
  vehicleValue: 8_000_000,
  driverAge: 34,
  claimsLast3Years: 0,
  addOns: ['SRCC', 'TERR', 'PA'],
  make: 'Toyota',
  model: 'Aqua',
  requestRef: 'TEST-1',
  quoteDate: '2026-12-08'
};

async function workbookBytes(workbook: ExcelJS.Workbook) {
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe('WorkbookEngine insurer rating', () => {
  it('executes both known workbook cases, including all three referral reasons', async () => {
    const engine = new WorkbookEngine();
    const model = await engine.load(await readFile(DEFAULT_PRICING_WORKBOOK));
    const standard = model.price(case1);
    expect(standard).toMatchObject({
      base: 200_000,
      loadings: { vehicleAge: 10_000, claims: -20_000, commercialUse: 0, youngDriver: 0 },
      addOnTotal: 7_500,
      net: 197_500,
      policyFee: 500,
      vat: 35_640,
      sscl: 4_950,
      roadSafetyLevy: 1_975,
      final: 240_565,
      referral: { refer: false, reasons: [] },
      validUntil: '2026-12-08T23:59:59+05:30'
    });

    const referred = model.price({ ...case1, yearOfManufacture: 2008, driverAge: 22, claimsLast3Years: 2, addOns: [] });
    expect(referred.referral.refer).toBe(true);
    expect(referred.referral.reasons).toHaveLength(3);
  });

  it('uses the rates and fee in each seeded insurer workbook', async () => {
    const registry = new InsurerRegistry();
    const quoteFor = async (code: string) => registry.pricingAdapter(code).price({ ...case1, addOns: [] });
    const [a, b, c] = await Promise.all([quoteFor('INS-A'), quoteFor('INS-B'), quoteFor('INS-C')]);
    expect(a.base).toBe(200_000);
    expect(b.base).toBe(216_000);
    expect(b.policyFee).toBe(750);
    expect(c.base).toBe(192_000);
    expect(c.policyFee).toBe(600);
    expect([a.pricingVersion, b.pricingVersion, c.pricingVersion]).toEqual(['INS-A-v1', 'INS-B-v1', 'INS-C-v1']);
  });

  it('prices a changed uploaded workbook and fails the test set if out_final_premium is missing', async () => {
    const sample = await readFile(DEFAULT_PRICING_WORKBOOK);
    const changed = new ExcelJS.Workbook();
    await changed.xlsx.read(Readable.from([sample]));
    changed.getWorksheet('Rates')!.getCell('B10').value = 0.036;

    const engine = new WorkbookEngine();
    const updatedModel = await engine.load(await workbookBytes(changed));
    expect(updatedModel.price({ ...case1, category: 'Motorcycle', vehicleValue: 1_000_000, addOns: [] }).base).toBe(36_000);
    expect(runPricingTest(updatedModel)).toMatchObject({ passed: 12, failed: 0, total: 12 });

    changed.definedNames.remove('Outputs!$B$26', 'out_final_premium');
    const brokenModel = await engine.load(await workbookBytes(changed));
    expect(runPricingTest(brokenModel)).toMatchObject({ passed: 0, failed: 12, total: 12 });
  });

  it('keeps API pricing isolated from workbook-backed Macro pricing', async () => {
    const registry = new InsurerRegistry();
    registry.update('INS-B', { pricingMethod: 'API' });
    expect(registry.pricingAdapter('INS-B')).toBeInstanceOf(ApiAdapter);
    await expect(registry.pricingAdapter('INS-B').price(case1)).rejects.toBeInstanceOf(InsurerNotConfiguredError);
    await expect(registry.pricingAdapter('INS-B').price(case1)).rejects.toThrow('not configured');
  });

  it('runs the two known cases and ten generated workbook cases', () => {
    expect(pricingTestSet()).toHaveLength(12);
  });
});
