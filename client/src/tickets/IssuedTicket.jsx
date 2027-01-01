import { qrCode } from '@f1/shared';
import Ticket from '@/components/Ticket.jsx';
import { formatDateTime, formatShortDateTime } from '@/lib/format.js';

/** What the event is, when and where, on a ticket. */
export function EventFacts({ event }) {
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

function QrCode({ text, className }) {
  const { size, path } = qrCode(text);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="QR code" className={className}>
      <path d={path} fill="#000" />
    </svg>
  );
}

/**
 * A valid ticket, as it is shown at the entrance.
 *
 * @param {{ event: object, seat: { sectionName: string, rowLabel: string, seatNumber: number, code: string, checkedInAt: string | null } }} props
 */
export default function IssuedTicket({ event, seat }) {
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
