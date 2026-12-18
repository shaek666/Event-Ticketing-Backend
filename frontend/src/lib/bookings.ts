import { request } from './api';
import { paymentKeyFor } from './idempotency';
import type { Booking, BookingDetail, PayResult, RefundQuote } from './types';

export function payBooking(bookingId: string): Promise<PayResult> {
  return request<PayResult>(`/bookings/${bookingId}/pay`, {
    method: 'POST',
    headers: { 'Idempotency-Key': paymentKeyFor(bookingId) },
  });
}

export function cancelBooking(bookingId: string): Promise<Booking> {
  return request<Booking>(`/bookings/${bookingId}/cancel`, { method: 'POST' });
}

export function getBooking(bookingId: string, signal?: AbortSignal): Promise<BookingDetail> {
  return request<BookingDetail>(`/bookings/${bookingId}`, { signal });
}

export function getRefundQuote(bookingId: string): Promise<RefundQuote> {
  return request<RefundQuote>(`/bookings/${bookingId}/refund-quote`);
}

export function refundBooking(bookingId: string): Promise<Booking> {
  return request<Booking>(`/bookings/${bookingId}/refund`, { method: 'POST' });
}

/** A PENDING booking whose hold time has passed is expired, even if the sweeper has not run yet. */
export function isHoldExpired(b: Pick<Booking, 'status' | 'expiresAt'>, now = Date.now()): boolean {
  return b.status === 'PENDING' && new Date(b.expiresAt).getTime() <= now;
}

/**
 * 409 messages from POST /bookings that mean nothing is left to book. The API's only other
 * 409 there is the duplicate pending hold, so any other 409 means "you already hold seats".
 */
export const SOLD_OUT_MESSAGES: readonly string[] = [
  'Not enough tickets available',
  'Promo code usage limit reached',
];

export function isDuplicateHold(err: { status: number; message: string }): boolean {
  return err.status === 409 && !SOLD_OUT_MESSAGES.includes(err.message);
}
