import { beforeEach, describe, expect, it, vi } from 'vitest';
import { payBooking } from './bookings';
import { paymentKeyFor } from './idempotency';

describe('paymentKeyFor', () => {
  beforeEach(() => sessionStorage.clear());

  it('generates one key per booking and reuses it', () => {
    const a1 = paymentKeyFor('booking-a');
    expect(a1).toMatch(/^[0-9a-f-]{36}$/);
    expect(paymentKeyFor('booking-a')).toBe(a1);
    expect(paymentKeyFor('booking-b')).not.toBe(a1);
    expect(sessionStorage.getItem('pay-key:booking-a')).toBe(a1);
  });

  it('pay retries send the same Idempotency-Key', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ message: 'busy' }), { status: 503 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(payBooking('booking-c')).rejects.toMatchObject({
      status: 503,
    });
    await expect(payBooking('booking-c')).rejects.toMatchObject({
      status: 503,
    });
    const keys = fetchMock.mock.calls.map(
      (c) =>
        (c as unknown as [string, { headers: Record<string, string> }])[1].headers[
          'Idempotency-Key'
        ],
    );
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    vi.unstubAllGlobals();
  });
});
