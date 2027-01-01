import { qrCode } from '@f1/shared';
import { CircleAlert, Download, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, apiFetch, downloadFile, messageOf } from '@/api/client.js';
import { useApi } from '@/api/useApi.js';
import { ConfirmAction } from '@/components/ConfirmDialog.jsx';
import { LoadError } from '@/components/Notice.jsx';
import Ticket from '@/components/Ticket.jsx';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { count, formatDateTime, formatDuration, formatPrice, formatShortDateTime, seatName } from '@/lib/format.js';
import NotFoundPage from '@/pages/NotFoundPage.jsx';
import { useCountdown } from './useCountdown.js';

const TITLES = {
  HELD: 'Checkout',
  CONFIRMED: 'Your tickets',
  EXPIRED: 'Your time ran out',
  CANCELLED: 'Reservation cancelled',
};

function EventFacts({ event }) {
  return (
    <>
      <p className="font-display text-2xl leading-tight break-words">{event.title}</p>
      <p className="mt-3">
        <time dateTime={event.startsAt}>{formatDateTime(event.startsAt)}</time>
      </p>
      <p className="text-ticket-foreground/70">{event.venue}</p>
    </>
  );
}

function Total({ cents }) {
  return (
    <p className="flex justify-between gap-4 text-lg font-semibold tabular-nums">
      <span>Total</span>
      <span>{formatPrice(cents)}</span>
    </p>
  );
}

function SeatPrices({ seats }) {
  return (
    <ul className="divide-y">
      {seats.map((seat) => (
        <li key={seat.ticketId} className="flex justify-between gap-4 py-2">
          <span className="min-w-0 break-words">{seatName(seat)}</span>
          <span className="shrink-0 tabular-nums">{formatPrice(seat.priceCents)}</span>
        </li>
      ))}
    </ul>
  );
}

/** @param {{ reservation: object, onChange: (reservation: object) => void, onStale: () => void }} props */
function Held({ reservation, onChange, onStale }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // While a payment is under way, its own answer says how it ended.
  const left = useCountdown(reservation, () => !busy && onStale());
  const free = reservation.totalCents === 0;

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      onChange((await apiFetch(`/reservations/${reservation.id}/confirm`, { method: 'POST' })).reservation);
    } catch (error) {
      setBusy(false);
      // Run out or cancelled meanwhile: show the real state instead of a message.
      if (error instanceof ApiError && error.status === 409) onStale();
      else setProblem(messageOf(error));
    }
  }

  return (
    <div className="mt-8 grid items-start gap-10 lg:grid-cols-2">
      {/* Paying comes before the list, which may be 20 seats long. */}
      <section aria-label="Payment">
        <Ticket
          stub={
            <div className="flex w-full items-center justify-between gap-4">
              <span className="text-ticket-foreground/70">Time left</span>
              <span role="timer" className="font-display text-4xl tabular-nums">
                {formatDuration(left)}
              </span>
            </div>
          }
        >
          <EventFacts event={reservation.event} />
        </Ticket>
        <div className="mt-6">
          <Total cents={reservation.totalCents} />
        </div>
        {problem && (
          <Alert variant="destructive" className="mt-5">
            <CircleAlert />
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        <div className="mt-6 flex flex-wrap gap-3">
          <Button size="lg" aria-disabled={busy} onClick={confirm}>
            {busy && <LoaderCircle className="animate-spin" />}
            {free ? 'Get the tickets' : `Pay ${formatPrice(reservation.totalCents)}`}
          </Button>
          <ConfirmAction
            trigger="Cancel checkout"
            title="Cancel this checkout?"
            description="The seats become free for others right away."
            confirm="Cancel checkout"
            destructive
            size="lg"
            disabled={busy}
            onConfirm={async () =>
              onChange((await apiFetch(`/reservations/${reservation.id}/cancel`, { method: 'POST' })).reservation)
            }
          />
        </div>
        {!free && (
          <p className="mt-4 text-sm text-muted-foreground">
            This is a student project: the payment is simulated and no money is taken.
          </p>
        )}
      </section>
      <section aria-labelledby="checkout-seats">
        <h2 id="checkout-seats" className="mb-2 text-lg font-semibold">
          {count(reservation.seats.length, 'seat')}
        </h2>
        <SeatPrices seats={reservation.seats} />
      </section>
    </div>
  );
}

function QrCode({ text, className }) {
  const { size, path } = qrCode(text);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="QR code" className={className}>
      <path d={path} fill="#000" />
    </svg>
  );
}

