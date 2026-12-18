interface PrismaLikeError {
  code?: string;
  meta?: { driverAdapterError?: { cause?: { originalCode?: string; kind?: string } } };
}

/**
 * True for a unique-constraint violation, whether Prisma reports it as P2002 (model API) or only
 * through the pg driver adapter (SQLSTATE 23505, e.g. from a partial unique index).
 */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as PrismaLikeError;
  return e?.code === 'P2002' || e?.meta?.driverAdapterError?.cause?.originalCode === '23505';
}

/**
 * True when Postgres aborted the transaction as a deadlock victim (40P01) or for a serialization
 * failure (40001). The pg adapter reports both as P2034 / TransactionWriteConflict; retrying the
 * whole transaction is safe.
 */
export function isRetryableTxError(err: unknown): boolean {
  const e = err as PrismaLikeError;
  const cause = e?.meta?.driverAdapterError?.cause;
  return (
    e?.code === 'P2034' ||
    cause?.kind === 'TransactionWriteConflict' ||
    cause?.originalCode === '40P01' ||
    cause?.originalCode === '40001'
  );
}

/** True when Prisma could not start the interactive transaction in time, or it timed out (P2028). */
export function isTxTimeout(err: unknown): boolean {
  return (err as PrismaLikeError)?.code === 'P2028';
}
