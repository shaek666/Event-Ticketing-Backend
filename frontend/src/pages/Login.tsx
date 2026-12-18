import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth';
import { Alert } from '../components/ui';
import { describeError } from '../lib/api';
import type { User } from '../lib/types';

function homeFor(user: User): string {
  return user.role === 'CUSTOMER' ? '/' : '/organizer';
}

/** Where to go after signing in: back to where the user came from, if that page is for them. */
function destination(user: User, from: string | undefined): string {
  if (!from) return homeFor(user);
  const customerOnly = from.startsWith('/bookings') || from.startsWith('/checkout');
  const organizerOnly = from.startsWith('/organizer');
  if ((customerOnly && user.role !== 'CUSTOMER') || (organizerOnly && user.role === 'CUSTOMER')) {
    return homeFor(user);
  }
  return from;
}

export function LoginPage() {
  const { ready, user, login } = useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (ready && user && !busy) return <Navigate to={destination(user, from)} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const u = await login(email, password);
      navigate(destination(u, from), { replace: true });
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <div className="auth-card panel">
      <h1>Sign in</h1>
      <form onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {error && <Alert>{error}</Alert>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="muted small">
        New here?{' '}
        <Link to="/register" state={{ from }}>
          Create an account
        </Link>
      </p>
      <details className="demo">
        <summary>Demo accounts</summary>
        <p className="small">
          Password for all: <code>Password123!</code>
        </p>
        <ul className="small">
          <li>
            <code>alice@demo.test</code> customer
          </li>
          <li>
            <code>org1@demo.test</code> organizer
          </li>
          <li>
            <code>admin@demo.test</code> admin
          </li>
        </ul>
      </details>
    </div>
  );
}
