import { describe, expect, it } from 'vitest';
import { netPremiumOf } from '../src/gateway/partnerDashboard.js';
import type { GatewayRequest } from '../src/gateway/types.js';

const req = (net: number, final: number, revisedPremium?: number) =>
  ({ quote: { net, final }, referral: revisedPremium ? { revisedPremium } : undefined }) as unknown as GatewayRequest;

describe('partner dashboard commission base', () => {
  it('is the quote net premium (before policy fee and taxes), not the gross premium', () => {
    expect(netPremiumOf({ premium: 240_565 }, req(200_000, 240_565))).toBe(200_000);
  });

  it('scales net by revisedPremium / original final premium after a referral loading', () => {
    // 15% loading: 240,565 -> 276,649.75; net 200,000 -> 230,000.
    expect(netPremiumOf({ premium: 276_649.75 }, req(200_000, 240_565, 276_649.75))).toBe(230_000);
  });

  it('falls back to the policy premium when the request is not found or has no net premium', () => {
    expect(netPremiumOf({ premium: 240_565 })).toBe(240_565);
    expect(netPremiumOf({ premium: 240_565 }, req(0, 240_565))).toBe(240_565);
  });
});
