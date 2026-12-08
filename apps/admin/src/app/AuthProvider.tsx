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
  login: (login: string, password: string, clinic?: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [notice, setNotice] = useState<string | null>(null);
  const [freshLogin, setFreshLogin] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    authApi
      .me(ctrl.signal)
      .then((u) => {
        setUser(u);
        setStatus('authenticated');
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        if (!(e instanceof ApiError) || e.status !== 401) console.error(e);
        setUser(null);
        setStatus('anonymous');
      });
    return () => ctrl.abort();
  }, []);

  useEffect(
    () =>
      onUnauthorized(() => {
        setFreshLogin(false);
        setUser(null);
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
    setStatus('anonymous');
  }, []);

  const value = useMemo(
    () => ({ status, user, notice, freshLogin, login, logout }),
    [status, user, notice, freshLogin, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
