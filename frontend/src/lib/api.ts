/**
 * Small fetch wrapper for the ticketing API.
 *
 * - The access token lives in memory only. The refresh token is an httpOnly cookie
 *   scoped to /api/v1/auth, so it is sent automatically on POST /auth/refresh.
 * - On a 401 the client refreshes once and retries the request once. The refresh is
 *   single-flight: concurrent 401s share one in-flight refresh, so the same refresh
 *   token is never presented twice (the API treats reuse as theft and revokes the family).
 */
import type { User } from './types';

export const API_BASE = '/api/v1';

export class ApiError extends Error {
  readonly status: number;
  readonly requestId?: string;

  constructor(status: number, message: string, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.requestId = requestId;
  }
}

export interface Session {
  accessToken: string;
  user: User;
}

type SessionListener = (session: Session | null) => void;

let accessToken: string | null = null;
/** Bumped on every session change, so a refresh that resolves later cannot overwrite it. */
let generation = 0;
let refreshInFlight: Promise<Session | null> | null = null;
const listeners = new Set<SessionListener>();

export function getAccessToken(): string | null {
  return accessToken;
}

export function setSession(session: Session | null): void {
  generation += 1;
  accessToken = session?.accessToken ?? null;
  for (const listener of listeners) listener(session);
}

/** Subscribe to session changes (login, refresh, logout, refresh failure). */
export function onSessionChange(listener: SessionListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Exchange the refresh cookie for a new access token. Concurrent callers share one request.
 * - Resolves to the new session on success.
 * - Resolves to null and clears the session when the API rejects the cookie (401/403:
 *   missing, expired or revoked).
 * - Rejects with an ApiError and keeps the current session on transient failures
 *   (429 throttled, 5xx, network down), so a blip does not sign the user out.
 * - Resolves to null without touching the session if the session changed meanwhile
 *   (e.g. the user signed out while the refresh was in flight).
 */
export function refreshSession(): Promise<Session | null> {
  if (!refreshInFlight) {
    refreshInFlight = doRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function doRefresh(): Promise<Session | null> {
  const startedAt = generation;
  const res = await send('/auth/refresh', { method: 'POST' }, null);
  if (generation !== startedAt) return null; // signed out or in again meanwhile: ignore

  if (res.status === 401 || res.status === 403) {
    setSession(null);
    return null;
  }
  if (!res.ok) return parse<never>(res); // throws ApiError; the session is kept

  const session = (await res.json()) as Session;
  if (generation !== startedAt) return null;
  setSession(session);
  return session;
}

/**
 * Sign out: drop the in-memory session first (so an in-flight refresh resolving later is
 * ignored), then ask the API to revoke the refresh token. A failed logout call is not an
 * error for the user: the local session is already gone.
 */
export async function endSession(): Promise<void> {
  setSession(null);
  try {
    await fetch(`${API_BASE}/auth/logout`, { method: 'POST', credentials: 'include' });
  } catch {
    // Network failure: the cookie expires on its own; nothing to show.
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const tokenUsed = accessToken;
  let res = await send(path, options, tokenUsed);

  if (res.status === 401 && !path.startsWith('/auth/')) {
    // Another request may already have refreshed while this one was in flight.
    // A transient refresh failure (429, 5xx, network) throws here and keeps the session.
    let token = accessToken !== tokenUsed ? accessToken : null;
    if (!token) token = (await refreshSession())?.accessToken ?? null;
    if (token) {
      res = await send(path, options, token);
      if (res.status === 401) setSession(null); // a fresh token was rejected too
    }
  }

  return parse<T>(res);
}

async function send(
  path: string,
  options: RequestOptions,
  token: string | null,
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    return await fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: 'include',
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data: unknown = text ? safeJson(text) : undefined;
  if (res.ok) return data as T;

  const body = (data ?? {}) as { message?: unknown; requestId?: string };
  throw new ApiError(res.status, errorMessage(res.status, body.message), body.requestId);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorMessage(status: number, message: unknown): string {
  if (status === 429) return 'Too many requests. Please wait a moment and try again.';
  if (Array.isArray(message) && message.length > 0) return message.join('. ');
  if (typeof message === 'string' && message.length > 0) return message;
  if (status === 503) return 'The service is busy. Please try again.';
  if (status >= 500) return 'Something went wrong on our side. Please try again.';
  return `Request failed (${status})`;
}

/** Message to show for an unknown thrown value. */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Something went wrong. Please try again.';
}
