import { ROLES } from '@f1/shared';
import { UserSearch } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { apiFetch } from '@/api/client.js';
import { useApi } from '@/api/useApi.js';
import { useAuth } from '@/auth/AuthProvider.jsx';
import ConfirmDialog from '@/components/ConfirmDialog.jsx';
import FormField from '@/components/FormField.jsx';
import { LoadError, Notice } from '@/components/Notice.jsx';
import Pagination from '@/components/Pagination.jsx';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { count, formatShortDate } from '@/lib/format.js';
import { submitOnEnter } from '@/lib/submitOnEnter.js';
import SignUpSetting from './SignUpSetting.jsx';

/** Left out of the address, which stays short that way. */
const DEFAULT_SORT = 'createdAt-desc';

const SORTS = [
  [DEFAULT_SORT, 'Newest first'],
  ['createdAt-asc', 'Oldest first'],
  ['lastName-asc', 'Last name'],
  ['email-asc', 'E-mail'],
];

const ROLE_NAMES = { ATTENDEE: 'Attendee', ORGANIZER: 'Organizer', ADMIN: 'Admin' };

const ROLE_EFFECTS = {
  ATTENDEE: 'They can no longer manage events. Events that are already published stay open.',
  ORGANIZER: 'They can create, publish and cancel their own events, but not those of others.',
  ADMIN: 'They can manage every event and every account, including yours.',
};

/** Translates the page's address into the API query (FR-M1). */
function apiPath(params) {
  const query = new URLSearchParams();
  for (const name of ['q', 'role', 'page']) if (params.get(name)) query.set(name, params.get(name));
  if (params.get('status')) query.set('isActive', params.get('status') === 'active');
  const [sort, order] = (params.get('sort') ?? DEFAULT_SORT).split('-');
  query.set('sort', sort);
  query.set('order', order ?? 'asc');
  return `/admin/users?${query}`;
}

/** What the dialog asks before `changes` are sent, and what the page says afterwards. */
function wording(name, { role, isActive }) {
  if (role) {
    const roleName = `an ${role.toLowerCase()}`;
    return {
      title: `Make ${name} ${roleName}?`,
      description: ROLE_EFFECTS[role],
      confirm: `Make ${role.toLowerCase()}`,
      done: `${name} is now ${roleName}.`,
    };
  }
  return isActive
    ? {
        title: `Reactivate ${name}?`,
        description: 'They can log in again, with the same role as before.',
        confirm: 'Reactivate',
        done: `${name} can log in again.`,
      }
    : {
        title: `Deactivate ${name}?`,
        description: 'They are logged out everywhere and cannot log in until you reactivate the account.',
        confirm: 'Deactivate',
        done: `${name} can no longer log in.`,
        destructive: true,
      };
}

function Filters({ params, onApply }) {
  function apply(event) {
    event.preventDefault();
    const entries = [...new FormData(event.currentTarget)].map(([name, value]) => [name, value.trim()]);
    onApply(Object.fromEntries(entries.filter(([, value]) => value && value !== DEFAULT_SORT)));
  }

  return (
    <form
      onSubmit={apply}
      onKeyDown={submitOnEnter}
      className="mt-6 grid grid-cols-2 items-end gap-4 lg:grid-cols-[2fr_1fr_1fr_1fr_auto]"
    >
      <FormField
        label="Name or e-mail"
        name="q"
        type="search"
        maxLength={100}
        defaultValue={params.get('q') ?? ''}
        className="col-span-2 lg:col-span-1"
      />
      <FormField as={NativeSelect} label="Role" name="role" defaultValue={params.get('role') ?? ''}>
        <NativeSelectOption value="">All</NativeSelectOption>
        {ROLES.map((role) => (
          <NativeSelectOption key={role} value={role}>
            {ROLE_NAMES[role]}
          </NativeSelectOption>
        ))}
      </FormField>
      <FormField as={NativeSelect} label="Status" name="status" defaultValue={params.get('status') ?? ''}>
        <NativeSelectOption value="">All</NativeSelectOption>
        <NativeSelectOption value="active">Active</NativeSelectOption>
        <NativeSelectOption value="inactive">Deactivated</NativeSelectOption>
      </FormField>
      <FormField
        as={NativeSelect}
        label="Sort by"
        name="sort"
        defaultValue={params.get('sort') ?? DEFAULT_SORT}
        className="col-span-2 sm:col-span-1"
      >
        {SORTS.map(([value, label]) => (
          <NativeSelectOption key={value} value={value}>
            {label}
          </NativeSelectOption>
        ))}
      </FormField>
      <div className="col-span-2 flex gap-2 sm:col-span-1">
        <Button type="submit" className="h-11 flex-1">
          Show accounts
        </Button>
        {params.size > 0 && (
          <Button type="button" variant="ghost" className="h-11" onClick={() => onApply({})}>
            Clear
          </Button>
        )}
      </div>
    </form>
  );
}

