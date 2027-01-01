import { Link, useParams } from 'react-router';
import { useApi } from '@/api/useApi.js';
import { LoadError } from '@/components/Notice.jsx';
import { formatDateTime, seatName } from '@/lib/format.js';
import NotFoundPage from '@/pages/NotFoundPage.jsx';
import IssuedTicket from './IssuedTicket.jsx';

const linkClass = 'font-medium text-primary underline underline-offset-4';

/** No ticket shape and no code: it lets nobody in any more. */
function Cancelled({ event, ...seat }) {
  return (
    <>
      <p className="text-lg">
        {event.status === 'CANCELLED' ? 'The organizer cancelled this event.' : 'The seat is free for others again.'}
      </p>
      <h2 className="mt-8 text-lg font-semibold break-words">{event.title}</h2>
      <p className="text-muted-foreground">
        {formatDateTime(event.startsAt)} · {event.venue}
      </p>
      <p className="mt-2 break-words">{seatName(seat)}</p>
    </>
  );
}

/** One ticket of the user, to show at the entrance (FR-T1). */
export default function TicketPage() {
  const { id } = useParams();
  const { data, error, refetch } = useApi(`/tickets/${id}`);

  if (error?.status === 404 || error?.status === 400) return <NotFoundPage />;
  const ticket = data?.ticket.id === id ? data.ticket : null;

  return (
    <article className="mx-auto w-full max-w-lg px-5 py-10 sm:px-8">
      <Link to="/tickets" className={linkClass}>
        Your tickets
      </Link>
      {error ? (
        <div className="mt-6">
          <LoadError title="Could not load this ticket" onRetry={refetch} />
        </div>
      ) : !ticket ? (
        <p role="status" className="mt-6 text-muted-foreground">
          Loading ticket…
        </p>
      ) : (
        <>
          <h1 className="mt-4 mb-6 font-display text-3xl sm:text-4xl">
            {ticket.status === 'CANCELLED' ? 'Ticket cancelled' : 'Your ticket'}
          </h1>
          {ticket.status === 'CANCELLED' ? <Cancelled {...ticket} /> : <IssuedTicket event={ticket.event} seat={ticket} />}
          <p className="mt-8 flex flex-wrap gap-x-5 gap-y-2">
            {/* Downloading and cancelling are there: both are for the whole reservation. */}
            <Link to={`/reservations/${ticket.reservationId}`} className={linkClass}>
              See the whole reservation
            </Link>
            <Link to={`/tickets/${ticket.id}/history`} className={linkClass}>
              See everything that happened
            </Link>
          </p>
        </>
      )}
    </article>
  );
}
