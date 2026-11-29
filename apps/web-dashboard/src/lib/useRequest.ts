import { useCallback, useRef, useState } from 'react';

export interface RequestError {
  message: string;
  code?: string;
}

export interface RequestState<T> {
  data: T | null;
  loading: boolean;
  error: RequestError | null;
  run: (fn: () => Promise<T>) => Promise<T | null>; // resolves null when superseded
  reportError: (e: unknown) => void;
}

// dash-11: shared loading/error/data state. Last run issued wins (sequence
// guard); error is cleared at the START of every run and on success, so a
// failed poll never leaves a stale banner above working data.
export function useRequest<T>(): RequestState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<RequestError | null>(null);
  const reqId = useRef(0);

  const run = useCallback(async (fn: () => Promise<T>) => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fn();
      if (id === reqId.current) {
        setData(result);
        setError(null);
      }
      return id === reqId.current ? result : null;
    } catch (e) {
      if (id === reqId.current) {
        const err = e as { code?: string };
        setError({
          message: e instanceof Error ? e.message : String(e),
          code: typeof err.code === 'string' ? err.code : undefined
        });
      }
      return null;
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, []);

  const reportError = useCallback((e: unknown) => {
    const err = e as { code?: string };
    setError({
      message: e instanceof Error ? e.message : String(e),
      code: typeof err.code === 'string' ? err.code : undefined
    });
  }, []);

  return { data, loading, error, run, reportError };
}
