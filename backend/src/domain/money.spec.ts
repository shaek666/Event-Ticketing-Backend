import { describe, it, expect } from '@jest/globals';
import { applyDiscount, platformFee } from './money.js';

describe('applyDiscount', () => {
  it('applies a percent discount', () => {
    expect(applyDiscount(10000, { discountType: 'PERCENT', discountValue: 20 })).toEqual({
      discountCents: 2000,
      totalCents: 8000,
    });
  });

  it('clamps a fixed discount so the total is never negative', () => {
    expect(applyDiscount(3000, { discountType: 'FIXED', discountValue: 5000 })).toEqual({
      discountCents: 3000,
      totalCents: 0,
    });
  });

  it('returns no discount without a promo', () => {
    expect(applyDiscount(10000, null)).toEqual({ discountCents: 0, totalCents: 10000 });
  });

  it('rejects negative or non-integer cents', () => {
    expect(() => applyDiscount(-1, null)).toThrow(RangeError);
    expect(() => applyDiscount(10.5, null)).toThrow(RangeError);
  });
});

describe('platformFee', () => {
  it('takes 10% of net paid', () => {
    expect(platformFee(8000, 1000)).toEqual({ feeCents: 800, netCents: 7200 });
  });

  it('rounds the fee to the nearest cent', () => {
    expect(platformFee(333, 1000)).toEqual({ feeCents: 33, netCents: 300 });
  });

  it('handles zero', () => {
    expect(platformFee(0, 1000)).toEqual({ feeCents: 0, netCents: 0 });
  });

  it('rejects negative or non-integer cents', () => {
    expect(() => platformFee(-5, 1000)).toThrow(RangeError);
    expect(() => platformFee(1.5, 1000)).toThrow(RangeError);
  });
});
