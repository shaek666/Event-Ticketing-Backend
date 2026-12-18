import { type Logger, ServiceUnavailableException } from '@nestjs/common';
import { isRetryableTxError, isTxTimeout } from './prisma-errors.js';

/** Extra attempts after a deadlock or serialization failure. */
export const TX_RETRIES = 2;

/**
 * Re-runs a transaction Postgres aborted as a deadlock victim or for a serialization failure
 * (a short jittered pause first), and maps exhausted retries or a transaction timeout to 503.
 */
export async function withTxRetry<T>(
  run: () => Promise<T>,
  logger: Logger,
  busyMessage: string,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (isRetryableTxError(err) && attempt < TX_RETRIES) {
        logger.warn(`Transaction aborted (attempt ${attempt + 1}), retrying`);
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
        continue;
      }
      if (isRetryableTxError(err) || isTxTimeout(err)) {
        logger.warn(`Transaction gave up: ${(err as Error).message}`);
        throw new ServiceUnavailableException(busyMessage);
      }
      throw err;
    }
  }
}
