/** Display helpers. Money arrives as integer minor units; the only float step is the display division. */

export const CURRENCY: string = import.meta.env.VITE_CURRENCY ?? 'BDT';

const moneyFormatters = new Map<string, Intl.NumberFormat>();

export function formatMoney(minorUnits: number, currency: string = CURRENCY): string {
  let fmt = moneyFormatters.get(currency);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-BD', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    moneyFormatters.set(currency, fmt);
  }
  return fmt.format(minorUnits / 100);
}

const dateFmt = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatDateTime(iso: string): string {
  return dateFmt.format(new Date(iso));
}

const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'short' });

/** Parts for the calendar block in event lists. */
export function dateParts(iso: string): { day: string; month: string } {
  const d = new Date(iso);
  return { day: String(d.getDate()), month: monthFmt.format(d) };
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
