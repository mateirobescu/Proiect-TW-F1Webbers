import { AUDIT_ACTIONS } from '@f1/shared';
import { ScrollText } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '@/api/useApi.js';
import FormField from '@/components/FormField.jsx';
import { LoadError, Notice } from '@/components/Notice.jsx';
import Pagination from '@/components/Pagination.jsx';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { count, formatPreciseTime, fromLocalInput } from '@/lib/format.js';
import { submitOnEnter } from '@/lib/submitOnEnter.js';
import { actionName, entryNote, entryTitle } from './entries.js';

const OUTCOMES = { SUCCESS: 'Done', REJECTED: 'Refused', FAILED: 'Failed' };

/** Translates the page's address into the API query (FR-U6). The last day counts in full. */
function apiPath(params) {
  const query = new URLSearchParams();
  for (const name of ['actor', 'target', 'action', 'outcome', 'page']) {
    if (params.get(name)) query.set(name, params.get(name));
  }
  if (params.get('from')) query.set('from', fromLocalInput(params.get('from')) ?? 'invalid');
  if (params.get('to')) {
    const end = fromLocalInput(params.get('to'));
    const next = end && new Date(end);
    next?.setDate(next.getDate() + 1);
    query.set('to', next?.toISOString() ?? 'invalid');
  }
  return `/admin/audit-log?${query}`;
}

function Filters({ params, onApply }) {
  function apply(event) {
    event.preventDefault();
    const entries = [...new FormData(event.currentTarget)].map(([name, value]) => [name, value.trim()]);
    onApply(Object.fromEntries(entries.filter(([, value]) => value)));
  }
  const value = (name) => params.get(name) ?? '';

  return (
    <form onSubmit={apply} onKeyDown={submitOnEnter} className="mt-6 grid grid-cols-2 items-end gap-4 lg:grid-cols-6">
      <FormField
        label="Who (name, e-mail or “system”)"
        name="actor"
        type="search"
        maxLength={100}
        defaultValue={value('actor')}
        className="col-span-2"
      />
      <FormField
        label="Id of an event, reservation, ticket or user"
        name="target"
        type="search"
        maxLength={36}
        spellCheck={false}
        defaultValue={value('target')}
        className="col-span-2"
      />
      <FormField as={NativeSelect} label="What" name="action" defaultValue={value('action')} className="col-span-2">
        <NativeSelectOption value="">Everything</NativeSelectOption>
        {AUDIT_ACTIONS.map((action) => (
          <NativeSelectOption key={action} value={action}>
            {actionName(action)}
          </NativeSelectOption>
        ))}
      </FormField>
      <FormField
        as={NativeSelect}
        label="Result"
        name="outcome"
        defaultValue={value('outcome')}
        className="col-span-2 lg:col-span-1"
      >
        <NativeSelectOption value="">All</NativeSelectOption>
        {Object.entries(OUTCOMES).map(([outcome, name]) => (
          <NativeSelectOption key={outcome} value={outcome}>
            {name}
          </NativeSelectOption>
        ))}
      </FormField>
      <FormField label="From" name="from" type="date" defaultValue={value('from')} className="col-span-2 sm:col-span-1" />
      <FormField label="Until" name="to" type="date" defaultValue={value('to')} className="col-span-2 sm:col-span-1" />
      <div className="col-span-2 flex gap-2 lg:col-span-3">
        <Button type="submit" className="h-11 flex-1 lg:flex-none">
          Show entries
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

function Fact({ name, children }) {
  return (
    <div className="grid gap-x-4 sm:grid-cols-[7rem_1fr]">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

const linkClass = 'font-medium text-primary underline underline-offset-4';

function LogEntry({ entry }) {
  const { actor, target, event, reservationId } = entry;
  const note = entryNote([entry]);
  return (
    <li>
      <details className="group">
        <summary className="flex flex-wrap items-baseline gap-x-6 gap-y-1 rounded-md py-3 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:px-3">
          <span className="w-44 shrink-0 text-sm text-muted-foreground tabular-nums">
            {formatPreciseTime(entry.occurredAt)}
          </span>
          <span className="min-w-0 flex-1 basis-56">
            <span className="font-semibold">{entryTitle(entry)}</span>
            <span className="block text-sm break-words text-muted-foreground">
              {[event?.title, note].filter(Boolean).join(' · ')}
            </span>
          </span>
          <span className="text-sm break-words">{actor.kind === 'SYSTEM' ? 'System' : (actor.name ?? 'Deleted account')}</span>
          {entry.outcome !== 'SUCCESS' && <Badge variant="outline">{OUTCOMES[entry.outcome]}</Badge>}
        </summary>
        <dl className="grid gap-2 pt-1 pb-5 text-sm sm:px-3">
          <Fact name="Entry">
            {entry.id}, {entry.action}
            {entry.reason && `, ${entry.reason}`}
          </Fact>
          {actor.id && (
            <Fact name="By">
              <Link to={`/admin/audit?actor=${actor.id}`} className={linkClass}>
                {actor.email ?? actor.id}
              </Link>
            </Fact>
          )}
          <Fact name={target.type[0].toUpperCase() + target.type.slice(1)}>
            <Link to={`/admin/audit?target=${target.id}`} className={linkClass}>
              {target.id}
            </Link>
          </Fact>
          {reservationId && (
            <Fact name="History">
              <Link to={`/reservations/${reservationId}/history`} className={linkClass}>
                Whole reservation
              </Link>
              {target.type === 'ticket' && (
                <>
                  {' · '}
                  <Link to={`/tickets/${target.id}/history`} className={linkClass}>
                    This ticket
                  </Link>
                </>
              )}
            </Fact>
          )}
          {entry.requestId && <Fact name="Request">{entry.requestId}</Fact>}
          <Fact name="Details">
            <pre className="font-sans break-words whitespace-pre-wrap">{JSON.stringify(entry.details, null, 2)}</pre>
          </Fact>
        </dl>
      </details>
    </li>
  );
}

/** The whole audit log, which can be read but not changed (FR-U4, FR-U6). For admins. */
export default function AuditLogPage() {
  const [params, setParams] = useSearchParams();
  const { data, loading, error, refetch } = useApi(apiPath(params));

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <h1 className="font-display text-3xl sm:text-4xl">Audit log</h1>
      <Filters key={params.toString()} params={params} onApply={setParams} />

      <div className="mt-8" aria-busy={loading}>
        <p role="status" className="min-h-5 text-sm text-muted-foreground">
          {data && !error ? count(data.total, 'entry', 'entries') : ''}
        </p>
        {error ? (
          <div className="mt-2">
            {error.status === 400 ? (
              <Notice icon={ScrollText} title="These filters are not valid">
                Ids must be complete, and “From” must come before “Until”.
              </Notice>
            ) : (
              <LoadError title="Could not load the audit log" onRetry={refetch} />
            )}
          </div>
        ) : !data ? (
          <p className="py-6 text-muted-foreground">Loading entries…</p>
        ) : data.data.length === 0 ? (
          <div className="mt-2">
            <Notice icon={ScrollText} title="No entries match">
              Try fewer filters.
            </Notice>
          </div>
        ) : (
          <ul className={`mt-2 divide-y border-y transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {data.data.map((entry) => (
              <LogEntry key={entry.id} entry={entry} />
            ))}
          </ul>
        )}
        {data && !error && (
          <Pagination
            {...data}
            onPage={(page) => setParams({ ...Object.fromEntries(params), page: String(page) })}
          />
        )}
      </div>
    </div>
  );
}
