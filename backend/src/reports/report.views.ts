import { ApiProperty } from '@nestjs/swagger';
import { EventStatus } from '../generated/prisma/client.js';

export class MoneyTotals {
  @ApiProperty({ example: 5 }) ticketsSold!: number;
  @ApiProperty({ example: 16800, description: 'PAID + REFUNDED booking totals' })
  grossCents!: number;
  @ApiProperty({ example: 1000 }) refundedCents!: number;
  @ApiProperty({ example: 1580, description: 'Platform fee, computed per tier then summed' })
  platformFeeCents!: number;
  @ApiProperty({ example: 14220, description: 'gross - refunded - platform fee' })
  netCents!: number;
}

export class TierReport extends MoneyTotals {
  @ApiProperty({ format: 'uuid' }) tierId!: string;
  @ApiProperty({ example: 'VIP' }) name!: string;
  @ApiProperty({ example: 5000 }) priceCents!: number;
  @ApiProperty({ example: 10 }) capacity!: number;
  @ApiProperty({ example: 2, description: 'Quantity of unexpired PENDING bookings' })
  activeHolds!: number;
  @ApiProperty({ example: 8, description: 'capacity - sold - reserved' }) available!: number;
}

export class EventTotals extends MoneyTotals {
  @ApiProperty({ example: 100 }) capacity!: number;
  @ApiProperty({ example: 80 }) activeHolds!: number;
  @ApiProperty({ example: 80 }) available!: number;
}

export class EventReport {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: EventStatus }) status!: EventStatus;
  @ApiProperty({ type: String, format: 'date-time' }) startsAt!: Date;
  @ApiProperty({ example: 'BDT' }) currency!: string;
  @ApiProperty({ example: 1000, description: 'Platform fee in basis points' }) feeBps!: number;
  @ApiProperty({ type: [TierReport] }) tiers!: TierReport[];
  @ApiProperty({ type: EventTotals }) totals!: EventTotals;
}

export class EventSummary {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: EventStatus }) status!: EventStatus;
  @ApiProperty({ type: String, format: 'date-time' }) startsAt!: Date;
  @ApiProperty({ type: EventTotals }) totals!: EventTotals;
}