function AccountRow({ account, isSelf, onChange }) {
  const name = `${account.firstName} ${account.lastName}`;
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-3 py-4 sm:px-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 font-semibold break-words">{name}</span>
          {!account.isActive && <Badge variant="outline">Deactivated</Badge>}
        </p>
        <p className="text-sm break-words text-muted-foreground">
          {account.email} · Joined {formatShortDate(account.createdAt)}
        </p>
      </div>
      {isSelf ? (
        <p className="text-sm text-muted-foreground">{ROLE_NAMES[account.role]}, your own account</p>
      ) : (
        <div className="flex w-full gap-2 sm:w-auto">
          <div className="flex-1 sm:w-36 sm:flex-none">
            {/* Shows the saved role until the change has been confirmed and stored. */}
            <NativeSelect
              aria-label={`Role of ${name}`}
              className="h-10"
              value={account.role}
              onChange={(event) => onChange({ role: event.target.value })}
            >
              {ROLES.map((role) => (
                <NativeSelectOption key={role} value={role}>
                  {ROLE_NAMES[role]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <Button
            variant="outline"
            className="w-28"
            aria-label={`${account.isActive ? 'Deactivate' : 'Reactivate'} ${name}`}
            onClick={() => onChange({ isActive: !account.isActive })}
          >
            {account.isActive ? 'Deactivate' : 'Reactivate'}
          </Button>
        </div>
      )}
    </li>
  );
}

/** Every account, with its role and whether it may log in (FR-M1). For admins. */
export default function AccountsPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const { data, loading, error, refetch } = useApi(apiPath(params));
  // The request stays when the dialog closes, so its text does not vanish while it fades out.
  const [request, setRequest] = useState({ id: '', changes: {}, text: {} });
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState('');

  function show(next) {
    setDone('');
    setParams(next);
  }

  function ask(account, changes) {
    setRequest({ id: account.id, changes, text: wording(`${account.firstName} ${account.lastName}`, changes) });
    setAsking(true);
  }

  async function save() {
    await apiFetch(`/admin/users/${request.id}`, { method: 'PATCH', body: request.changes });
    setDone(request.text.done);
    refetch();
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <h1 className="font-display text-3xl sm:text-4xl">Accounts</h1>
      <SignUpSetting />
      {/* Starts over when the address changes, so the fields always show what is applied. */}
      <Filters key={params.toString()} params={params} onApply={show} />

      <div className="mt-8" aria-busy={loading}>
        <p role="status" className="min-h-5 text-sm text-muted-foreground">
          {done || (data && !error ? count(data.total, 'account') : '')}
        </p>
        {error ? (
          <div className="mt-2">
            {error.status === 400 ? (
              <Notice icon={UserSearch} title="These filters are not valid">
                Choose Clear to see all accounts.
              </Notice>
            ) : (
              <LoadError title="Could not load the accounts" onRetry={refetch} />
            )}
          </div>
        ) : !data ? (
          <p className="py-6 text-muted-foreground">Loading accounts…</p>
        ) : data.data.length === 0 ? (
          <div className="mt-2">
            <Notice icon={UserSearch} title="No accounts match">
              Try part of the name or e-mail, or fewer filters.
            </Notice>
          </div>
        ) : (
          <ul className={`mt-2 divide-y border-y transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {data.data.map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                isSelf={account.id === user.id}
                onChange={(changes) => ask(account, changes)}
              />
            ))}
          </ul>
        )}
        {data && !error && (
          <Pagination {...data} onPage={(page) => show({ ...Object.fromEntries(params), page: String(page) })} />
        )}
      </div>

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={request.text.title}
        description={request.text.description}
        confirm={request.text.confirm}
        destructive={request.text.destructive}
        onConfirm={save}
      />
    </div>
  );
}
