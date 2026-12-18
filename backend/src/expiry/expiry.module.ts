import { Module } from '@nestjs/common';
import { ExpiryQueue } from './expiry.queue.js';

@Module({
  providers: [ExpiryQueue],
  exports: [ExpiryQueue],
})
export class ExpiryModule {}
