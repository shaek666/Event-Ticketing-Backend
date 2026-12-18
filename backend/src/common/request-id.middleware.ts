import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns the incoming `x-request-id` when it is a UUID, otherwise a fresh one. */
export function resolveRequestId(incoming: string | string[] | undefined): string {
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  return candidate && UUID_RE.test(candidate) ? candidate : randomUUID();
}

/** Assigns `req.id` and echoes it as the `x-request-id` response header. */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const id = (req.id as string | undefined) ?? resolveRequestId(req.headers['x-request-id']);
  req.id = id;
  res.setHeader('x-request-id', id);
  next();
}
