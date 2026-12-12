import { Link, useParams } from 'react-router';
import { useApi } from '@/api/useApi.js';
import { useAuth } from '@/auth/AuthProvider.jsx';
import { LoadError } from '@/components/Notice.jsx';
import { formatPreciseTime } from '@/lib/format.js';
import NotFoundPage from '@/pages/NotFoundPage.jsx';
import { entryNote, entryTitle, groupEntries } from './entries.js';

const ACTORS = {
  SYSTEM: 'Automatically',
  YOU: 'You',
  OWNER: 'The buyer',
  ORGANIZER: 'The organizer',
  ADMIN: 'An admin',
  OTHER: 'Somebody without access',
};
const actorText = ({ kind, name }) => (name && kind !== 'YOU' ? `${ACTORS[kind]}, ${name}` : ACTORS[kind]);

function TimelineItem({ group, sectionNames }) {
  const [entry] = group;
  const done = entry.outcome === 'SUCCESS';
  const note = entryNote(group, sectionNames);
  return (
    <li className="relative border-l pb-8 pl-6 last:border-transparent last:pb-0">
      {/* Filled for what happened, hollow for what was refused or failed. */}
      <span
        aria-hidden="true"
        className={`absolute top-1.5 -left-[7px] size-[13px] rounded-full border-2 ${done ? 'border-primary bg-primary' : 'border-destructive bg-background'}`}
      />
      <p className="font-semibold">{entryTitle(entry, group.length)}</p>
      <p className="text-sm text-muted-foreground">
        <time dateTime={entry.occurredAt}>{formatPreciseTime(entry.occurredAt)}</time> · {actorText(entry.actor)}
      </p>
      {note && <p className="mt-1 text-sm break-words">{note}</p>}
    </li>
  );
}

/**
 * Everything that happened to one reservation or ticket, read from the audit
 * log (FR-U5). For its owner, the organizer of the event and admins.
 *
 * @param {{ of: 'reservations' | 'tickets' }} props
 */
export default function HistoryPage({ of }) {
  const { id } = useParams();
  const { user } = useAuth();
  const { data, error, refetch } = useApi(`/${of}/${id}/history`);

  if (error?.status === 404 || error?.status === 400) return <NotFoundPage />;
  const history = data?.history;
  const sectionNames = new Map(history?.event.sections.map(({ id: key, name }) => [key, name]));
  // The reservation page is only for its owner, who started the checkout.
  const isOwner = history?.entries.some(({ action, actor }) => action === 'HOLD_CREATED' && actor.kind === 'YOU');

  return (
    <article className="mx-auto w-full max-w-2xl px-5 py-10 sm:px-8">
      <h1 className="font-display text-3xl sm:text-4xl">{of === 'tickets' ? 'Ticket history' : 'Reservation history'}</h1>
      {error ? (
        <div className="mt-6">
          <LoadError title="Could not load the history" onRetry={refetch} />
        </div>
      ) : !history ? (
        <p role="status" className="mt-6 text-muted-foreground">
          Loading history…
        </p>
      ) : (
        <>
          <p className="mt-4 text-lg break-words">{history.event.title}</p>
          <p className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
            {isOwner && (
              <Link to={`/reservations/${history.reservationId}`} className="font-medium text-primary underline underline-offset-4">
                {of === 'tickets' ? 'All tickets of this reservation' : 'Back to the reservation'}
              </Link>
            )}
            {!isOwner && of === 'tickets' && (
              <Link
                to={`/reservations/${history.reservationId}/history`}
                className="font-medium text-primary underline underline-offset-4"
              >
                History of the whole reservation
              </Link>
            )}
            {/* Who is not the owner but may read this manages the event. */}
            {!isOwner && (
              <Link
                to={`/organizer/events/${history.event.id}/sales`}
                className="font-medium text-primary underline underline-offset-4"
              >
                Sales and reservations of this event
              </Link>
            )}
            {user.role === 'ADMIN' && (
              <Link
                to={`/admin/audit?target=${history.reservationId}`}
                className="font-medium text-primary underline underline-offset-4"
              >
                Open in the audit log
              </Link>
            )}
          </p>
          <ol className="mt-8 ml-2">
            {groupEntries(history.entries).map((group) => (
              <TimelineItem key={group[0].id} group={group} sectionNames={sectionNames} />
            ))}
          </ol>
        </>
      )}
    </article>
  );
}
