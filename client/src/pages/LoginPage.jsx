import { loginSchema } from '@f1/shared';
import { Link, Navigate, useLocation } from 'react-router';
import AccountForm from '@/auth/AccountForm.jsx';
import AuthLayout from '@/auth/AuthLayout.jsx';
import { useAuth } from '@/auth/AuthProvider.jsx';

const FIELDS = [
  { name: 'email', label: 'E-mail', type: 'email', autoComplete: 'email' },
  { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' },
];

export default function LoginPage() {
  const { user, registrationOpen, login } = useAuth();
  // Back to the page that asked for the login, if any, with the seats picked there.
  const { state } = useLocation();
  if (user) return <Navigate to={state?.from ?? '/'} replace state={state?.picks && { picks: state.picks }} />;

  return (
    <AuthLayout title="Log in">
      <AccountForm schema={loginSchema} fields={FIELDS} onSubmit={login} submitLabel="Log in" />
      <p className="mt-6 text-muted-foreground">
        {registrationOpen ? (
          <>
            New here?{' '}
            <Link to="/register" state={state} className="font-medium text-primary underline underline-offset-4">
              Create an account
            </Link>
          </>
        ) : (
          'New accounts cannot be created at the moment.'
        )}
      </p>
    </AuthLayout>
  );
}
