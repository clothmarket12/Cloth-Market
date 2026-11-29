// dash-11: useRequest — loading flips, error clears at the start of a run
// and on success, and a stale superseded run can never overwrite newer data.
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useRequest } from './useRequest';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useRequest (dash-11)', () => {
  it('flips loading true -> false across a successful run', async () => {
    const { result } = renderHook(() => useRequest<number>());
    expect(result.current.loading).toBe(true);
    await act(async () => {
      await result.current.run(async () => 42);
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBe(42);
    expect(result.current.error).toBeNull();
  });

  it('clears a previous error on the next successful run', async () => {
    const { result } = renderHook(() => useRequest<string>());
    await act(async () => {
      await result.current.run(() => Promise.reject(new Error('down')));
    });
    expect(result.current.error?.message).toBe('down');
    await act(async () => {
      await result.current.run(async () => 'ok');
    });
    expect(result.current.error).toBeNull();
    expect(result.current.data).toBe('ok');
  });

  it('clears the error at the START of a run (a failed poll never leaves a stale banner)', async () => {
    const { result } = renderHook(() => useRequest<string>());
    await act(async () => {
      await result.current.run(() => Promise.reject(new Error('down')));
    });
    expect(result.current.error?.message).toBe('down');
    const gate = deferred<string>();
    let inFlight: Promise<string | null>;
    act(() => {
      inFlight = result.current.run(() => gate.promise);
    });
    // The new run began: the stale banner is already gone while it is in flight.
    expect(result.current.error).toBeNull();
    await act(async () => {
      gate.resolve('fresh');
      await inFlight!;
    });
    expect(result.current.data).toBe('fresh');
  });

  it('ignores a stale superseded run result', async () => {
    const { result } = renderHook(() => useRequest<string>());
    const slow = deferred<string>();
    let first: Promise<string | null>;
    act(() => {
      first = result.current.run(() => slow.promise);
    });
    await act(async () => {
      await result.current.run(async () => 'newest');
    });
    expect(result.current.data).toBe('newest');
    // The older request settles last — it must not clobber the newer data.
    await act(async () => {
      slow.resolve('stale');
      expect(await first!).toBeNull();
    });
    expect(result.current.data).toBe('newest');
  });
});
