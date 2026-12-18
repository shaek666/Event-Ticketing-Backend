import { describe, expect, it } from 'vitest';
import { formatMoney as format } from './format';

// Intl separates the currency code with a no-break space.
const formatMoney = (minor: number, currency?: string) =>
  format(minor, currency).replace(/\u00a0/g, ' ');

describe('formatMoney', () => {
  it('formats integer minor units as BDT with two decimals', () => {
    expect(formatMoney(150000)).toBe('BDT 1,500.00');
    expect(formatMoney(0)).toBe('BDT 0.00');
    expect(formatMoney(499)).toBe('BDT 4.99');
  });

  it('keeps exact cents for values that are not exact in binary floating point', () => {
    expect(formatMoney(1)).toBe('BDT 0.01');
    expect(formatMoney(10_000_001)).toBe('BDT 100,000.01');
  });

  it('accepts another currency', () => {
    expect(formatMoney(2500, 'USD')).toBe('$25.00');
  });
});
