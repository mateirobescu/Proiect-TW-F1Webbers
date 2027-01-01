import { PASSWORD_MIN_LENGTH, signUpFormSchema } from '@f1/shared';
import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import AccountForm from '@/auth/AccountForm.jsx';
import AuthLayout from '@/auth/AuthLayout.jsx';
import { useAuth } from '@/auth/AuthProvider.jsx';
import { Button } from '@/components/ui/button';

const FIELDS = [
  { name: 'firstName', label: 'First name', autoComplete: 'given-name', half: true },
  { name: 'lastName', label: 'Last name', autoComplete: 'family-name', half: true },
  { name: 'email', label: 'E-mail', type: 'email', autoComplete: 'email' },
  {
    name: 'password',
    label: 'Password',
    hint: `At least ${PASSWORD_MIN_LENGTH} characters`,
    type: 'password',
    autoComplete: 'new-password',
  },
  { name: 'confirmPassword', label: 'Confirm password', type: 'password', autoComplete: 'new-password' },
];

export default function RegisterPage() {
  const { user, registrationOpen, loading, register } = useAuth();
  const [name, setName] = useState({ firstName: '', lastName: '' });
  // Back to the page that asked for the login, if any, with the seats picked there.
  const { state } = useLocation();
  if (user) return <Navigate to={state?.from ?? '/'} replace state={state?.picks && { picks: state.picks }} />;

  if (loading) return null; // Not a form that may have to go away again.
  if (!registrationOpen) {
    return (
      <AuthLayout title="Sign-up is closed">
        <p role="status" className="text-lg text-muted-foreground">
          New accounts cannot be created at the moment. If you already have one, you can log in as usual.
        </p>
        <Button asChild size="lg" className="mt-7 w-full">
          <Link to="/login" state={state}>
            Log in
          </Link>
        </Button>
      </AuthLayout>
    );
  }

  // The ticket beside the form shows the name while it is being typed.
  function handleInput({ target }) {
    if (target.name in name) setName((previous) => ({ ...previous, [target.name]: target.value }));
  }

  return (
    <AuthLayout title="Create your account" holder={`${name.firstName} ${name.lastName}`.trim()}>
      <div onInput={handleInput}>
        <AccountForm
          schema={signUpFormSchema}
          fields={FIELDS}
          onSubmit={({ confirmPassword, ...account }) => register(account)}
          submitLabel="Create account"
        />
      </div>
      <p className="mt-6 text-muted-foreground">
        Already have an account?{' '}
        <Link to="/login" state={state} className="font-medium text-primary underline underline-offset-4">
          Log in
        </Link>
      </p>
    </AuthLayout>
  );
}
