import { EVENT_STATUSES } from '@f1/shared';
import { CalendarPlus, Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '@/api/useApi.js';
import { useAuth } from '@/auth/AuthProvider.jsx';
import FormField from '@/components/FormField.jsx';
import { LoadError, Notice } from '@/components/Notice.jsx';
import Pagination from '@/components/Pagination.jsx';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import EventStatus from '@/events/EventStatus.jsx';
import { count, formatShortDateTime } from '@/lib/format.js';

/** The organizer's events in every status; all events for an admin. */
export default function ManagedEventsPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const query = new URLSearchParams({ page: params.get('page') ?? '1', ...(status && { status }) });
  const { data, loading, error, refetch } = useApi(`/organizer/events?${query}`);

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-3xl sm:text-4xl">{user.role === 'ADMIN' ? 'All events' : 'Your events'}</h1>
        <Button asChild>
          <Link to="/organizer/events/new">
            <Plus /> New event
          </Link>
        </Button>
      </div>

      <FormField
        as={NativeSelect}
        label="Status"
        className="mt-6 max-w-52"
        value={status}
        onChange={(event) => setParams(event.target.value ? { status: event.target.value } : {})}
      >
        <NativeSelectOption value="">All</NativeSelectOption>
        {EVENT_STATUSES.map((value) => (
          <NativeSelectOption key={value} value={value}>
            {value[0] + value.slice(1).toLowerCase()}
          </NativeSelectOption>
        ))}
      </FormField>

      <div className="mt-6" aria-busy={loading}>
        {error ? (
          <LoadError title="Could not load your events" onRetry={refetch} />
        ) : !data ? (
          <p role="status" className="py-6 text-muted-foreground">
            Loading events…
          </p>
        ) : data.data.length === 0 ? (
          <Notice icon={CalendarPlus} title={status ? 'No events with this status' : 'No events yet'}>
            {status ? 'Choose another status.' : 'Create one, draw its seats and publish it when you are ready.'}
          </Notice>
        ) : (
          <ul className={`divide-y border-y transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {data.data.map((event) => (
              <li key={event.id} className="flex flex-wrap items-center gap-x-2 pb-3 sm:flex-nowrap sm:pb-0">
                <Link
                  to={`/organizer/events/${event.id}`}
                  className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-x-6 gap-y-1 rounded-md py-4 sm:basis-0 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:px-3"
                >
                  <span className="min-w-0 flex-1 basis-60">
                    <span className="block font-semibold break-words">{event.title}</span>
                    <span className="block text-sm text-muted-foreground">
                      {formatShortDateTime(event.startsAt)} · {event.venue}
                    </span>
                  </span>
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {event.status === 'DRAFT'
                      ? count(event.totalSeats, 'seat')
                      : `${(event.totalSeats - event.availableSeats).toLocaleString('en-GB')} of ${count(event.totalSeats, 'seat')} in checkout or sold`}
                  </span>
                  <EventStatus status={event.status} />
                </Link>
                {/* Keeps its width without the button, so the badges line up. */}
                <div className={event.status === 'DRAFT' ? 'hidden w-18 sm:block' : 'sm:w-18'}>
                  {event.status !== 'DRAFT' && (
                    <Button asChild variant="outline" className="w-18">
                      <Link to={`/organizer/events/${event.id}/sales`} aria-label={`Sales of ${event.title}`}>
                        Sales
                      </Link>
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {data && !error && (
          <Pagination {...data} onPage={(page) => setParams({ ...(status && { status }), page: String(page) })} />
        )}
      </div>
    </div>
  );
}
