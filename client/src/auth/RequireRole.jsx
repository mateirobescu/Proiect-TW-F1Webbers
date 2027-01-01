import { Navigate, Outlet, useLocation } from 'react-router';
import { useAuth } from './AuthProvider.jsx';

/**
 * Shows its routes only to the given roles. This is for convenience; the API
 * decides what a user may really do.
 */
export default function RequireRole({ roles }) {
  const { user, loading } = useAuth();
  const { pathname } = useLocation();
  if (loading) {
    return (
      <p role="status" className="mx-auto w-full max-w-6xl px-5 py-10 text-muted-foreground sm:px-8">
        Loading…
      </p>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: pathname }} />;
  if (roles.includes(user.role)) return <Outlet />;
  const forOrganizers = roles.includes('ORGANIZER');
  return (
    <section className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8">
      <h1 className="font-display text-3xl sm:text-4xl">This page is for {forOrganizers ? 'organizers' : 'admins'}</h1>
      <p className="mt-4 text-lg text-muted-foreground">
        An admin can give your account the {forOrganizers ? 'organizer' : 'admin'} role.
      </p>
    </section>
  );
}
