import { useEffect, useState } from 'react';

/** Milliseconds left until `expiresAt`, never negative. */
export function remainingMs(expiresAt: string | Date, now: number = Date.now()): number {
  return Math.max(0, new Date(expiresAt).getTime() - now);
}

/** "mm:ss" for a countdown, rounding up so 0:00 only shows once the hold has really expired. */
export function formatCountdown(ms: number): string {
  const totalSeconds = Math.ceil(Math.max(0, ms) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Live countdown to `expiresAt`. Ticks every 250 ms and stops once expired. */
export function useCountdown(expiresAt: string | null | undefined): {
  ms: number;
  expired: boolean;
} {
  const [now, setNow] = useState(() => Date.now());
  const ms = expiresAt ? remainingMs(expiresAt, now) : 0;
  const expired = !!expiresAt && ms === 0;

  useEffect(() => {
    if (!expiresAt || remainingMs(expiresAt) === 0) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (remainingMs(expiresAt, t) === 0) window.clearInterval(id);
    }, 250);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  return { ms, expired };
}
