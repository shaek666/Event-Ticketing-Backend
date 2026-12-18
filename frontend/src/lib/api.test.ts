import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  endSession,
  getAccessToken,
  onSessionChange,
  refreshSession,
  request,
  setSession,
} from './api';

const user = {
  id: 'u1',
  email: 'alice@demo.test',
  name: 'Alice',
  role: 'CUSTOMER' as const,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('request()', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    setSession({ accessToken: 'old', user });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  const authOf = (call: unknown[]) =>
    (call[1] as RequestInit & { headers: Record<string, string> }).headers.Authorization;
  const urlOf = (call: unknown[]) => call[0] as string;

  it('sends the in-memory access token and parses JSON', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: true }));
    await expect(request('/bookings/me')).resolves.toEqual({ ok: true });
    expect(urlOf(fetchMock.mock.calls[0])).toBe('/api/v1/bookings/me');
    expect(authOf(fetchMock.mock.calls[0])).toBe('Bearer old');
  });

  it('on 401 refreshes once and retries with the new token', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { message: 'expired' }))
      .mockResolvedValueOnce(json(200, { accessToken: 'new', user }))
      .mockResolvedValueOnce(json(200, { items: [] }));

    await expect(request('/bookings/me')).resolves.toEqual({ items: [] });
    expect(fetchMock.mock.calls.map(urlOf)).toEqual([
      '/api/v1/bookings/me',
      '/api/v1/auth/refresh',
      '/api/v1/bookings/me',
    ]);
    expect((fetchMock.mock.calls[1][1] as RequestInit).credentials).toBe('include');
    expect(authOf(fetchMock.mock.calls[2])).toBe('Bearer new');
    expect(getAccessToken()).toBe('new');
  });

  it('shares one in-flight refresh between concurrent 401s (single-flight)', async () => {
    const refresh = deferred<Response>();
    fetchMock.mockImplementation(
      (url: string, init: RequestInit & { headers: Record<string, string> }) => {
        if (url.endsWith('/auth/refresh')) return refresh.promise;
        return Promise.resolve(
          init.headers.Authorization === 'Bearer new'
            ? json(200, { url })
            : json(401, { message: 'expired' }),
        );
      },
    );

    const all = Promise.all([request('/a'), request('/b'), request('/c')]);
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.filter((c) => urlOf(c).endsWith('/auth/refresh'))).toHaveLength(
        1,
      ),
    );
    refresh.resolve(json(200, { accessToken: 'new', user }));

    await expect(all).resolves.toEqual([
      { url: '/api/v1/a' },
      { url: '/api/v1/b' },
      { url: '/api/v1/c' },
    ]);
    expect(fetchMock.mock.calls.filter((c) => urlOf(c).endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('does not refresh again when another request already got a new token', async () => {
    setSession({ accessToken: 'stale', user });
    fetchMock.mockImplementationOnce(async () => {
      setSession({ accessToken: 'fresh', user }); // a concurrent refresh finished meanwhile
      return json(401, {});
    });
    fetchMock.mockResolvedValueOnce(json(200, { ok: 1 }));

    await expect(request('/x')).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authOf(fetchMock.mock.calls[1])).toBe('Bearer fresh');
  });

  it('logs out when the refresh fails and surfaces the 401', async () => {
    const seen: unknown[] = [];
    const off = onSessionChange((s) => seen.push(s));
    fetchMock
      .mockResolvedValueOnce(json(401, { message: 'Invalid token' }))
      .mockResolvedValueOnce(json(401, { message: 'Refresh token reused' }));

    const err = await request('/bookings/me').catch((e: unknown) => e);
    off();
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2); // no retry without a new token
    expect(getAccessToken()).toBeNull();
    expect(seen).toContain(null);
  });

  it('retries only once even if the retried request is 401 again', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, {}))
      .mockResolvedValueOnce(json(200, { accessToken: 'new', user }))
      .mockResolvedValueOnce(json(401, { message: 'still no' }));
    await expect(request('/x')).rejects.toMatchObject({
      status: 401,
      message: 'still no',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getAccessToken()).toBeNull();
  });

  it('never tries to refresh for /auth/* calls (bad login is just an error)', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { message: 'Invalid email or password' }));
    await expect(request('/auth/login', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 401,
      message: 'Invalid email or password',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps API error bodies to ApiError with the API message', async () => {
    fetchMock.mockResolvedValueOnce(
      json(409, {
        statusCode: 409,
        error: 'Conflict',
        message: 'Not enough tickets available',
        requestId: 'r1',
      }),
    );
    await expect(request('/bookings', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 409,
      message: 'Not enough tickets available',
      requestId: 'r1',
    });

    fetchMock.mockResolvedValueOnce(
      json(400, {
        message: ['quantity must not be greater than 10', 'tierId must be a UUID'],
      }),
    );
    await expect(request('/bookings', { method: 'POST', body: {} })).rejects.toMatchObject({
      message: 'quantity must not be greater than 10. tierId must be a UUID',
    });
  });

  it('returns undefined for 204 and a friendly error when the network is down', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(request('/x', { method: 'POST' })).resolves.toBeUndefined();

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(request('/x')).rejects.toMatchObject({ status: 0 });
  });

  it('refreshSession() resolves null and clears the session when there is no cookie', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { message: 'Missing refresh token' }));
    await expect(refreshSession()).resolves.toBeNull();
    expect(getAccessToken()).toBeNull();
  });

  describe('refresh failures', () => {
    const refreshCalls = () =>
      fetchMock.mock.calls.filter((c) => urlOf(c).endsWith('/auth/refresh'));

    it('refresh 401 logs out', async () => {
      fetchMock
        .mockResolvedValueOnce(json(401, { message: 'expired' }))
        .mockResolvedValueOnce(json(401, { message: 'Refresh token reused' }));
      await expect(request('/bookings/me')).rejects.toMatchObject({ status: 401 });
      expect(getAccessToken()).toBeNull();
    });

    it('refresh 403 logs out', async () => {
      fetchMock.mockResolvedValueOnce(json(403, { message: 'Forbidden' }));
      await expect(refreshSession()).resolves.toBeNull();
      expect(getAccessToken()).toBeNull();
    });

    it('refresh 429 keeps the session and surfaces a wait-a-moment error', async () => {
      fetchMock
        .mockResolvedValueOnce(json(401, { message: 'expired' }))
        .mockResolvedValueOnce(json(429, { message: 'ThrottlerException: Too Many Requests' }));
      await expect(request('/bookings/me')).rejects.toMatchObject({
        status: 429,
        message: 'Too many requests. Please wait a moment and try again.',
      });
      expect(getAccessToken()).toBe('old');
      expect(refreshCalls()).toHaveLength(1);
    });

    it('refresh 503 keeps the session', async () => {
      fetchMock
        .mockResolvedValueOnce(json(401, { message: 'expired' }))
        .mockResolvedValueOnce(json(503, { message: 'Service unavailable' }));
      await expect(request('/bookings/me')).rejects.toMatchObject({ status: 503 });
      expect(getAccessToken()).toBe('old');
    });

    it('refresh network failure keeps the session', async () => {
      fetchMock
        .mockResolvedValueOnce(json(401, { message: 'expired' }))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await expect(request('/bookings/me')).rejects.toMatchObject({ status: 0 });
      expect(getAccessToken()).toBe('old');
    });
  });

  describe('endSession (logout)', () => {
    it('a refresh resolving after logout cannot bring the session back', async () => {
      const refresh = deferred<Response>();
      fetchMock.mockImplementation((url: string) =>
        url.endsWith('/auth/refresh')
          ? refresh.promise
          : Promise.resolve(new Response(null, { status: 204 })),
      );
      const pending = refreshSession();
      await endSession();
      refresh.resolve(json(200, { accessToken: 'resurrected', user }));
      await expect(pending).resolves.toBeNull();
      expect(getAccessToken()).toBeNull();
    });

    it('does not reject when the logout call fails', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await expect(endSession()).resolves.toBeUndefined();
      expect(getAccessToken()).toBeNull();
    });
  });
});
