import { RESERVATION_STATUSES } from '@f1/shared';
import { Ticket } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { apiFetch } from '@/api/client.js';
import { useApi } from '@/api/useApi.js';
import ConfirmDialog from '@/components/ConfirmDialog.jsx';
import FormField from '@/components/FormField.jsx';
import { LoadError, Notice } from '@/components/Notice.jsx';
import Pagination from '@/components/Pagination.jsx';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import EventStatus from '@/events/EventStatus.jsx';
import { count, formatAmount, formatPrice, formatShortDateTime, listSeats } from '@/lib/format.js';
import { submitOnEnter } from '@/lib/submitOnEnter.js';
import NotFoundPage from '@/pages/NotFoundPage.jsx';
import ReservationStatus, { STATUS_NAMES } from '@/reservations/ReservationStatus.jsx';

const DEFAULT_SORT = 'createdAt-desc';
const SORTS = [
  [DEFAULT_SORT, 'Newest first'],
  ['createdAt-asc', 'Oldest first'],
  ['totalCents-desc', 'Highest amount'],
];
const linkClass = 'font-medium text-primary underline underline-offset-4';

/** Translates the page's address into the API query (FR-M2). */
function apiPath(id, params) {
  const query = new URLSearchParams();
  for (const name of ['q', 'status', 'page']) if (params.get(name)) query.set(name, params.get(name));
  const [sort, order] = (params.get('sort') ?? DEFAULT_SORT).split('-');
  query.set('sort', sort);
  query.set('order', order ?? 'asc');
  return `/events/${id}/reservations?${query}`;
}

/** The parts of a whole, as one line. The numbers are always written next to it. */
function SeatBar({ confirmed, held, available }) {
  return (
    <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
      {confirmed > 0 && <span className="min-w-1 bg-foreground" style={{ flexGrow: confirmed, flexBasis: 0 }} />}
      {held > 0 && <span className="min-w-1 bg-seat-held" style={{ flexGrow: held, flexBasis: 0 }} />}
      {available > 0 && <span className="min-w-1 bg-border" style={{ flexGrow: available, flexBasis: 0 }} />}
    </div>
  );
}

function Figure({ name, swatch, children }) {
  return (
    <div>
      <dt className="flex items-center gap-2 text-sm text-muted-foreground">
        {swatch && <span aria-hidden="true" className={`size-2.5 rounded-full ${swatch}`} />}
        {name}
      </dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums">{children}</dd>
    </div>
  );
}

