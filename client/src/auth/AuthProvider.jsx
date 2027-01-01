import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, apiFetch } from '../api/client.js';

const AuthContext = createContext(null);

/**
 * Knows who is signed in, and if visitors may create an account (FR-M4). The session itself lives in an httpOnly cookie that
 * scripts cannot read, so the API is asked once when the page loads.
 */
export function AuthProvider({ children }) {
  const [state, setState] = useState({ user: null, registrationOpen: true, loading: true });
  const change = useCallback((changes) => setState((previous) => ({ ...previous, ...changes })), []);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch('/auth/me', { signal: controller.signal })
      .then(({ user, registrationOpen }) => change({ user, registrationOpen, loading: false }))
      .catch((error) => {
        // Unreachable API: carry on as a guest; the pages show their own errors.
        if (error.name !== 'AbortError') change({ user: null, loading: false });
      });
    return () => controller.abort();
  }, [change]);

  const enter = useCallback(async (path, body) => {
    const { user } = await apiFetch(path, { method: 'POST', body });
    change({ user });
  }, [change]);

  const value = useMemo(
    () => ({
      ...state,
      login: (credentials) => enter('/auth/login', credentials),
      register: async (account) => {
        try {
          await enter('/auth/register', account);
        } catch (error) {
          // Closed while the form was open: the page then says so itself.
          if (error instanceof ApiError && error.code === 'REGISTRATION_CLOSED') change({ registrationOpen: false });
          throw error;
        }
      },
      setRegistrationOpen: (registrationOpen) => change({ registrationOpen }),
      logout: async () => {
        await apiFetch('/auth/logout', { method: 'POST' });
        change({ user: null });
      },
    }),
    [state, enter, change],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

/**
 * @returns {{ user: { id: string, email: string, firstName: string, lastName: string, role: string } | null,
 *   registrationOpen: boolean, loading: boolean, login: Function, register: Function, logout: Function,
 *   setRegistrationOpen: (open: boolean) => void }}
 */
export function useAuth() {
  return useContext(AuthContext);
}