function IssuedTicket({ event, seat }) {
  const parts = [
    ['Section', seat.sectionName],
    ...(seat.rowLabel ? [['Row', seat.rowLabel]] : []),
    [seat.rowLabel ? 'Seat' : 'Place', seat.seatNumber],
  ];
  return (
    <Ticket
      stub={
        <dl className="flex w-full justify-between gap-4">
          {parts.map(([name, value]) => (
            <div key={name} className="min-w-0">
              <dt className="text-sm text-ticket-foreground/70">{name}</dt>
              <dd className="truncate text-xl font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      }
    >
      <EventFacts event={event} />
      <div className="mt-5 flex items-center gap-4 sm:gap-5">
        <QrCode text={seat.code} className="size-28 shrink-0 sm:size-32" />
        <div className="min-w-0">
          <p className="text-sm text-ticket-foreground/70">Ticket code</p>
          <p className="font-medium tabular-nums">{seat.code.match(/.{1,4}/g).join(' ')}</p>
          {seat.checkedInAt && <p className="mt-2 font-semibold">Used {formatShortDateTime(seat.checkedInAt)}</p>}
        </div>
      </div>
    </Ticket>
  );
}

/** All tickets of the reservation in one file, to print or to keep on the phone (FR-T3). */
function DownloadTickets({ reservation, onStale }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  async function download() {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
      await downloadFile(`/reservations/${reservation.id}/tickets.pdf?${new URLSearchParams({ timeZone })}`);
    } catch (error) {
      // Cancelled meanwhile: show that instead of a message.
      if (error instanceof ApiError && error.status === 409) onStale();
      else setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6">
      <Button size="lg" aria-disabled={busy} onClick={download}>
        {busy ? <LoaderCircle className="animate-spin" /> : <Download />}
        Download as PDF
      </Button>
      {problem && (
        <Alert variant="destructive" className="mt-5">
          <CircleAlert />
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function Confirmed({ reservation, onChange, onStale }) {
  const until = formatDateTime(reservation.cancellableUntil);
  const paid = reservation.totalCents > 0;
  return (
    <>
      <DownloadTickets reservation={reservation} onStale={onStale} />
      <ul className="mt-8 grid gap-6 md:grid-cols-2">
        {reservation.seats.map((seat) => (
          <li key={seat.ticketId}>
            <IssuedTicket event={reservation.event} seat={seat} />
          </li>
        ))}
      </ul>
      <section className="mt-10 border-t pt-6">
        {reservation.canCancel ? (
          <>
            <p className="mb-4 text-muted-foreground">
              You can cancel until {until}
              {paid && ' and get your money back'}.
            </p>
            <ConfirmAction
              trigger="Cancel the reservation"
              title={`Cancel ${count(reservation.seats.length, 'ticket')}?`}
              description={`The tickets stop working and the seats are free for others.${paid ? ` You get ${formatPrice(reservation.totalCents)} back.` : ''}`}
              confirm="Cancel the reservation"
              destructive
              onConfirm={async () =>
                onChange((await apiFetch(`/reservations/${reservation.id}/cancel`, { method: 'POST' })).reservation)
              }
            />
          </>
        ) : (
          <p className="text-muted-foreground">
            {reservation.seats.some((seat) => seat.checkedInAt)
              ? 'A ticket was already used, so this reservation can no longer be cancelled.'
              : `These tickets could be cancelled until ${until}.`}
          </p>
        )}
      </section>
    </>
  );
}

function Ended({ reservation }) {
  const price = formatPrice(reservation.totalCents);
  const canChooseAgain = reservation.event.status === 'PUBLISHED';
  const why = {
    EXPIRED: 'The checkout was not finished in time, so the seats are free for others again.',
    CANCELLED:
      reservation.event.status === 'CANCELLED'
        ? 'The organizer cancelled this event.'
        : 'The seats are free for others again.',
  };
  return (
    <div className="mt-6 max-w-xl">
      <p className="text-lg">{why[reservation.status]}</p>
      {reservation.refund && (
        <p className="mt-2 text-lg">
          {reservation.refund === 'DONE' ? `${price} was paid back.` : `${price} is on its way back to you.`}
        </p>
      )}
      <h2 className="mt-8 text-lg font-semibold break-words">{reservation.event.title}</h2>
      <p className="mb-3 text-muted-foreground">
        {formatDateTime(reservation.event.startsAt)} · {reservation.event.venue}
      </p>
      <SeatPrices seats={reservation.seats} />
      <div className="border-t pt-3">
        <Total cents={reservation.totalCents} />
      </div>
      {canChooseAgain && (
        <Button asChild className="mt-8">
          <Link to={`/events/${reservation.event.id}`}>Choose seats again</Link>
        </Button>
      )}
    </div>
  );
}

function ReservationView({ loaded, refetch }) {
  // The answer to a payment or cancellation, until the page is loaded again.
  const [changed, setChanged] = useState(null);
  const reservation = changed?.instead === loaded ? changed.reservation : loaded;
  const change = (next) => setChanged({ instead: loaded, reservation: next });
  const View = { HELD: Held, CONFIRMED: Confirmed, EXPIRED: Ended, CANCELLED: Ended }[reservation.status];

  return (
    <article className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <Link to="/reservations" className="font-medium text-primary underline underline-offset-4">
        Your reservations
      </Link>
      {/* Announced when it changes. Not `role="status"`: that would replace the role of the heading. */}
      <h1 aria-live="polite" aria-atomic="true" className="mt-4 font-display text-3xl sm:text-4xl">
        {reservation.status === 'CANCELLED' && !reservation.confirmedAt ? 'Checkout cancelled' : TITLES[reservation.status]}
      </h1>
      <View reservation={reservation} onChange={change} onStale={refetch} />
      {reservation.status !== 'HELD' && (
        <p className="mt-10">
          <Link
            to={`/reservations/${reservation.id}/history`}
            className="font-medium text-primary underline underline-offset-4"
          >
            See everything that happened
          </Link>
        </p>
      )}
    </article>
  );
}

/** One reservation: the countdown, the tickets, or how it ended (W1, W2). */
export default function ReservationPage() {
  const { id } = useParams();
  const { data, error, refetch } = useApi(`/reservations/${id}`);

  if (error?.status === 404 || error?.status === 400) return <NotFoundPage />;
  if (error) {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <LoadError title="Could not load this reservation" onRetry={refetch} />
      </div>
    );
  }
  if (data?.reservation.id !== id) {
    return (
      <p role="status" className="mx-auto w-full max-w-6xl px-5 py-10 text-muted-foreground sm:px-8">
        Loading reservation…
      </p>
    );
  }
  return <ReservationView key={id} loaded={data.reservation} refetch={refetch} />;
}
