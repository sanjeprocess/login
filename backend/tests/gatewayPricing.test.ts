import { describe, expect, it } from 'vitest';

import { InsurerRegistry } from '../src/gateway/insurers/registry.js';
import { ApiAdapter, InsurerNotConfiguredError } from '../src/gateway/insurers/apiAdapter.js';
import { adjustRates, BASE_MOTOR_RATES, rateMotor, type RatingInput } from '../src/gateway/pricing/motorRating.js';
import { pricingTestSet, runPricingTest } from '../src/gateway/service.js';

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
  quoteDate: '2026-12-08'
};

describe('MacroAdapter rating (Insurer_A_Motor_Pricing.xlsx rates)', () => {
  it('prices the Private Car COMP 2019 case exactly', () => {
    const r = rateMotor(case1, BASE_MOTOR_RATES);
    expect(r.base).toBe(200_000);
    expect(r.loadings.vehicleAge).toBe(10_000);
    expect(r.loadings.claims).toBe(-20_000);
    expect(r.loadings.commercialUse).toBe(0);
    expect(r.loadings.youngDriver).toBe(0);
    expect(r.addOnTotal).toBe(7_500);
    expect(r.net).toBe(197_500);
    expect(r.policyFee).toBe(500);
    expect(r.vat).toBe(35_640);
    expect(r.sscl).toBe(4_950);
    expect(r.roadSafetyLevy).toBe(1_975);
    expect(r.final).toBe(240_565);
    expect(r.referral).toEqual({ refer: false, reasons: [] });
    expect(r.validUntil).toBe('2026-12-08T23:59:59+05:30');
  });

  it('refers a 2008 vehicle with a 22-year-old driver and 2 claims, with three reasons', () => {
    const r = rateMotor({ ...case1, yearOfManufacture: 2008, driverAge: 22, claimsLast3Years: 2, addOns: [] }, BASE_MOTOR_RATES);
    expect(r.referral.refer).toBe(true);
    expect(r.referral.reasons).toHaveLength(3);
    expect(r.referral.reasons.join(' | ')).toMatch(/18 years old.*under 25.*2 claims/);
  });

  it('refers a vehicle valued over LKR 30M and corporate drivers are never "young"', () => {
    const r = rateMotor({ ...case1, vehicleValue: 31_000_000, policyType: 'Corporate', driverAge: 20 }, BASE_MOTOR_RATES);
    expect(r.loadings.youngDriver).toBe(0);
    expect(r.referral.reasons).toEqual(['Vehicle value is over LKR 30,000,000']);
  });

  it('third party: TP premium with commercial and young-driver loadings, no age or claims loading, no add-ons', () => {
    const r = rateMotor({ ...case1, plan: 'TP', usage: 'Business', driverAge: 23, yearOfManufacture: 2005, claimsLast3Years: 3 }, BASE_MOTOR_RATES);
    expect(r.base).toBe(2_500);
    expect(r.loadings).toEqual({ commercialUse: 375, vehicleAge: 0, youngDriver: 250, claims: 0 });
    expect(r.addOns).toEqual([]);
    expect(r.addOnPrices).toEqual([]);
    expect(r.net).toBe(3_125);
  });

  it('TPFT: value x rate + TP premium', () => {
    const r = rateMotor({ ...case1, plan: 'TPFT', addOns: [] }, BASE_MOTOR_RATES);
    expect(r.base).toBe(82_500);
    expect(r.net).toBe(82_500 + 4_125 - 8_250);
  });

  it('tops a small comprehensive premium up to the category minimum before add-ons', () => {
    const r = rateMotor({ ...case1, category: 'Motorcycle', vehicleValue: 100_000, addOns: ['PA'] }, BASE_MOTOR_RATES);
    // base 3,500 +5% age -10% claims = 3,325 -> minimum 5,000, then PA 1,500.
    expect(r.minimumTopUp).toBe(1_675);
    expect(r.net).toBe(6_500);
  });

  it('demo insurers: B is +0.2 points with a 750 fee, C is -0.1 points with a 600 fee', async () => {
    const registry = new InsurerRegistry();
    const quoteFor = async (code: string) => registry.pricingAdapter(code).price({ ...case1, addOns: [] });
    const [a, b, c] = await Promise.all([quoteFor('INSA'), quoteFor('INSB'), quoteFor('INSC')]);
    expect(a.base).toBe(200_000);
    expect(b.base).toBe(216_000);
    expect(b.policyFee).toBe(750);
    expect(c.base).toBe(192_000);
    expect(c.policyFee).toBe(600);
    expect([a.pricingVersion, b.pricingVersion, c.pricingVersion]).toEqual(['INS-A-v1', 'INS-B-v1', 'INS-C-v1']);
    expect(a.pricingMethod).toBe('Macro');
  });

  it('chooses the adapter by pricing method: API is a stub that says "not configured"', async () => {
    const registry = new InsurerRegistry();
    registry.update('INSB', { pricingMethod: 'API' });
    expect(registry.pricingAdapter('INSB')).toBeInstanceOf(ApiAdapter);
    await expect(registry.pricingAdapter('INSB').price(case1)).rejects.toBeInstanceOf(InsurerNotConfiguredError);
    await expect(registry.pricingAdapter('INSB').price(case1)).rejects.toThrow('not configured');
  });

  it('pricing test set: the two unit cases plus 10 generated; base rates pass all 12', () => {
    expect(pricingTestSet()).toHaveLength(12);
    const run = runPricingTest(BASE_MOTOR_RATES, BASE_MOTOR_RATES);
    expect(run).toMatchObject({ passed: 12, failed: 0, total: 12, largestChange: 'No change' });
    const raised = runPricingTest(adjustRates(BASE_MOTOR_RATES, { compPoints: 0.1 }), BASE_MOTOR_RATES);
    expect(raised.passed).toBe(12);
    expect(raised.largestChange).toMatch(/^\+\d+(\.\d)?% for .*Comprehensive$/);
  });
});
