/**
 * One Idempotency-Key per booking, reused for every pay attempt of that booking
 * (retries after a timeout or a 503 can never charge twice). Kept in sessionStorage
 * so a page reload mid-payment still reuses the same key.
 */
const PREFIX = 'pay-key:';
const memory = new Map<string, string>();

export function paymentKeyFor(bookingId: string): string {
  const existing = memory.get(bookingId) ?? readStorage(bookingId);
  if (existing) {
    memory.set(bookingId, existing);
    return existing;
  }
  const key = crypto.randomUUID();
  memory.set(bookingId, key);
  try {
    sessionStorage.setItem(PREFIX + bookingId, key);
  } catch {
    // Storage unavailable (private mode): the in-memory key still covers retries on this page.
  }
  return key;
}

function readStorage(bookingId: string): string | null {
  try {
    return sessionStorage.getItem(PREFIX + bookingId);
  } catch {
    return null;
  }
}
