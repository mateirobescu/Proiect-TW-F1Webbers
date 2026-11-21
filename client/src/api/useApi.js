import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from './client.js';

/**
 * Loads a GET endpoint and exposes loading/error state (architecture.md §8).
 * TanStack Query may replace this later; callers only depend on this shape.
 *
 * @param {string} path Path under `/api/v1`.
 * @returns {{ data: any, loading: boolean, error: Error | null, refetch: () => void }}
 */
export function useApi(path) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState((previous) => ({ ...previous, loading: true, error: null }));

    apiFetch(path, { signal: controller.signal })
      .then((data) => setState({ data, loading: false, error: null }))
      .catch((error) => {
        if (error.name !== 'AbortError') setState({ data: null, loading: false, error });
      });

    return () => controller.abort();
  }, [path, reloadKey]);

  const refetch = useCallback(() => setReloadKey((key) => key + 1), []);
  return { ...state, refetch };
}
