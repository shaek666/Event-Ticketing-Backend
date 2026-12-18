/**
 * True for a unique-constraint violation, whether Prisma reports it as P2002 (model API) or only
 * through the pg driver adapter (SQLSTATE 23505, e.g. from a partial unique index).
 */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as {
    code?: string;
    meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
  };
  return e?.code === 'P2002' || e?.meta?.driverAdapterError?.cause?.originalCode === '23505';
}
