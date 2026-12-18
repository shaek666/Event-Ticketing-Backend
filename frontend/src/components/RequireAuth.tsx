import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { useAuth } from '../auth';
import type { Role } from '../lib/types';

export function RequireAuth({ roles, children }: { roles?: Role[]; children: ReactNode }) {
  const { ready, user } = useAuth();
  const location = useLocation();

  if (!ready) return <p className="muted loading">Loading…</p>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (roles && !roles.includes(user.role)) {
    return (
      <div className="empty">
        <h1>Not available for this account</h1>
        <p className="muted">
          {roles.includes('CUSTOMER')
            ? 'Bookings are made with a customer account.'
            : 'This page is for organizers.'}
        </p>
        <Link to="/">Browse events</Link>
      </div>
    );
  }
  return <>{children}</>;
}
