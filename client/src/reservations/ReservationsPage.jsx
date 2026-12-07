import { RESERVATION_STATUSES } from '@f1/shared';
import { Ticket } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '@/api/useApi.js';
import FormField from '@/components/FormField.jsx';
import { LoadError, Notice } from '@/components/Notice.jsx';
import Pagination from '@/components/Pagination.jsx';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { count, formatPrice, formatShortDateTime } from '@/lib/format.js';
import ReservationStatus, { STATUS_NAMES } from './ReservationStatus.jsx';

/** The user's own reservations, newest first (FR-T2). */
export default function ReservationsPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const query = new URLSearchParams({ page: params.get('page') ?? '1', ...(status && { status }) });
  const { data, loading, error, refetch } = useApi(`/reservations?${query}`);

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <h1 className="font-display text-3xl sm:text-4xl">Your reservations</h1>
      <FormField
        as={NativeSelect}
        label="Status"
        className="mt-6 max-w-52"
        value={status}
        onChange={(event) => setParams(event.target.value ? { status: event.target.value } : {})}
      >
        <NativeSelectOption value="">All</NativeSelectOption>
        {RESERVATION_STATUSES.map((value) => (
          <NativeSelectOption key={value} value={value}>
            {STATUS_NAMES[value]}
          </NativeSelectOption>
        ))}
      </FormField>

      <div className="mt-6" aria-busy={loading}>
        {error ? (
          <LoadError title="Could not load your reservations" onRetry={refetch} />
        ) : !data ? (
          <p role="status" className="py-6 text-muted-foreground">
            Loading reservations…
          </p>
        ) : data.data.length === 0 ? (
          <Notice icon={Ticket} title={status ? 'No reservations with this status' : 'No reservations yet'}>
            {status ? (
              'Choose another status.'
            ) : (
              <>
                <p>Your tickets appear here once you check out.</p>
                <Button asChild variant="outline" className="mt-4">
                  <Link to="/">See the events</Link>
                </Button>
              </>
            )}
          </Notice>
        ) : (
          <ul className={`divide-y border-y transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {data.data.map((reservation) => (
              <li key={reservation.id}>
                <Link
                  to={`/reservations/${reservation.id}`}
                  className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-md py-4 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:px-3"
                >
                  <span className="min-w-0 flex-1 basis-60">
                    <span className="block font-semibold break-words">{reservation.event.title}</span>
                    <span className="block text-sm text-muted-foreground">
                      {formatShortDateTime(reservation.event.startsAt)} · {reservation.event.venue}
                    </span>
                  </span>
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {count(reservation.seatCount, 'seat')} · {formatPrice(reservation.totalCents)}
                  </span>
                  <ReservationStatus status={reservation.status} />
                </Link>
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
