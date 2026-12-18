export type PromoDiscount = { discountType: 'PERCENT' | 'FIXED'; discountValue: number };

export function assertCents(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer number of cents, got ${value}`);
  }
}

/** Applies an optional promo to a subtotal. The total never goes below zero. */
export function applyDiscount(
  subtotalCents: number,
  promo: PromoDiscount | null,
): { discountCents: number; totalCents: number } {
  assertCents(subtotalCents, 'subtotalCents');
  if (!promo) return { discountCents: 0, totalCents: subtotalCents };

  const raw =
    promo.discountType === 'PERCENT'
      ? Math.round((subtotalCents * promo.discountValue) / 100)
      : promo.discountValue;
  const discountCents = Math.min(Math.max(raw, 0), subtotalCents);
  return { discountCents, totalCents: subtotalCents - discountCents };
}

/** Splits what the customer actually paid (net of refunds) into platform fee and organizer net. */
export function platformFee(
  netPaidCents: number,
  feeBps: number,
): { feeCents: number; netCents: number } {
  assertCents(netPaidCents, 'netPaidCents');
  const feeCents = Math.round((netPaidCents * feeBps) / 10000);
  return { feeCents, netCents: netPaidCents - feeCents };
}
