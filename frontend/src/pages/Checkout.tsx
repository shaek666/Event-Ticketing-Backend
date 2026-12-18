import { useCallback, useEffect, useState } from 'react';
import { useResource } from '../lib/useResource';
import { Link, useParams } from 'react-router';
import { Alert, StatusBadge } from '../components/ui';
import { ApiError, describeError } from '../lib/api';
import { cancelBooking, getBooking, payBooking } from '../lib/bookings';
import { formatCountdown, useCountdown } from '../lib/countdown';
import { formatDateTime, formatMoney } from '../lib/format';

type Notice = {
  tone: 'error' | 'info';
  message: string;
  retry?: boolean;
} | null;

export function CheckoutPage() {
  const { bookingId = '' } = useParams();
  const [busy, setBusy] = useState<'pay' | 'cancel' | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const load = useCallback((signal: AbortSignal) => getBooking(bookingId, signal), [bookingId]);
  const { data: booking, error, reload, setData: setBooking } = useResource(load);
  const loadError = error
    ? error instanceof ApiError && error.status === 404
      ? 'Booking not found.'
      : describeError(error)
    : null;

  const pending = booking?.status === 'PENDING';
  const { ms, expired } = useCountdown(pending ? booking.expiresAt : null);

  // When the hold runs out, re-read the booking so the page reflects the server (EXPIRED once swept).
  useEffect(() => {
    if (!expired) return;
    const t = window.setTimeout(reload, 1500);
    return () => window.clearTimeout(t);
  }, [expired, reload]);

  async function onPay() {
    if (!booking) return;
    setBusy('pay');
    setNotice(null);
    try {
      const { booking: paid } = await payBooking(booking.id);
      setBooking({ ...booking, ...paid });
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 410) {
        setNotice({
          tone: 'error',
          message: 'Reservation expired. Your seats were released; book again to get new ones.',
        });
        reload();
      } else if (status === 503 || status === 0) {
        setNotice({
          tone: 'error',
          message: `${describeError(err)} Paying again is safe: you will only be charged once.`,
          retry: true,
        });
      } else {
        setNotice({ tone: 'error', message: describeError(err) });
        reload();
      }
    } finally {
      setBusy(null);
    }
  }

  async function onCancel() {
    if (!booking) return;
    setBusy('cancel');
    setNotice(null);
    try {
      const cancelled = await cancelBooking(booking.id);
      setBooking({ ...booking, ...cancelled });
    } catch (err) {
      setNotice({ tone: 'error', message: describeError(err) });
      reload();
    } finally {
      setBusy(null);
    }
  }

  if (loadError) {
    return (
      <div className="empty">
        <h1>{loadError}</h1>
        <Link to="/bookings">My bookings</Link>
      </div>
    );
  }
  if (!booking) return <p className="muted loading">Loading booking…</p>;

  const holdOver = pending && expired;
  const shownStatus = holdOver ? 'EXPIRED' : booking.status;

  return (
    <div className="checkout">
      <h1>
        {booking.status === 'PAID'
          ? 'You’re going'
          : holdOver || booking.status === 'EXPIRED'
            ? 'Reservation expired'
            : booking.status === 'PENDING'
              ? 'Complete your booking'
              : 'Booking'}
      </h1>

      <div className={`ticket ticket-${shownStatus.toLowerCase()}`}>
        <div className="ticket-body">
          <div className="ticket-head">
            <h2>{booking.event.title}</h2>
            <StatusBadge status={shownStatus} />
          </div>
          <p className="muted">
            {formatDateTime(booking.event.startsAt)}
            <br />
            {booking.event.venue}
          </p>
          <dl className="lines">
            <div>
              <dt>
                {booking.quantity} × {booking.tier.name}
              </dt>
              <dd>{formatMoney(booking.unitPriceCents * booking.quantity)}</dd>
            </div>
            {booking.discountCents > 0 && (
              <div>
                <dt>Promo {booking.promoCode}</dt>
                <dd>−{formatMoney(booking.discountCents)}</dd>
              </div>
            )}
            <div className="total">
              <dt>Total</dt>
              <dd>{formatMoney(booking.totalCents)}</dd>
            </div>
            {booking.status === 'REFUNDED' && (
              <div>
                <dt>Refunded</dt>
                <dd>{formatMoney(booking.refundCents)}</dd>
              </div>
            )}
          </dl>
        </div>

        <div className="ticket-stub">
          {pending && !holdOver ? (
            <>
              <span className="stub-label">Seats held for</span>
              <span
                className={`stub-clock${ms < 60_000 ? ' is-urgent' : ''}`}
                role="timer"
                aria-live="off"
              >
                {formatCountdown(ms)}
              </span>
              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={busy !== null}
                onClick={() => void onPay()}
              >
                {busy === 'pay'
                  ? 'Paying…'
                  : notice?.retry
                    ? 'Try payment again'
                    : `Pay ${formatMoney(booking.totalCents)}`}
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-block"
                disabled={busy !== null}
                onClick={() => void onCancel()}
              >
                {busy === 'cancel' ? 'Cancelling…' : 'Cancel and release seats'}
              </button>
            </>
          ) : booking.status === 'PAID' ? (
            <>
              <span className="stub-label">Paid</span>
              <span className="stub-big">{formatMoney(booking.totalCents)}</span>
              <Link to="/bookings" className="btn btn-block">
                View my bookings
              </Link>
            </>
          ) : (
            <>
              <span className="stub-label">
                {shownStatus === 'EXPIRED'
                  ? 'The hold ran out and the seats were released.'
                  : shownStatus === 'CANCELLED'
                    ? 'Cancelled. The seats were released.'
                    : 'Refunded.'}
              </span>
              <Link to={`/events/${booking.event.id}`} className="btn btn-block">
                Back to event
              </Link>
            </>
          )}
        </div>
      </div>

      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}
    </div>
  );
}
