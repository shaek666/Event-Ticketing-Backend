import { assertCents } from './money.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type RefundQuote = { percent: 0 | 50 | 100; refundCents: number };

export const REFUND_WINDOWS = {
  /** More than this long before the event start: 100% refund. */
  FULL_REFUND_MIN_MS: 7 * DAY_MS,
  /** From 7 days down to this long before the start, both inclusive: 50% refund. Below it: 0%. */
  HALF_REFUND_MIN_MS: 48 * HOUR_MS,
} as const;

export function calculateRefund(paidCents: number, eventStart: Date, now: Date): RefundQuote {
  // Fail loudly: an invalid date would otherwise make every comparison false and quote 0%.
  assertCents(paidCents, 'paidCents');
  assertValidDate(eventStart, 'eventStart');
  assertValidDate(now, 'now');

  // Negative once the event has started, which falls through to 0%.
  const msUntilStart = eventStart.getTime() - now.getTime();

  let percent: RefundQuote['percent'];
  if (msUntilStart > REFUND_WINDOWS.FULL_REFUND_MIN_MS) {
    percent = 100; // more than 7 days out
  } else if (msUntilStart >= REFUND_WINDOWS.HALF_REFUND_MIN_MS) {
    percent = 50; // 7 days down to 48 hours, both inclusive
  } else {
    percent = 0; // under 48 hours, or already started
  }

  // Floor so the refund can never exceed what was paid (50% of 999 -> 499).
  return { percent, refundCents: Math.floor((paidCents * percent) / 100) };
}

function assertValidDate(value: Date, name: string): void {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new RangeError(`${name} must be a valid Date, got ${String(value)}`);
  }
}
