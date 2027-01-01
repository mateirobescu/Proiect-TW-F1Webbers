import { TICKET_STATUSES } from '@f1/shared';
import { Ticket } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '@/api/useApi.js';
import FormField from '@/components/FormField.jsx';
import { LoadError, Notice } from '@/components/Notice.jsx';
import Pagination from '@/components/Pagination.jsx';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { count, formatShortDateTime, seatName } from '@/lib/format.js';
import { submitOnEnter } from '@/lib/submitOnEnter.js';
import TicketStatus, { STATUS_NAMES } from './TicketStatus.jsx';
import { byEvent } from './byEvent.js';

/** Left out of the address, which stays short that way. */
const DEFAULT_ORDER = 'desc';

/** Translates the page's address into the API query (FR-T1). */
function apiPath(params) {
  const query = new URLSearchParams();
  for (const name of ['q', 'status', 'order', 'page']) if (params.get(name)) query.set(name, params.get(name));
  return `/tickets?${query}`;
}

/** The filters live in the address, as on the event list. */
function Filters({ params, onApply }) {
  function apply(event) {
    event.preventDefault();
    const entries = [...new FormData(event.currentTarget)].map(([name, value]) => [name, value.trim()]);
    onApply(Object.fromEntries(entries.filter(([name, value]) => value && !(name === 'order' && value === DEFAULT_ORDER))));
  }

  return (
    <form
      // Starts over when the address changes, so the fields always show what is applied.
      key={params.toString()}
      onSubmit={apply}
      onKeyDown={submitOnEnter}
      className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
    >
      <FormField label="Event name" name="q" type="search" maxLength={100} defaultValue={params.get('q') ?? ''} />
      <FormField as={NativeSelect} label="Status" name="status" defaultValue={params.get('status') ?? ''}>
        <NativeSelectOption value="">All</NativeSelectOption>
        {TICKET_STATUSES.map((value) => (
          <NativeSelectOption key={value} value={value}>
            {STATUS_NAMES[value]}
          </NativeSelectOption>
        ))}
      </FormField>
      <FormField as={NativeSelect} label="Event date" name="order" defaultValue={params.get('order') ?? DEFAULT_ORDER}>
        <NativeSelectOption value="desc">Latest first</NativeSelectOption>
        <NativeSelectOption value="asc">Earliest first</NativeSelectOption>
      </FormField>
      <div className="flex items-end gap-2">
        <Button type="submit" className="h-11 flex-1">
          Show tickets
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

function EventTickets({ event, tickets }) {
  return (
    <section aria-labelledby={`event-${event.id}`} className="py-6">
      <h2 id={`event-${event.id}`} className="text-lg font-semibold break-words sm:px-3">
        {event.title}
      </h2>
      <p className="text-sm text-muted-foreground sm:px-3">
        <time dateTime={event.startsAt}>{formatShortDateTime(event.startsAt)}</time> · {event.venue}
      </p>
      <ul className="mt-2">
        {tickets.map((ticket) => (
          <li key={ticket.id}>
            <Link
              to={`/tickets/${ticket.id}`}
              className="flex min-h-11 items-center justify-between gap-4 rounded-md py-2 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:px-3"
            >
              <span className="min-w-0 font-medium break-words text-primary underline underline-offset-4">
                {seatName(ticket)}
              </span>
              <TicketStatus ticket={ticket} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Every ticket the user has or had, whatever reservation it came from (FR-T1). */
export default function TicketsPage() {
  const [params, setParams] = useSearchParams();
  const { data, loading, error, refetch } = useApi(apiPath(params));
  const filtered = params.has('q') || params.has('status');

  function goToPage(page) {
    const next = new URLSearchParams(params);
    next.set('page', page);
    setParams(next);
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <h1 className="font-display text-3xl sm:text-4xl">Your tickets</h1>
      <Filters params={params} onApply={(filters) => setParams(filters)} />

      <div className="mt-8" aria-busy={loading}>
        {error ? (
          <LoadError title="Could not load your tickets" onRetry={refetch} />
        ) : !data ? (
          <p role="status" className="py-6 text-muted-foreground">
            Loading tickets…
          </p>
        ) : data.data.length === 0 ? (
          <Notice icon={Ticket} title={filtered ? 'No tickets match' : 'No tickets yet'}>
            {filtered ? (
              'Try another name or status.'
            ) : (
              <>
                <p>They appear here as soon as you have paid.</p>
                <Button asChild variant="outline" className="mt-4">
                  <Link to="/">See the events</Link>
                </Button>
              </>
            )}
          </Notice>
        ) : (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {count(data.total, 'ticket')}
            </p>
            <div className={`mt-2 divide-y border-y transition-opacity ${loading ? 'opacity-60' : ''}`}>
              {byEvent(data.data).map((group) => (
                <EventTickets key={group.event.id} {...group} />
              ))}
            </div>
          </>
        )}
        {data && !error && <Pagination {...data} onPage={goToPage} />}
      </div>
    </div>
  );
}
