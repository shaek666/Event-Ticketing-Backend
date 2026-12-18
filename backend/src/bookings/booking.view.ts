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
    ...(b.promoCode ? { promoCode: b.promoCode.code } : {}),
  };
}
