import { ConflictException } from '@nestjs/common';

export const ALREADY_PAID = 'Booking already paid';

/** Thrown when a pay finds the booking already PAID; lets the pay race handler detect it by type. */
export class AlreadyPaidException extends ConflictException {
  constructor() {
    super(ALREADY_PAID);
  }
}
