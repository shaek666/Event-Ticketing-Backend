import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isDuplicateHold, isHoldExpired } from './bookings';
import { formatCountdown, remainingMs, useCountdown } from './countdown';

describe('remainingMs / formatCountdown', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');

  it('returns the time left and never goes negative', () => {
    expect(remainingMs('2026-12-18T12:10:00Z', now)).toBe(600_000);
    expect(remainingMs('2026-12-18T11:59:00Z', now)).toBe(0);
  });

  it('formats as m:ss and rounds partial seconds up', () => {
    expect(formatCountdown(600_000)).toBe('10:00');
    expect(formatCountdown(61_000)).toBe('1:01');
    expect(formatCountdown(500)).toBe('0:01');
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(-5)).toBe('0:00');
  });

  it('treats a PENDING booking past expiresAt as expired, other statuses never', () => {
    expect(isHoldExpired({ status: 'PENDING', expiresAt: '2026-12-18T11:59:59Z' }, now)).toBe(true);
    expect(isHoldExpired({ status: 'PENDING', expiresAt: '2026-12-18T12:00:01Z' }, now)).toBe(
      false,
    );
    expect(isHoldExpired({ status: 'PAID', expiresAt: '2026-12-18T11:00:00Z' }, now)).toBe(false);
  });
});

describe('useCountdown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('ticks down and flips to expired when the hold runs out', () => {
    const { result } = renderHook(() => useCountdown('2026-12-18T12:00:03Z'));
    expect(result.current).toEqual({ ms: 3000, expired: false });

    act(() => void vi.advanceTimersByTime(1000));
    expect(formatCountdown(result.current.ms)).toBe('0:02');
    expect(result.current.expired).toBe(false);

    act(() => void vi.advanceTimersByTime(2500));
    expect(result.current).toEqual({ ms: 0, expired: true });
  });

  it('is expired immediately for a past timestamp and idle without one', () => {
    expect(renderHook(() => useCountdown('2026-12-18T11:00:00Z')).result.current.expired).toBe(
      true,
    );
    expect(renderHook(() => useCountdown(null)).result.current).toEqual({
      ms: 0,
      expired: false,
    });
  });
});

describe('isDuplicateHold', () => {
  it('is any 409 from booking that is not a sold-out message', () => {
    const msg = 'You already have a pending booking for this event';
    expect(isDuplicateHold({ status: 409, message: msg })).toBe(true);
    expect(isDuplicateHold({ status: 409, message: 'Not enough tickets available' })).toBe(false);
    expect(isDuplicateHold({ status: 409, message: 'Promo code usage limit reached' })).toBe(false);
    expect(isDuplicateHold({ status: 422, message: msg })).toBe(false);
  });
});
