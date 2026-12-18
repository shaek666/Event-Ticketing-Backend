import { Link, NavLink, Route, Routes, useNavigate } from 'react-router';
import { useAuth } from './auth';
import { RequireAuth } from './components/RequireAuth';
import { CheckoutPage } from './pages/Checkout';
import { EventDetailPage } from './pages/EventDetail';
import { EventsPage } from './pages/Events';
import { LoginPage } from './pages/Login';
import { MyBookingsPage } from './pages/MyBookings';
import { OrganizerReportPage } from './pages/OrganizerReport';
import { RegisterPage } from './pages/Register';

export function App() {
  return (
    <div className="shell">
      <Header />
      <main className="main">
        <Routes>
          <Route path="/" element={<EventsPage />} />
          <Route path="/events/:id" element={<EventDetailPage />} />
          <Route
            path="/checkout/:bookingId"
            element={
              <RequireAuth roles={['CUSTOMER']}>
                <CheckoutPage />
              </RequireAuth>
            }
          />
          <Route
            path="/bookings"
            element={
              <RequireAuth roles={['CUSTOMER']}>
                <MyBookingsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/organizer"
            element={
              <RequireAuth roles={['ORGANIZER', 'ADMIN']}>
                <OrganizerReportPage />
              </RequireAuth>
            }
          />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route
            path="*"
            element={
              <div className="empty">
                <h1>Page not found</h1>
                <Link to="/">Browse events</Link>
              </div>
            }
          />
        </Routes>
      </main>
    </div>
  );
}

function Header() {
  const { ready, user, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link to="/" className="brand" aria-label="Tickets home">
          <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="currentColor" opacity="0.12" />
            <path d="M8 11h16v3a2 2 0 0 0 0 4v3H8v-3a2 2 0 0 0 0-4z" fill="var(--stub)" />
          </svg>
          Tickets
        </Link>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end>
            Events
          </NavLink>
          {user?.role === 'CUSTOMER' && <NavLink to="/bookings">My bookings</NavLink>}
          {(user?.role === 'ORGANIZER' || user?.role === 'ADMIN') && (
            <NavLink to="/organizer">Sales report</NavLink>
          )}
        </nav>
        <div className="account">
          {!ready ? null : user ? (
            <>
              <span className="account-name" title={user.email}>
                {user.name}
                {user.role !== 'CUSTOMER' && (
                  <span className="role">{user.role.toLowerCase()}</span>
                )}
              </span>
              <button
                type="button"
                className="btn btn-quiet btn-on-dark"
                onClick={() => {
                  // Leave protected pages first so they don't bounce to /login with a stale "from".
                  navigate('/', { replace: true });
                  void logout();
                }}
              >
                Sign out
              </button>
            </>
          ) : (
            <Link to="/login" className="btn btn-quiet btn-on-dark">
              Sign in
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
