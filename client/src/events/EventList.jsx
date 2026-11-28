import { CalendarDays } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '@/api/useApi.js';
import { LoadError, Notice } from '@/components/Notice.jsx';
import Pagination from '@/components/Pagination.jsx';
import { count, formatPriceRange, fromLocalInput } from '@/lib/format.js';
import EventFilters from './EventFilters.jsx';

const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric' });
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit' });

/** Translates the page's address into the API query (FR-B1). Dates are whole days here, instants there. */
function apiPath(params) {
  const query = new URLSearchParams();
  for (const name of ['q', 'venue', 'page']) if (params.get(name)) query.set(name, params.get(name));
  const from = params.get('from') && fromLocalInput(params.get('from'));
  if (from) query.set('from', from);
  const to = params.get('to') && fromLocalInput(params.get('to'));
  if (to) {
    const dayAfter = new Date(to);
    dayAfter.setDate(dayAfter.getDate() + 1);
    query.set('to', dayAfter.toISOString());
  }
  if (params.get('available') === '1') query.set('availableOnly', 'true');
  const [sort, order] = (params.get('sort') ?? 'startsAt-asc').split('-');
  query.set('sort', sort);
  query.set('order', order ?? 'asc');
  return `/events?${query}`;
}

function EventRow({ event }) {
  const date = new Date(event.startsAt);
  return (
    <li>
      <Link
        to={`/events/${event.id}`}
        className="grid grid-cols-[4.5rem_1fr] items-center gap-x-4 gap-y-1 rounded-md py-5 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:grid-cols-[5.5rem_1fr_auto] sm:px-3"
      >
        <time dateTime={event.startsAt} className="row-span-2 text-center sm:row-span-1">
          <span className="block font-display text-3xl tabular-nums">{dayFormat.format(date)}</span>
          <span className="block text-sm text-muted-foreground">{monthFormat.format(date)}</span>
        </time>
        <span className="min-w-0">
          <span className="block text-lg font-semibold break-words">{event.title}</span>
          <span className="block text-muted-foreground">
            {event.venue} · {timeFormat.format(date)}
          </span>
        </span>
        <span className="col-start-2 text-sm sm:col-start-3 sm:text-right">
          <span className="font-semibold tabular-nums">{formatPriceRange(event.minPriceCents, event.maxPriceCents)}</span>
          <span className="text-muted-foreground sm:hidden"> · </span>
          <span className="text-muted-foreground tabular-nums sm:block">
            {event.availableSeats > 0 ? `${count(event.availableSeats, 'seat')} left` : 'Sold out'}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Published events with filters, sorting and pages (FR-B1). */
export default function EventList() {
  const [params, setParams] = useSearchParams();
  const { data, loading, error, refetch } = useApi(apiPath(params));
  const filtered = [...params.keys()].some((name) => !['sort', 'page'].includes(name));

  function goToPage(page) {
    const next = new URLSearchParams(params);
    next.set('page', page);
    setParams(next);
  }

  return (
    <>
      <EventFilters params={params} onApply={(filters) => setParams(filters)} />
      <div className="mt-8" aria-busy={loading}>
        {error ? (
          error.status === 400 ? (
            <Notice icon={CalendarDays} title="These filters do not work together">
              Check that the last day is not before the first.
            </Notice>
          ) : (
            <LoadError title="Could not load the events" onRetry={refetch} />
          )
        ) : !data ? (
          <p role="status" className="py-6 text-muted-foreground">
            Loading events…
          </p>
        ) : data.data.length === 0 ? (
          <Notice icon={CalendarDays} title={filtered ? 'No events match' : 'No events yet'}>
            {filtered
              ? 'Try other dates or fewer filters.'
              : 'They will show up here as soon as an organizer publishes one.'}
          </Notice>
        ) : (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {count(data.total, 'event')}
            </p>
            <ul className={`mt-2 divide-y border-y transition-opacity ${loading ? 'opacity-60' : ''}`}>
              {data.data.map((event) => (
                <EventRow key={event.id} event={event} />
              ))}
            </ul>
          </>
        )}
        {data && !error && <Pagination {...data} onPage={goToPage} />}
      </div>
    </>
  );
}
