import { Fragment, useEffect, useState } from 'react';
import { Alert } from '../components/ui';
import { describeError, request } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/format';
import type { EventReport, EventReportSummary, ReportTotals } from '../lib/types';

export function OrganizerReportPage() {
  const [rows, setRows] = useState<EventReportSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, EventReport | 'loading'>>({});

  useEffect(() => {
    request<EventReportSummary[]>('/organizer/report')
      .then(setRows)
      .catch((err: unknown) => setError(describeError(err)));
  }, []);

  async function toggle(eventId: string) {
    if (open[eventId]) {
      setOpen(({ [eventId]: _, ...rest }) => rest);
      return;
    }
    setOpen((o) => ({ ...o, [eventId]: 'loading' }));
    try {
      const report = await request<EventReport>(`/organizer/events/${eventId}/report`);
      setOpen((o) => ({ ...o, [eventId]: report }));
    } catch (err) {
      setOpen(({ [eventId]: _, ...rest }) => rest);
      setError(describeError(err));
    }
  }

  const grand = rows?.reduce<ReportTotals>(
    (acc, r) => ({
      ticketsSold: acc.ticketsSold + r.totals.ticketsSold,
      grossCents: acc.grossCents + r.totals.grossCents,
      refundedCents: acc.refundedCents + r.totals.refundedCents,
      platformFeeCents: acc.platformFeeCents + r.totals.platformFeeCents,
      netCents: acc.netCents + r.totals.netCents,
      capacity: acc.capacity + r.totals.capacity,
      activeHolds: acc.activeHolds + r.totals.activeHolds,
      available: acc.available + r.totals.available,
    }),
    {
      ticketsSold: 0,
      grossCents: 0,
      refundedCents: 0,
      platformFeeCents: 0,
      netCents: 0,
      capacity: 0,
      activeHolds: 0,
      available: 0,
    },
  );

  return (
    <section>
      <div className="page-head">
        <h1>Sales report</h1>
        <p className="muted">
          Earnings after refunds and the 10% platform fee. Select an event for the per-tier
          breakdown.
        </p>
      </div>
      {error && <Alert>{error}</Alert>}
      {!rows && !error && <p className="muted loading">Loading report…</p>}
      {rows && rows.length === 0 && <div className="empty">You have no events yet.</div>}
      {rows && rows.length > 0 && grand && (
        <div className="table-wrap">
          <table className="report">
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col" className="num">
                  Sold
                </th>
                <th scope="col" className="num">
                  On hold
                </th>
                <th scope="col" className="num">
                  Gross
                </th>
                <th scope="col" className="num">
                  Refunded
                </th>
                <th scope="col" className="num">
                  Platform fee
                </th>
                <th scope="col" className="num">
                  Net earnings
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const detail = open[r.eventId];
                return (
                  <Fragment key={r.eventId}>
                    <tr>
                      <th scope="row">
                        <button
                          type="button"
                          className="linkish"
                          aria-expanded={!!detail}
                          onClick={() => void toggle(r.eventId)}
                        >
                          <span className="chev" aria-hidden="true">
                            {detail ? '▾' : '▸'}
                          </span>
                          {r.title}
                        </button>
                        <span className="muted small row-sub">
                          {formatDateTime(r.startsAt)}
                          {r.status !== 'PUBLISHED' && ` (${r.status.toLowerCase()})`}
                        </span>
                      </th>
                      <td className="num">
                        {r.totals.ticketsSold} / {r.totals.capacity}
                      </td>
                      <td className="num">{r.totals.activeHolds}</td>
                      <td className="num">{formatMoney(r.totals.grossCents)}</td>
                      <td className="num">{formatMoney(r.totals.refundedCents)}</td>
                      <td className="num">{formatMoney(r.totals.platformFeeCents)}</td>
                      <td className="num strong">{formatMoney(r.totals.netCents)}</td>
                    </tr>
                    {detail === 'loading' && (
                      <tr className="sub">
                        <td colSpan={7} className="muted">
                          Loading tiers…
                        </td>
                      </tr>
                    )}
                    {detail &&
                      detail !== 'loading' &&
                      detail.tiers.map((t) => (
                        <tr key={t.tierId} className="sub">
                          <th scope="row">
                            {t.name}{' '}
                            <span className="muted small">
                              at {formatMoney(t.priceCents, detail.currency)}
                            </span>
                          </th>
                          <td className="num">
                            {t.ticketsSold} / {t.capacity}
                          </td>
                          <td className="num">{t.activeHolds}</td>
                          <td className="num">{formatMoney(t.grossCents, detail.currency)}</td>
                          <td className="num">{formatMoney(t.refundedCents, detail.currency)}</td>
                          <td className="num">
                            {formatMoney(t.platformFeeCents, detail.currency)}
                          </td>
                          <td className="num">{formatMoney(t.netCents, detail.currency)}</td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">All events</th>
                <td className="num">
                  {grand.ticketsSold} / {grand.capacity}
                </td>
                <td className="num">{grand.activeHolds}</td>
                <td className="num">{formatMoney(grand.grossCents)}</td>
                <td className="num">{formatMoney(grand.refundedCents)}</td>
                <td className="num">{formatMoney(grand.platformFeeCents)}</td>
                <td className="num strong">{formatMoney(grand.netCents)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}
