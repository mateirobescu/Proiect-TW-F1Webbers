import { ROLES } from '@f1/shared';
import { Suspense, lazy, useEffect } from 'react';
import { Route, Routes, useLocation, useNavigationType } from 'react-router';
import { useApi } from './api/useApi.js';
import AccountMenu from './auth/AccountMenu.jsx';
import RequireRole from './auth/RequireRole.jsx';
import Logo from './components/Logo.jsx';
import EventPage from './pages/EventPage.jsx';
import HomePage from './pages/HomePage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';
import RegisterPage from './pages/RegisterPage.jsx';
import ReservationPage from './reservations/ReservationPage.jsx';
import ReservationsPage from './reservations/ReservationsPage.jsx';
import ThemeToggle from './theme/ThemeToggle.jsx';
import TicketPage from './tickets/TicketPage.jsx';
import TicketsPage from './tickets/TicketsPage.jsx';

// Loaded on demand: most visitors never open the organizer and admin pages.
const ManagedEventsPage = lazy(() => import('./organizer/ManagedEventsPage.jsx'));
const EditEventPage = lazy(() => import('./organizer/EditEventPage.jsx'));
const SalesPage = lazy(() => import('./organizer/SalesPage.jsx'));
const CheckInPage = lazy(() => import('./checkin/CheckInPage.jsx'));
const HistoryPage = lazy(() => import('./audit/HistoryPage.jsx'));
const AuditLogPage = lazy(() => import('./audit/AuditLogPage.jsx'));
const AccountsPage = lazy(() => import('./admin/AccountsPage.jsx'));

/** A new page starts at its top. Going back is left to the browser, which remembers the position. */
function useScrollToTop() {
  const { pathname } = useLocation();
  const navigation = useNavigationType();
  useEffect(() => {
    if (navigation !== 'POP') window.scrollTo(0, 0);
  }, [pathname, navigation]);
}

function ServiceStatus() {
  const { data, loading, error } = useApi('/health');
  if (loading && !data) return <span>Checking service…</span>;
  return (
    <span className="flex items-center gap-2" role="status">
      <span aria-hidden="true" className={`size-2 rounded-full ${error ? 'bg-destructive' : 'bg-seat-free'}`} />
      {error ? 'Service unavailable' : 'Service running'}
    </span>
  );
}

export default function App() {
  useScrollToTop();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b bg-card">
        <nav className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 px-4 sm:px-8">
          <Logo />
          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            <ThemeToggle />
            <AccountMenu />
          </div>
        </nav>
      </header>
      <main className="flex flex-1 flex-col">
        <Suspense fallback={null}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/events/:id" element={<EventPage />} />
            <Route element={<RequireRole roles={ROLES} />}>
              <Route path="/reservations" element={<ReservationsPage />} />
              <Route path="/reservations/:id" element={<ReservationPage />} />
              <Route path="/reservations/:id/history" element={<HistoryPage of="reservations" />} />
              <Route path="/tickets" element={<TicketsPage />} />
              <Route path="/tickets/:id" element={<TicketPage />} />
              <Route path="/tickets/:id/history" element={<HistoryPage of="tickets" />} />
            </Route>
            <Route element={<RequireRole roles={['ORGANIZER', 'ADMIN']} />}>
              <Route path="/organizer/events" element={<ManagedEventsPage />} />
              <Route path="/organizer/events/new" element={<EditEventPage key="new" />} />
              <Route path="/organizer/events/:id" element={<EditEventPage />} />
              <Route path="/organizer/events/:id/sales" element={<SalesPage />} />
              <Route path="/organizer/events/:id/check-in" element={<CheckInPage />} />
            </Route>
            <Route element={<RequireRole roles={['ADMIN']} />}>
              <Route path="/admin/users" element={<AccountsPage />} />
              <Route path="/admin/audit" element={<AuditLogPage />} />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </main>
      <footer className="border-t">
        <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-x-6 gap-y-1 px-5 py-5 text-sm text-muted-foreground sm:px-8">
          <span>Student project, Web Technologies 2026–2027</span>
          <ServiceStatus />
        </div>
      </footer>
    </div>
  );
}
