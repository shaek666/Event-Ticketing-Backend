import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  API_BASE,
  onSessionChange,
  refreshSession,
  request,
  setSession,
  type Session,
} from './lib/api';
import type { User } from './lib/types';

interface AuthState {
  /** False until the silent refresh on page load has finished. */
  ready: boolean;
  user: User | null;
  login(email: string, password: string): Promise<User>;
  register(name: string, email: string, password: string): Promise<User>;
  logout(): Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const unsubscribe = onSessionChange((s) => setUser(s?.user ?? null));
    // Restore the session from the refresh cookie, if there is one.
    void refreshSession().finally(() => setReady(true));
    return unsubscribe;
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const session = await request<Session>('/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    setSession(session);
    return session.user;
  }, []);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const session = await request<Session>('/auth/register', {
      method: 'POST',
      body: { name, email, password },
    });
    setSession(session);
    return session.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
      });
    } finally {
      setSession(null);
    }
  }, []);

  const value = useMemo(
    () => ({ ready, user, login, register, logout }),
    [ready, user, login, register, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
