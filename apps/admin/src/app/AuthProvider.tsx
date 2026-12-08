import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { PublicUser } from '@medtablo/shared';
import * as authApi from '../api/auth.js';
import { ApiError } from '../api/errors.js';
import { onUnauthorized } from '../api/client.js';
import { t } from '../i18n/uk.js';

export type AuthStatus = 'loading' | 'anonymous' | 'authenticated';

interface AuthState {
  status: AuthStatus;
  user: PublicUser | null;
  /** Message for the login screen (e.g. session expired). */
  notice: string | null;
  /** True when the current session started with a login in this page (not a reload). */
  freshLogin: boolean;
  /** Set while the session is a support one (a platform user acting as the owner). */
  impersonation: authApi.Impersonation | null;
  /** Asks the server who we are again (after the ticket exchange). */
  refresh: () => void;
  /** Ends the support session; rejects when the server did not confirm. */
  endImpersonation: () => Promise<void>;
  login: (login: string, password: string, clinic?: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [notice, setNotice] = useState<string | null>(null);
  const [freshLogin, setFreshLogin] = useState(false);
  const [impersonation, setImpersonation] = useState<authApi.Impersonation | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    authApi
      .me(ctrl.signal)
      .then(({ user: u, impersonation: imp }) => {
        setUser(u);
        setImpersonation(imp);
        setStatus('authenticated');
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        if (!(e instanceof ApiError) || e.status !== 401) console.error(e);
        setUser(null);
        setImpersonation(null);
        setStatus('anonymous');
      });
    return () => ctrl.abort();
  }, [attempt]);

  const refresh = useCallback(() => {
    setStatus('loading');
    setAttempt((n) => n + 1);
  }, []);

  const endImpersonation = useCallback(async () => {
    await authApi.endImpersonation();
    setNotice(null);
    setFreshLogin(false);
    setUser(null);
    setImpersonation(null);
    setStatus('anonymous');
  }, []);

  useEffect(
    () =>
      onUnauthorized(() => {
        setFreshLogin(false);
        setUser(null);
        setImpersonation(null);
        setStatus('anonymous');
        setNotice(t('login.sessionExpired'));
      }),
    [],
  );

  const login = useCallback(async (loginName: string, password: string, clinic?: string) => {
    const u = await authApi.login({
      login: loginName,
      password,
      ...(clinic ? { clinic } : {}),
    });
    setNotice(null);
    setFreshLogin(true);
    setUser(u);
    setImpersonation(null);
    setStatus('authenticated');
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch (e) {
      console.error(e);
    }
    setNotice(null);
    setFreshLogin(false);
    setUser(null);
    setImpersonation(null);
    setStatus('anonymous');
  }, []);

  const value = useMemo(
    () => ({
      status,
      user,
      notice,
      freshLogin,
      impersonation,
      refresh,
      endImpersonation,
      login,
      logout,
    }),
    [status, user, notice, freshLogin, impersonation, refresh, endImpersonation, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** The support session, or null: also null outside the provider (isolated component tests). */
export function useImpersonation(): authApi.Impersonation | null {
  return useContext(AuthContext)?.impersonation ?? null;
}
