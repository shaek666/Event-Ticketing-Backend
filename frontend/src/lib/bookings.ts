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
