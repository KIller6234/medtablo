import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import * as authApi from '../api/auth.js';
import { onUnauthorized } from '../api/client.js';
import { ApiError } from '../api/errors.js';
import { t } from '../i18n/uk.js';

type Session =
  | { status: 'loading' }
  /** The server could not say who we are: neither signed in nor out. */
  | { status: 'unreachable'; message: string }
  | { status: 'anonymous'; notice: string | null }
  | { status: 'authenticated'; user: authApi.PlatformUser; freshLogin: boolean };

interface AuthState {
  session: Session;
  login: (credentials: authApi.Credentials) => Promise<void>;
  /** Rejects when the server did not confirm: the session cookie is then still valid. */
  logout: () => Promise<void>;
  /** Ends the sessions on every device; rejects when the server did not confirm. */
  logoutAll: () => Promise<void>;
  retry: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setSession({ status: 'loading' });
    authApi
      .me(ctrl.signal)
      .then((user) => setSession({ status: 'authenticated', user, freshLogin: false }))
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
          setSession({ status: 'anonymous', notice: null });
        } else {
          const message = e instanceof ApiError ? e.message : t('common.error');
          setSession({ status: 'unreachable', message });
        }
      });
    return () => ctrl.abort();
  }, [attempt]);

  useEffect(
    () =>
      onUnauthorized(() => setSession({ status: 'anonymous', notice: t('login.sessionExpired') })),
    [],
  );

  const login = useCallback(async (credentials: authApi.Credentials) => {
    const user = await authApi.login(credentials);
    setSession({ status: 'authenticated', user, freshLogin: true });
  }, []);

  const logout = useCallback(async () => {
    await authApi.logout();
    setSession({ status: 'anonymous', notice: null });
  }, []);

  const logoutAll = useCallback(async () => {
    await authApi.logoutAll();
    setSession({ status: 'anonymous', notice: null });
  }, []);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const value = useMemo(
    () => ({ session, login, logout, logoutAll, retry }),
    [session, login, logout, logoutAll, retry],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Whether to offer «Увійти в кабінет»; false outside the provider (isolated component tests). */
export function useCanImpersonate(): boolean {
  const session = useContext(AuthContext)?.session;
  return session?.status === 'authenticated' && authApi.mayImpersonate(session.user);
}

/** Bulk changes are for the platform owner only (the server checks it too). */
export function useIsOwner(): boolean {
  const session = useContext(AuthContext)?.session;
  return session?.status === 'authenticated' && session.user.role === 'owner';
}