function Sales({ totals, sections }) {
  const number = (n) => n.toLocaleString('en-GB');
  return (
    <section aria-label="Sales">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        <Figure name="Revenue">{formatAmount(totals.revenueCents)}</Figure>
        <Figure name="Sold" swatch="bg-foreground">
          {number(totals.confirmed)}
        </Figure>
        <Figure name="In checkout" swatch="bg-seat-held">
          {number(totals.held)}
        </Figure>
        <Figure name="Free" swatch="bg-border">
          {number(totals.available)}
        </Figure>
      </dl>
      <ul className="mt-8 grid gap-6">
        {sections.map((section) => (
          <li key={section.id}>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6">
              <h2 className="min-w-0 font-semibold break-words">
                {section.name}{' '}
                <span className="font-normal text-muted-foreground">· {formatPrice(section.priceCents)}</span>
              </h2>
              <span className="tabular-nums">{formatAmount(section.revenueCents)}</span>
            </div>
            <SeatBar {...section} />
            <p className="mt-2 text-sm text-muted-foreground tabular-nums">
              {number(section.confirmed)} of {number(section.total)} sold, {number(section.held)} in checkout,{' '}
              {number(section.available)} free
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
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
      className="mt-6 grid grid-cols-2 items-end gap-4 lg:grid-cols-[2fr_1fr_1fr_auto]"
    >
      <FormField
        label="Buyer’s name or e-mail"
        name="q"
        type="search"
        maxLength={100}
        defaultValue={params.get('q') ?? ''}
        className="col-span-2 lg:col-span-1"
      />
      <FormField as={NativeSelect} label="Status" name="status" defaultValue={params.get('status') ?? ''}>
        <NativeSelectOption value="">All</NativeSelectOption>
        {RESERVATION_STATUSES.map((status) => (
          <NativeSelectOption key={status} value={status}>
            {STATUS_NAMES[status]}
          </NativeSelectOption>
        ))}
      </FormField>
      <FormField as={NativeSelect} label="Sort by" name="sort" defaultValue={params.get('sort') ?? DEFAULT_SORT}>
        {SORTS.map(([value, label]) => (
          <NativeSelectOption key={value} value={value}>
            {label}
          </NativeSelectOption>
        ))}
      </FormField>
      <div className="col-span-2 flex gap-2 lg:col-span-1">
        <Button type="submit" className="h-11 flex-1">
          Show reservations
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

function ReservationRow({ reservation, onCancel }) {
  const { id, buyer, seats, status, totalCents, createdAt, canCancel } = reservation;
  return (
    <li className="flex flex-wrap items-start gap-x-6 gap-y-3 py-4 sm:px-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 font-semibold break-words">{buyer.name}</span>
          <ReservationStatus status={status} />
        </p>
        <p className="text-sm break-words text-muted-foreground">
          {buyer.email} · {formatShortDateTime(createdAt)}
        </p>
        <p className="mt-1 text-sm break-words tabular-nums">
          {count(seats.length, 'seat')}, {formatPrice(totalCents)} · {listSeats(seats)}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button asChild variant="ghost">
          <Link to={`/reservations/${id}/history`} aria-label={`History of the reservation of ${buyer.name}`}>
            History
          </Link>
        </Button>
        {canCancel && (
          <Button variant="outline" aria-label={`Cancel the reservation of ${buyer.name}`} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </li>
  );
}

function Reservations({ id, onChange }) {
  const [params, setParams] = useSearchParams();
  const { data, loading, error, refetch } = useApi(apiPath(id, params));
  // Stays when the dialog closes, so its text does not vanish while it fades out.
  const [chosen, setChosen] = useState(null);
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState('');
  const paid = chosen?.status === 'CONFIRMED';

  function show(next) {
    setDone('');
    // Filtering is not a new page: stay at the list.
    setParams(next, { preventScrollReset: true });
  }
  async function cancel() {
    try {
      await apiFetch(`/reservations/${chosen.id}/cancel`, { method: 'POST' });
      setDone(`The reservation of ${chosen.buyer.name} is cancelled.`);
    } finally {
      // Also after a refusal: then the list was out of date.
      refetch();
      onChange();
    }
  }

  return (
    <section className="mt-12 border-t pt-10">
      <h2 className="font-display text-2xl sm:text-3xl">Reservations</h2>
      {/* Starts over when the address changes, so the fields always show what is applied. */}
      <Filters key={params.toString()} params={params} onApply={show} />
      <div className="mt-8" aria-busy={loading}>
        <p role="status" className="min-h-5 text-sm text-muted-foreground">
          {done || (data && !error ? count(data.total, 'reservation') : '')}
        </p>
        {error ? (
          <div className="mt-2">
            {error.status === 400 ? (
              <Notice icon={Ticket} title="These filters are not valid">
                Choose Clear to see all reservations.
              </Notice>
            ) : (
              <LoadError title="Could not load the reservations" onRetry={refetch} />
            )}
          </div>
        ) : !data ? (
          <p className="py-6 text-muted-foreground">Loading reservations…</p>
        ) : data.data.length === 0 ? (
          <div className="mt-2">
            <Notice icon={Ticket} title={params.size > 0 ? 'No reservations match' : 'No reservations yet'}>
              {params.size > 0 ? 'Try fewer filters.' : 'They appear here as soon as somebody checks out.'}
            </Notice>
          </div>
        ) : (
          <ul className={`mt-2 divide-y border-y transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {data.data.map((reservation) => (
              <ReservationRow
                key={reservation.id}
                reservation={reservation}
                onCancel={() => {
                  setChosen(reservation);
                  setAsking(true);
                }}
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
        title={chosen ? `Cancel the reservation of ${chosen.buyer.name}?` : ''}
        description={
          paid
            ? 'Their tickets stop working, they get the money back and the seats are free again. This cannot be undone.'
            : 'Their checkout ends and the seats are free again. This cannot be undone.'
        }
        confirm="Cancel reservation"
        destructive
        onConfirm={cancel}
      />
    </section>
  );
}

/** What was sold for one event, and to whom (FR-M2, FR-M3). For its organizer and admins. */
export default function SalesPage() {
  const { id } = useParams();
  const { data, error, refetch } = useApi(`/events/${id}/sales`);
  const sales = data?.sales;

  if ([400, 403, 404].includes(error?.status)) return <NotFoundPage />;
  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <Link to="/organizer/events" className={linkClass}>
        All your events
      </Link>
      {error ? (
        <div className="mt-6">
          <LoadError title="Could not load the sales" onRetry={refetch} />
        </div>
      ) : !sales ? (
        <p role="status" className="mt-6 text-muted-foreground">
          Loading sales…
        </p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <h1 className="min-w-0 font-display text-3xl break-words sm:text-4xl">{sales.event.title}</h1>
              <EventStatus status={sales.event.status} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline">
                <Link to={`/organizer/events/${id}`}>Event details</Link>
              </Button>
              {['PUBLISHED', 'CLOSED'].includes(sales.event.status) && (
                <Button asChild>
                  <Link to={`/organizer/events/${id}/check-in`}>Check tickets</Link>
                </Button>
              )}
            </div>
          </div>
          <p className="mt-2 text-muted-foreground">
            {formatShortDateTime(sales.event.startsAt)} · {sales.event.venue}
          </p>
          <div className="mt-8">
            {sales.event.status === 'DRAFT' ? (
              <Notice icon={Ticket} title="Nothing to sell yet">
                Publish the event first. Then its sales appear here.
              </Notice>
            ) : (
              <Sales {...sales} />
            )}
          </div>
          {sales.event.status !== 'DRAFT' && <Reservations id={id} onChange={refetch} />}
        </>
      )}
    </div>
  );
}
