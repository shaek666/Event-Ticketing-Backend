import { useCallback, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert } from '../components/ui';
import { describeError, request } from '../lib/api';
import { useResource } from '../lib/useResource';
import { dateParts, formatDateTime, formatMoney, plural } from '../lib/format';
import type { EventSummary, Page } from '../lib/types';

const PAGE_SIZE = 10;

export function EventsPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);

  const [query, setQuery] = useState(q);
  const load = useCallback(
    (signal: AbortSignal) => {
      const search = new URLSearchParams({
        page: String(page),
        limit: String(PAGE_SIZE),
      });
      if (q) search.set('q', q);
      return request<Page<EventSummary>>(`/events?${search}`, { signal });
    },
    [q, page],
  );
  const { data, error: loadError, loading } = useResource(load);
  const error = loadError ? describeError(loadError) : null;

  function onSearch(e: FormEvent) {
    e.preventDefault();
    const next = new URLSearchParams();
    if (query.trim()) next.set('q', query.trim());
    setParams(next);
  }

  function goTo(p: number) {
    const next = new URLSearchParams(params);
    next.set('page', String(p));
    setParams(next);
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <section>
      <div className="page-head">
        <h1>Upcoming events</h1>
        <form className="search" role="search" onSubmit={onSearch}>
          <label htmlFor="q" className="sr-only">
            Search by title or venue
          </label>
          <input
            id="q"
            type="search"
            placeholder="Search by title or venue"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" className="btn">
            Search
          </button>
        </form>
      </div>

      {error && <Alert>{error}</Alert>}

      {data && data.items.length === 0 && !loading && (
        <div className="empty">
          <p>{q ? `No upcoming events match “${q}”.` : 'No upcoming events yet.'}</p>
          {q && (
            <button type="button" className="btn btn-quiet" onClick={() => setParams({})}>
              Clear search
            </button>
          )}
        </div>
      )}

      {data && data.items.length > 0 && (
        <ul className={`event-list${loading ? ' is-loading' : ''}`}>
          {data.items.map((ev) => (
            <EventRow key={ev.id} ev={ev} />
          ))}
        </ul>
      )}

      {!data && loading && <p className="muted loading">Loading events…</p>}

      {data && pages > 1 && (
        <nav className="pager" aria-label="Pagination">
          <button
            type="button"
            className="btn btn-quiet"
            disabled={page <= 1}
            onClick={() => goTo(page - 1)}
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
            onClick={() => goTo(page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}

function EventRow({ ev }: { ev: EventSummary }) {
  const { day, month } = dateParts(ev.startsAt);
  const soldOut = ev.available === 0;
  return (
    <li>
      <Link to={`/events/${ev.id}`} className="event-row">
        <span className="cal" aria-hidden="true">
          <span className="cal-month">{month}</span>
          <span className="cal-day">{day}</span>
        </span>
        <span className="event-main">
          <span className="event-title">{ev.title}</span>
          <span className="event-meta">
            {formatDateTime(ev.startsAt)}
            <span className="sep" aria-hidden="true" />
            {ev.venue}
          </span>
        </span>
        <span className="event-side">
          {ev.minPriceCents !== null && (
            <span className="price">from {formatMoney(ev.minPriceCents)}</span>
          )}
          <span
            className={
              soldOut ? 'avail avail-none' : ev.available <= 10 ? 'avail avail-low' : 'avail'
            }
          >
            {soldOut ? 'Sold out' : `${plural(ev.available, 'ticket')} left`}
          </span>
        </span>
      </Link>
    </li>
  );
}
