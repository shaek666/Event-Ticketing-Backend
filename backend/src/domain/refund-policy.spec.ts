import { describe, it, expect } from '@jest/globals';
import { calculateRefund } from './refund-policy.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const start = new Date('2027-01-31T12:00:00Z');
const before = (ms: number) => new Date(start.getTime() - ms);

describe('calculateRefund', () => {
  it('refunds 100% more than 7 days before the event', () => {
    expect(calculateRefund(10000, start, before(8 * DAY))).toEqual({ percent: 100, refundCents: 10000 });
  });

  it('refunds 50% at exactly 7 days before (inclusive)', () => {
    expect(calculateRefund(10000, start, before(7 * DAY))).toEqual({ percent: 50, refundCents: 5000 });
  });

  it('refunds 50% at exactly 48 hours before (inclusive)', () => {
    expect(calculateRefund(10000, start, before(48 * HOUR))).toEqual({ percent: 50, refundCents: 5000 });
  });

  it('refunds 0% at 47h59m before', () => {
    expect(calculateRefund(10000, start, before(47 * HOUR + 59 * 60 * 1000))).toEqual({
      percent: 0,
      refundCents: 0,
    });
  });

  it('refunds 0% after the event started', () => {
    expect(calculateRefund(10000, start, new Date(start.getTime() + HOUR))).toEqual({
      percent: 0,
      refundCents: 0,
    });
  });

  it('floors the refund so it never exceeds what was paid', () => {
    expect(calculateRefund(999, start, before(3 * DAY))).toEqual({ percent: 50, refundCents: 499 });
  });

  it.each([-1, 12.5, Number.NaN])('rejects invalid paidCents %p instead of quoting 0%%', (paid) => {
    expect(() => calculateRefund(paid, start, before(8 * DAY))).toThrow(RangeError);
  });

  it('rejects an invalid date instead of silently quoting 0%', () => {
    expect(() => calculateRefund(10000, new Date('not-a-date'), before(8 * DAY))).toThrow(RangeError);
    expect(() => calculateRefund(10000, start, new Date(Number.NaN))).toThrow(RangeError);
  });
});
