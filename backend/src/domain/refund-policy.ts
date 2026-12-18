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
  // TODO(user): implement the refund policy.
  //   msUntilStart = eventStart.getTime() - now.getTime()
  //   msUntilStart >  FULL_REFUND_MIN_MS                      -> percent 100
  //   HALF_REFUND_MIN_MS <= msUntilStart <= FULL_REFUND_MIN_MS -> percent 50  (both boundaries inclusive)
  //   msUntilStart <  HALF_REFUND_MIN_MS (incl. after start)   -> percent 0
  //   refundCents = Math.floor(paidCents * percent / 100)  (never exceeds what was paid)
  void paidCents;
  void eventStart;
  void now;
  throw new Error('calculateRefund not implemented');
}
