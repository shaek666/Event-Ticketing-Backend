/** Response shapes of the ticketing API (money in integer minor units). */

export type Role = 'CUSTOMER' | 'ORGANIZER' | 'ADMIN';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export type EventStatus = 'DRAFT' | 'PUBLISHED' | 'CANCELLED';

export interface EventSummary {
  id: string;
  title: string;
  description: string | null;
  venue: string;
  venueCapacity: number;
  startsAt: string;
  status: EventStatus;
  minPriceCents: number | null;
  available: number;
}

export interface Tier {
  id: string;
  name: string;
  priceCents: number;
  capacity: number;
  sold: number;
  reserved: number;
  available: number;
}

export interface EventDetail extends Omit<EventSummary, 'minPriceCents' | 'available'> {
  tiers: Tier[];
}

export interface Page<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
}

export type BookingStatus = 'PENDING' | 'PAID' | 'EXPIRED' | 'CANCELLED' | 'REFUNDED';

export interface Booking {
  id: string;
  status: BookingStatus;
  eventId: string;
  tierId: string;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  totalCents: number;
  expiresAt: string;
  promoCode?: string;
  refundCents: number;
  refundedAt?: string;
  refundReason?: string;
}

export interface BookingDetail extends Booking {
  event: { id: string; title: string; startsAt: string; venue: string };
  tier: { id: string; name: string };
}

export interface PayResult {
  booking: Booking;
  payment: { id: string; amountCents: number; createdAt: string };
}

export interface RefundQuote {
  refundable: boolean;
  percent: 0 | 50 | 100;
  refundCents: number;
  reason?: string;
}

export interface ReportTotals {
  ticketsSold: number;
  grossCents: number;
  refundedCents: number;
  platformFeeCents: number;
  netCents: number;
  capacity: number;
  activeHolds: number;
  available: number;
}

export interface EventReportSummary {
  eventId: string;
  title: string;
  status: EventStatus;
  startsAt: string;
  totals: ReportTotals;
}

export interface TierReport {
  tierId: string;
  name: string;
  priceCents: number;
  capacity: number;
  ticketsSold: number;
  activeHolds: number;
  available: number;
  grossCents: number;
  refundedCents: number;
  platformFeeCents: number;
  netCents: number;
}

export interface EventReport {
  eventId: string;
  title: string;
  status: EventStatus;
  startsAt: string;
  currency: string;
  feeBps: number;
  tiers: TierReport[];
  totals: ReportTotals;
}
