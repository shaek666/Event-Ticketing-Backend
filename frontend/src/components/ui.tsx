import { formatCountdown, useCountdown } from '../lib/countdown';
import type { BookingStatus } from '../lib/types';

const STATUS_LABEL: Record<BookingStatus, string> = {
  PENDING: 'On hold',
  PAID: 'Paid',
  EXPIRED: 'Expired',
  CANCELLED: 'Cancelled',
  REFUNDED: 'Refunded',
};

export function StatusBadge({ status }: { status: BookingStatus }) {
  return <span className={`badge badge-${status.toLowerCase()}`}>{STATUS_LABEL[status]}</span>;
}

export function Alert({
  tone = 'error',
  children,
}: {
  tone?: 'error' | 'info' | 'success';
  children: React.ReactNode;
}) {
  return (
    <div className={`alert alert-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

/** Remaining hold time, e.g. "9:59 left to pay". */
export function HoldTimer({ expiresAt }: { expiresAt: string }) {
  const { ms, expired } = useCountdown(expiresAt);
  if (expired) return <span className="timer timer-expired">Hold expired</span>;
  return (
    <span className={`timer${ms < 60_000 ? ' timer-urgent' : ''}`}>
      {formatCountdown(ms)}
      <span className="timer-label"> left to pay</span>
    </span>
  );
}
