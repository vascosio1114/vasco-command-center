import { useEffect, useState } from 'react';

/** Used by the usage/schedule tabs; starts reads only when visible and discards late results. */
export function useCommandCenterData<T>(active: boolean, read: () => Promise<Response>) {
  // Retains the latest successful tab payload and the loading/error state for that read.
  const [result, setResult] = useState<{ data: T | null; state: 'loading' | 'ready' | 'error' }>({ data: null, state: 'loading' });
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    void (async () => {
      try {
        const response = await read();
        if (!response.ok) throw new Error('unavailable');
        const data = await response.json() as T;
        if (!disposed) setResult({ data, state: 'ready' });
      } catch {
        if (!disposed) setResult({ data: null, state: 'error' });
      }
    })();
    return () => { disposed = true; };
  }, [active, read]);
  return result;
}
