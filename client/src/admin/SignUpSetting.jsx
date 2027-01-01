import { useState } from 'react';
import { apiFetch } from '@/api/client.js';
import { useAuth } from '@/auth/AuthProvider.jsx';
import { ConfirmAction } from '@/components/ConfirmDialog.jsx';
import { Badge } from '@/components/ui/badge';

/** Opens and closes sign-up for the whole site (FR-M4). */
export default function SignUpSetting() {
  const { registrationOpen: open, setRegistrationOpen } = useAuth();
  // The dialog keeps its question while it fades out after the change.
  const [asked, setAsked] = useState(open);

  async function change() {
    const { settings } = await apiFetch('/admin/settings', { method: 'PATCH', body: { registrationOpen: !asked } });
    setRegistrationOpen(settings.registrationOpen);
  }

  return (
    <section
      aria-labelledby="sign-up"
      className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-lg border p-5"
    >
      <div className="min-w-0 flex-1 basis-72">
        <h2 id="sign-up" className="flex items-center gap-3 font-semibold">
          Sign-up <Badge variant={open ? 'default' : 'outline'}>{open ? 'Open' : 'Closed'}</Badge>
        </h2>
        <p role="status" className="mt-1 text-muted-foreground">
          {open
            ? 'Anybody who visits the site can create an account.'
            : 'Nobody can create an account. People who have one can still log in.'}
        </p>
      </div>
      <ConfirmAction
        trigger={open ? 'Close sign-up' : 'Open sign-up'}
        title={asked ? 'Close sign-up?' : 'Open sign-up?'}
        description={
          asked
            ? 'Nobody can create an account until an admin opens it again. Existing accounts keep working.'
            : 'Anybody on the internet can then create an account.'
        }
        confirm={asked ? 'Close sign-up' : 'Open sign-up'}
        destructive={asked}
        onOpen={() => setAsked(open)}
        onConfirm={change}
      />
    </section>
  );
}
