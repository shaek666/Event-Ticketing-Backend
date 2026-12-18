import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BookingStatus, type Booking } from '../generated/prisma/client.js';

/** What the API returns for a booking. Money is in minor units (cents). */
export class BookingView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: BookingStatus }) status!: BookingStatus;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid' }) tierId!: string;
  @ApiProperty({ minimum: 1, maximum: 10 }) quantity!: number;
  @ApiProperty() unitPriceCents!: number;
  @ApiProperty() discountCents!: number;
  @ApiProperty() totalCents!: number;
  @ApiProperty({ type: String, format: 'date-time' }) expiresAt!: Date;
  @ApiPropertyOptional({ description: 'Applied promo code, upper-cased' }) promoCode?: string;
  @ApiProperty({ description: 'Amount refunded; 0 unless REFUNDED' }) refundCents!: number;
  @ApiPropertyOptional({ type: String, format: 'date-time' }) refundedAt?: Date;
  @ApiPropertyOptional({ description: 'CUSTOMER or EVENT_CANCELLED' }) refundReason?: string;
}

class BookingEventSummary {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, format: 'date-time' }) startsAt!: Date;
  @ApiProperty() venue!: string;
}

class BookingTierSummary {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

/** A booking with its event and tier details, as listed in My Bookings. */
export class BookingDetailView extends BookingView {
  @ApiProperty({ type: BookingEventSummary }) event!: BookingEventSummary;
  @ApiProperty({ type: BookingTierSummary }) tier!: BookingTierSummary;
}

export class BookingPage {
  @ApiProperty({ type: [BookingDetailView] }) items!: BookingDetailView[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}

export class RefundQuoteView {
  @ApiProperty() refundable!: boolean;
  @ApiProperty({ enum: [0, 50, 100] }) percent!: 0 | 50 | 100;
  @ApiProperty() refundCents!: number;
  @ApiPropertyOptional() reason?: string;
}

export type BookingWithDetails = Booking & {
  promoCode?: { code: string } | null;
  event: { id: string; title: string; startsAt: Date; venue: string };
  tier: { id: string; name: string };
};

export function toBookingDetailView(b: BookingWithDetails): BookingDetailView {
  return {
    ...toBookingView(b),
    event: {
      id: b.event.id,
      title: b.event.title,
      startsAt: b.event.startsAt,
      venue: b.event.venue,
    },
    tier: { id: b.tier.id, name: b.tier.name },
  };
}

export function toBookingView(b: Booking & { promoCode?: { code: string } | null }): BookingView {
  return {
    id: b.id,
    status: b.status,
    eventId: b.eventId,
    tierId: b.tierId,
    quantity: b.quantity,
    unitPriceCents: b.unitPriceCents,
    discountCents: b.discountCents,
    totalCents: b.totalCents,
    expiresAt: b.expiresAt,
    refundCents: b.refundCents,
    ...(b.refundedAt ? { refundedAt: b.refundedAt } : {}),
    ...(b.refundReason ? { refundReason: b.refundReason } : {}),
    ...(b.promoCode ? { promoCode: b.promoCode.code } : {}),
  };
}
