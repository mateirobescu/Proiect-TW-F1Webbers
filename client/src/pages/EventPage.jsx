import { Armchair, Minus, Plus } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { useApi } from '@/api/useApi.js';
import { LoadError } from '@/components/Notice.jsx';
import { SeatLegend } from '@/components/Seat.jsx';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import EventStatus from '@/events/EventStatus.jsx';
import { count, formatDateTime, formatPrice } from '@/lib/format.js';
import NotFoundPage from '@/pages/NotFoundPage.jsx';
import PicksPanel from '@/picking/PicksPanel.jsx';
import { useSeatPicks } from '@/picking/useSeatPicks.js';
import SeatMap from '@/seatmap/SeatMap.jsx';

const CLOSED_NOTES = {
  DRAFT: 'This is a draft. It appears in the list once it is published.',
  CLOSED: 'This event has already started, so its seats can no longer be reserved.',
  CANCELLED: 'This event was cancelled.',
};

/** Picks a number of standing places, which have no seat of their own on the map. */
function PlaceCounter({ name, value, max, onChange }) {
  return (
    <span className="flex items-center gap-1">
      <Button
        variant="outline"
        size="icon"
        aria-label={`One place less, ${name}`}
        disabled={value === 0}
        onClick={() => onChange(value - 1)}
      >
        <Minus />
      </Button>
      <output aria-label={`Places, ${name}`} className="w-8 text-center font-semibold tabular-nums">
        {value}
      </output>
      <Button
        variant="outline"
        size="icon"
        aria-label={`One place more, ${name}`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus />
      </Button>
    </span>
  );
}

function SectionList({ layout, sections, open, places, onPlaces }) {
  const counts = new Map(sections.map((section) => [section.id, section]));
  const describe = ({ id }) => {
    const { total, available } = counts.get(id);
    if (!open) return count(total, 'place');
    return available > 0 ? `${available.toLocaleString('en-GB')} left` : 'Sold out';
  };
  return (
    <ul className="divide-y">
      {layout.sections.map((section) => (
        <li key={section.id} className="py-2.5">
          <span className="flex items-baseline justify-between gap-4">
            <span className="min-w-0 font-medium break-words">{section.name}</span>
            <span className="shrink-0 font-semibold tabular-nums">{formatPrice(section.price)}</span>
          </span>
          <span className="flex items-center justify-between gap-4">
            <span className="text-sm text-muted-foreground tabular-nums">{describe(section)}</span>
            {open && section.type === 'STANDING' && (
              <PlaceCounter
                name={section.name}
                value={places[section.id] ?? 0}
                max={counts.get(section.id).available}
                onChange={(value) => onPlaces(section.id, value)}
              />
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function EventView({ event, seats, refetchSeats }) {
  const picked = useSeatPicks(event, seats);
  const open = event.status === 'PUBLISHED';

  return (
    <article className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <header>
        <div className="mb-3 flex flex-wrap items-center gap-3 empty:hidden">
          {!open && <EventStatus status={event.status} />}
          {event.canManage && (
            <Link to={`/organizer/events/${event.id}`} className="font-medium text-primary underline underline-offset-4">
              Manage this event
            </Link>
          )}
        </div>
        <h1 className="font-display text-3xl break-words sm:text-4xl">{event.title}</h1>
        <p className="mt-4 text-lg">
          <time dateTime={event.startsAt}>{formatDateTime(event.startsAt)}</time>
        </p>
        <p className="text-lg text-muted-foreground">{event.venue}</p>
      </header>

      {!open && (
        <Alert className="mt-6" role="note">
          <AlertDescription>{CLOSED_NOTES[event.status]}</AlertDescription>
        </Alert>
      )}

      <div className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-label="Seat map" className="min-w-0">
          <SeatMap
            layout={event.layout}
            states={open ? picked.states : undefined}
            sections={open ? seats.sections : undefined}
            selected={open ? picked.selected : undefined}
            onToggle={open ? picked.toggleSeat : undefined}
          />
          {open && (
            <div className="mt-5">
              <SeatLegend />
            </div>
          )}
        </section>
        <aside>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Armchair className="size-5 text-muted-foreground" aria-hidden="true" />
            {open ? count(seats.sections.reduce((sum, { available }) => sum + available, 0), 'free seat') : 'Seats'}
          </h2>
          <SectionList
            layout={event.layout}
            sections={seats.sections}
            open={open}
            places={picked.places}
            onPlaces={picked.setPlaces}
          />
          {open && (
            <section aria-labelledby="your-seats" className="mt-8">
              <h2 id="your-seats" className="text-lg font-semibold">
                Your seats
              </h2>
              <PicksPanel picked={picked} onRefused={refetchSeats} />
            </section>
          )}
        </aside>
      </div>

      <section className="mt-12 border-t pt-8">
        <h2 className="font-display text-2xl sm:text-3xl">About this event</h2>
        {event.description && <p className="mt-4 max-w-[65ch] break-words whitespace-pre-line">{event.description}</p>}
        <p className="mt-4 text-muted-foreground">Organized by {event.organizerName}</p>
      </section>
    </article>
  );
}

export default function EventPage() {
  const { id } = useParams();
  const event = useApi(`/events/${id}`);
  const seats = useApi(`/events/${id}/seats`);
  const error = event.error ?? seats.error;

  if (error?.status === 404 || error?.status === 400) return <NotFoundPage />;
  if (error) {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <LoadError
          title="Could not load this event"
          onRetry={() => {
            event.refetch();
            seats.refetch();
          }}
        />
      </div>
    );
  }
  if (event.data?.event.id !== id || !seats.data) {
    return (
      <p role="status" className="mx-auto w-full max-w-6xl px-5 py-10 text-muted-foreground sm:px-8">
        Loading event…
      </p>
    );
  }
  return <EventView key={id} event={event.data.event} seats={seats.data} refetchSeats={seats.refetch} />;
}
