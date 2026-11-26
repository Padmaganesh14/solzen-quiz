import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { LoginInput, Role, SessionUser } from '@portal/shared';
import { api, ApiError, apiRequest } from './api';

interface AuthState {
  user: SessionUser | null;
  loading: boolean;
  login: (input: LoginInput) => Promise<SessionUser>;
  loginWithGoogle: (input: { role: Role; credential: string; rememberMe: boolean }) => Promise<SessionUser>;
  logout: () => Promise<void>;
  setUser: (user: SessionUser) => void;
}

const AuthContext = createContext<AuthState | null>(null);
const ME_KEY = ['auth', 'me'];

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ME_KEY,
    queryFn: async () => {
      try {
        const res = await api.get<{ user: SessionUser }>('/auth/me');
        return res.user;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return null;
        throw err;
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
  });

  const setUser = useCallback((user: SessionUser) => qc.setQueryData(ME_KEY, user), [qc]);
  // Drop another account's cached data, but keep the auth queries so guards never see a transient "logged out" state.
  const clearUserData = useCallback(() => qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' }), [qc]);

  const login = useCallback(
    async (input: LoginInput) => {
      const res = await apiRequest<{ user: SessionUser }>('/auth/login', { method: 'POST', body: input, noRefresh: true });
      clearUserData();
      setUser(res.user);
      return res.user;
    },
    [clearUserData, setUser],
  );

  const loginWithGoogle = useCallback(
    async (input: { role: Role; credential: string; rememberMe: boolean }) => {
      const res = await apiRequest<{ user: SessionUser }>('/auth/google', { method: 'POST', body: input, noRefresh: true });
      clearUserData();
      setUser(res.user);
      return res.user;
    },
    [clearUserData, setUser],
  );

  const logout = useCallback(async () => {
    await apiRequest('/auth/logout', { method: 'POST', noRefresh: true }).catch(() => undefined);
    clearUserData();
    qc.setQueryData(ME_KEY, null);
  }, [qc, clearUserData]);

  const value = useMemo<AuthState>(
    () => ({ user: me.data ?? null, loading: me.isLoading, login, loginWithGoogle, logout, setUser }),
    [me.data, me.isLoading, login, loginWithGoogle, logout, setUser],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
