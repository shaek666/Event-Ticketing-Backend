import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, HoldTimer, StatusBadge } from '../components/ui';
import { ApiError, describeError, request } from '../lib/api';
import {
  cancelBooking,
  getRefundQuote,
  isHoldExpired,
  payBooking,
  refundBooking,
} from '../lib/bookings';
import { useCountdown } from '../lib/countdown';
import { formatDateTime, formatMoney } from '../lib/format';
import type { BookingDetail, Page, RefundQuote } from '../lib/types';
import { useResource } from '../lib/useResource';

const PAGE_SIZE = 10;

export function MyBookingsPage() {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const load = useCallback(
    (signal: AbortSignal) =>
      request<Page<BookingDetail>>(`/bookings/me?page=${page}&limit=${PAGE_SIZE}`, { signal }),
    [page],
  );
  const { data, error: loadError, reload } = useResource(load);
  const error = loadError ? describeError(loadError) : null;

  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <section>
      <div className="page-head">
        <h1>My bookings</h1>
      </div>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <p className="muted loading">Loading bookings…</p>}
      {data && data.items.length === 0 && (
        <div className="empty">
          <p>You have no bookings yet.</p>
          <Link to="/" className="btn btn-primary">
            Browse events
          </Link>
        </div>
      )}
      {data && data.items.length > 0 && (
        <ul className="booking-list">
          {data.items.map((b) => (
            <BookingRow key={b.id} booking={b} onChanged={reload} />
          ))}
        </ul>
      )}
      {data && pages > 1 && (
        <nav className="pager" aria-label="Pagination">
          <button
            type="button"
            className="btn btn-quiet"
            disabled={page <= 1}
            onClick={() => setParams({ page: String(page - 1) })}
          >
            Previous
          </button>
          <span className="muted">
            Page {page} of {pages}
          </span>
          <button
            type="button"
            className="btn btn-quiet"
            disabled={page >= pages}
            onClick={() => setParams({ page: String(page + 1) })}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}

function BookingRow({ booking, onChanged }: { booking: BookingDetail; onChanged: () => void }) {
  const [busy, setBusy] = useState<'pay' | 'cancel' | 'quote' | 'refund' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<RefundQuote | null>(null);
  const pending = booking.status === 'PENDING';
  const { expired } = useCountdown(pending ? booking.expiresAt : null);
  const holdOver = pending && (expired || isHoldExpired(booking));
  const status = holdOver ? 'EXPIRED' : booking.status;

  async function run(kind: 'pay' | 'cancel' | 'refund', action: () => Promise<unknown>) {
    setBusy(kind);
    setError(null);
    try {
      await action();
      setQuote(null);
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 410)
        setError('Reservation expired. The seats were released.');
      else setError(describeError(err));
      if (!(err instanceof ApiError && (err.status === 503 || err.status === 0))) onChanged();
    } finally {
      setBusy(null);
    }
  }

  async function showQuote() {
    setBusy('quote');
    setError(null);
    try {
      setQuote(await getRefundQuote(booking.id));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className={`booking booking-${status.toLowerCase()}`}>
      <div className="booking-main">
        <div className="booking-title">
          <Link to={`/events/${booking.event.id}`}>{booking.event.title}</Link>
          <StatusBadge status={status} />
        </div>
        <div className="event-meta">
          {formatDateTime(booking.event.startsAt)}
          <span className="sep" aria-hidden="true" />
          {booking.event.venue}
        </div>
        <div className="booking-line">
          {booking.quantity} × {booking.tier.name}
          {booking.promoCode && <span className="promo">{booking.promoCode}</span>}
          <span className="booking-total">{formatMoney(booking.totalCents)}</span>
        </div>
        {booking.status === 'REFUNDED' && (
          <div className="booking-note">
            Refunded {formatMoney(booking.refundCents)}
            {booking.refundReason === 'EVENT_CANCELLED' ? ' (event cancelled)' : ''}
          </div>
        )}
      </div>

      <div className="booking-actions">
        {pending && !holdOver && (
          <>
            <HoldTimer expiresAt={booking.expiresAt} />
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy !== null}
              onClick={() => void run('pay', () => payBooking(booking.id))}
            >
              {busy === 'pay' ? 'Paying…' : 'Pay'}
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              disabled={busy !== null}
              onClick={() => void run('cancel', () => cancelBooking(booking.id))}
            >
              {busy === 'cancel' ? 'Cancelling…' : 'Cancel'}
            </button>
          </>
        )}
        {booking.status === 'PAID' && !quote && (
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={() => void showQuote()}
          >
            {busy === 'quote' ? 'Checking…' : 'Refund'}
          </button>
        )}
      </div>

      {quote && (
        <div className="refund-confirm" role="group" aria-label="Refund">
          {quote.refundable ? (
            <>
              <p>
                You will get a <strong>{quote.percent}% refund</strong> of{' '}
                <strong>{formatMoney(quote.refundCents)}</strong>. Your tickets will be released.
              </p>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy !== null}
                  onClick={() => void run('refund', () => refundBooking(booking.id))}
                >
                  {busy === 'refund' ? 'Refunding…' : `Refund ${formatMoney(quote.refundCents)}`}
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  disabled={busy !== null}
                  onClick={() => setQuote(null)}
                >
                  Keep booking
                </button>
              </div>
            </>
          ) : (
            <>
              <p>{quote.reason ?? 'This booking cannot be refunded.'}</p>
              <div className="confirm-actions">
                <button type="button" className="btn btn-quiet" onClick={() => setQuote(null)}>
                  Close
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
    </li>
  );
}
