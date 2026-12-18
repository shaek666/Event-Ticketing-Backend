import { useCallback, useState, type FormEvent } from 'react';
import { useResource } from '../lib/useResource';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useAuth } from '../auth';
import { Alert } from '../components/ui';
import { ApiError, describeError, request } from '../lib/api';
import { isDuplicateHold } from '../lib/bookings';
import { formatDateTime, formatMoney, plural } from '../lib/format';
import type { Booking, EventDetail } from '../lib/types';

const MAX_PER_BOOKING = 10;

export function EventDetailPage() {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [selectedTierId, setTierId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [promo, setPromo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{
    status: number;
    message: string;
  } | null>(null);

  const load = useCallback(
    (signal: AbortSignal) => request<EventDetail>(`/events/${id}`, { signal }),
    [id],
  );
  const { data: event, error: fetchError, reload } = useResource(load);
  const loadError = fetchError
    ? fetchError instanceof ApiError && fetchError.status === 404
      ? 'This event is not available.'
      : describeError(fetchError)
    : null;

  // Keep the chosen tier while it has seats; otherwise fall back to the first tier with seats.
  const tier =
    event?.tiers.find((t) => t.id === selectedTierId && t.available > 0) ??
    event?.tiers.find((t) => t.available > 0);
  const tierId = tier?.id ?? '';
  const maxQty = Math.min(MAX_PER_BOOKING, tier?.available ?? 0);
  const qty = Math.min(quantity, Math.max(1, maxQty));

  async function onBook(e: FormEvent) {
    e.preventDefault();
    if (!user) {
      navigate('/login', { state: { from: location.pathname } });
      return;
    }
    if (!tier) return;
    setSubmitting(true);
    setError(null);
    try {
      const code = promo.trim();
      const booking = await request<Booking>('/bookings', {
        method: 'POST',
        body: {
          tierId: tier.id,
          quantity: qty,
          ...(code ? { promoCode: code } : {}),
        },
      });
      navigate(`/checkout/${booking.id}`);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError({ status, message: describeError(err) });
      if (status === 409) reload(); // availability changed under us
    } finally {
      setSubmitting(false);
    }
  }

  if (loadError) {
    return (
      <div className="empty">
        <h1>{loadError}</h1>
        <Link to="/">Back to events</Link>
      </div>
    );
  }
  if (!event) return <p className="muted loading">Loading event…</p>;

  const soldOut = event.tiers.every((t) => t.available === 0);
  const canBook = !user || user.role === 'CUSTOMER';
  const subtotal = tier ? tier.priceCents * qty : 0;

  return (
    <div className="detail">
      <article className="detail-info">
        <Link to="/" className="back">
          All events
        </Link>
        <h1>{event.title}</h1>
        <dl className="facts">
          <div>
            <dt>When</dt>
            <dd>{formatDateTime(event.startsAt)}</dd>
          </div>
          <div>
            <dt>Where</dt>
            <dd>{event.venue}</dd>
          </div>
        </dl>
        {event.description && <p className="lead">{event.description}</p>}
        <p className="muted small">
          Seats are held for a few minutes while you pay. Refunds: full refund more than 7 days
          before the event, 50% from 7 days to 48 hours, none within 48 hours.
        </p>
      </article>

      <aside className="panel book-panel" aria-labelledby="book-title">
        <h2 id="book-title">Book tickets</h2>
        <form onSubmit={onBook}>
          <fieldset className="tiers" disabled={submitting}>
            <legend className="sr-only">Ticket type</legend>
            {event.tiers.map((t) => {
              const none = t.available === 0;
              return (
                <label
                  key={t.id}
                  className={`tier${t.id === tierId ? ' is-selected' : ''}${none ? ' is-disabled' : ''}`}
                >
                  <input
                    type="radio"
                    name="tier"
                    value={t.id}
                    checked={t.id === tierId}
                    disabled={none}
                    onChange={() => setTierId(t.id)}
                  />
                  <span className="tier-name">{t.name}</span>
                  <span className="tier-price">{formatMoney(t.priceCents)}</span>
                  <span
                    className={`tier-avail${none ? ' avail-none' : t.available <= 10 ? ' avail-low' : ''}`}
                  >
                    {none ? 'Sold out' : `${plural(t.available, 'ticket')} left`}
                  </span>
                </label>
              );
            })}
          </fieldset>

          <div className="field-row">
            <div className="field">
              <label htmlFor="qty">Quantity</label>
              <select
                id="qty"
                value={qty}
                disabled={!tier || submitting}
                onChange={(e) => setQuantity(Number(e.target.value))}
              >
                {Array.from({ length: Math.max(1, maxQty) }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="promo">Promo code (optional)</label>
              <input
                id="promo"
                value={promo}
                autoComplete="off"
                maxLength={32}
                disabled={submitting}
                onChange={(e) => setPromo(e.target.value)}
                aria-invalid={error?.status === 422 && !!promo.trim()}
              />
            </div>
          </div>

          {tier && (
            <div className="summary">
              <span>
                {qty} × {tier.name}
              </span>
              <strong>{formatMoney(subtotal)}</strong>
            </div>
          )}
          {promo.trim() && tier && (
            <p className="muted small">Promo discount is applied when your seats are held.</p>
          )}

          {error && (
            <Alert>
              {error.message}
              {isDuplicateHold(error) && (
                <>
                  {' '}
                  <Link to="/bookings">Go to My bookings</Link>
                </>
              )}
            </Alert>
          )}

          {!canBook ? (
            <Alert tone="info">Sign in with a customer account to book tickets.</Alert>
          ) : (
            <button
              type="submit"
              className="btn btn-primary btn-block"
              disabled={!tier || soldOut || submitting}
            >
              {soldOut
                ? 'Sold out'
                : submitting
                  ? 'Holding seats…'
                  : user
                    ? 'Hold seats and continue'
                    : 'Sign in to book'}
            </button>
          )}
        </form>
      </aside>
    </div>
  );
}
