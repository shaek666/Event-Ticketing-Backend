import { useCallback, useEffect, useState } from 'react';

interface Settled<T> {
  load: unknown;
  version: number;
  data?: T;
  error?: unknown;
}

/**
 * Load data for a page. `load` must be memoised (useCallback); it re-runs when it changes
 * or when `reload()` is called. The previous data stays visible while a reload is in flight.
 */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<Settled<T>>({ load: null, version: -1 });

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal).then(
      (data) => {
        if (!ctrl.signal.aborted) setState({ load, version, data });
      },
      (error: unknown) => {
        if (!ctrl.signal.aborted) setState((s) => ({ load, version, data: s.data, error }));
      },
    );
    return () => ctrl.abort();
  }, [load, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const setData = useCallback((data: T) => setState((s) => ({ ...s, data, error: undefined })), []);
  const loading = state.load !== load || state.version !== version;

  return { data: state.data, error: state.error, loading, reload, setData };
}
