import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../api/client.js';

const AuthContext = createContext(null);

/**
 * Knows who is signed in. The session itself lives in an httpOnly cookie that
 * scripts cannot read, so the API is asked once when the page loads.
 */
export function AuthProvider({ children }) {
  const [state, setState] = useState({ user: null, loading: true });

  useEffect(() => {
    const controller = new AbortController();
    apiFetch('/auth/me', { signal: controller.signal })
      .then(({ user }) => setState({ user, loading: false }))
      .catch((error) => {
        // Unreachable API: carry on as a guest; the pages show their own errors.
        if (error.name !== 'AbortError') setState({ user: null, loading: false });
      });
    return () => controller.abort();
  }, []);

  const enter = useCallback(async (path, body) => {
    const { user } = await apiFetch(path, { method: 'POST', body });
    setState({ user, loading: false });
  }, []);

  const value = useMemo(
    () => ({
      ...state,
      login: (credentials) => enter('/auth/login', credentials),
      register: (account) => enter('/auth/register', account),
      logout: async () => {
        await apiFetch('/auth/logout', { method: 'POST' });
        setState({ user: null, loading: false });
      },
    }),
    [state, enter],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

/**
 * @returns {{ user: { id: string, email: string, firstName: string, lastName: string, role: string } | null, loading: boolean,
 *   login: Function, register: Function, logout: Function }}
 */
export function useAuth() {
  return useContext(AuthContext);
}
