import { CircleCheck, CircleX, LoaderCircle, Ticket } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, apiFetch, messageOf } from '@/api/client.js';
import { useApi } from '@/api/useApi.js';
import FormField from '@/components/FormField.jsx';
import { LoadError, Notice } from '@/components/Notice.jsx';
import { Button } from '@/components/ui/button';
import EventStatus from '@/events/EventStatus.jsx';
import { count, formatPreciseTime, formatShortDateTime, seatName } from '@/lib/format.js';
import { submitOnEnter } from '@/lib/submitOnEnter.js';
import NotFoundPage from '@/pages/NotFoundPage.jsx';
import CameraScanner from './CameraScanner.jsx';
import { createNewCodeFilter } from './newCodes.js';

const DAY = 86_400_000;
const REFUSED = {
  TICKET_USED: 'Already used',
  TICKET_CANCELLED: 'Cancelled ticket',
  TICKET_UNKNOWN: 'Not a ticket for this event',
};

/** The answer, to be read at a glance: by colour, by sign and in words. */
function Answer({ answer }) {
  if (!answer) {
    return (
      <div className="flex min-h-44 items-center justify-center rounded-lg border border-dashed border-input/60 p-6 text-center text-muted-foreground">
        The answer for each ticket appears here.
      </div>
    );
  }
  const { ok, title, ticket, note, at } = answer;
  const Icon = ok ? CircleCheck : CircleX;
  return (
    <div
      className={`flex min-h-44 items-start gap-4 rounded-lg p-6 ${ok ? 'bg-primary text-primary-foreground' : 'bg-destructive text-background'}`}
    >
      <Icon aria-hidden="true" className="size-12 shrink-0" />
      <div className="min-w-0">
        <p className="font-display text-3xl">{title}</p>
        {ticket && (
          <>
            <p className="mt-2 text-xl font-semibold break-words">{seatName(ticket)}</p>
            <p className="break-words">{ticket.holder}</p>
          </>
        )}
        {note && <p className="mt-2 font-medium">{note}</p>}
        {/* Tells two equal answers in a row apart. */}
        <p className="mt-2 text-sm">Checked {formatPreciseTime(at)}</p>
      </div>
    </div>
  );
}

function Checker({ event, onAdmitted }) {
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  const working = useRef(false);
  const [isNew] = useState(() => createNewCodeFilter());

  async function check(code) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    const at = new Date().toISOString();
    try {
      const { ticket } = await apiFetch(`/events/${event.id}/check-ins`, { method: 'POST', body: { code } });
      setAnswer({ ok: true, title: 'Let them in', ticket, at });
      navigator.vibrate?.(80);
      setTyped('');
      onAdmitted();
    } catch (error) {
      const title = error instanceof ApiError && REFUSED[error.code];
      const ticket = error.details?.find(({ sectionName }) => sectionName);
      const used = error.code === 'TICKET_USED' && `Used ${formatPreciseTime(ticket.checkedInAt)}`;
      setAnswer({ ok: false, title: title || 'Not checked', ticket, note: title ? used : messageOf(error), at });
      navigator.vibrate?.([80, 60, 80]);
      // Keep what could not be checked, to try again.
      if (title) setTyped('');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mt-8 grid items-start gap-8 lg:grid-cols-2">
      <div role="status" aria-live="assertive">
        <Answer answer={answer} />
      </div>
      <div>
        <CameraScanner
          onCode={(code) => {
            // While one is checked, the next stays unseen, so it is not lost.
            if (!working.current && isNew(code, performance.now())) check(code);
          }}
        />
        <form
          className="mt-8 flex items-end gap-3"
          onKeyDown={submitOnEnter}
          onSubmit={(submit) => {
            submit.preventDefault();
            if (typed.trim()) check(typed);
          }}
        >
          <FormField
            label="Or type the ticket code"
            className="min-w-0 flex-1"
            value={typed}
            onChange={(change) => setTyped(change.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={100}
            autoFocus
          />
          <Button type="submit" className="h-11" aria-disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" />}
            Check
          </Button>
        </form>
      </div>
    </div>
  );
}

/** Scanning tickets at the entrance (FR-C1). For the organizer of the event and admins. */
export default function CheckInPage() {
  const { id } = useParams();
  const { data, error, refetch } = useApi(`/events/${id}/sales`);
  const { event, totals } = data?.sales ?? {};
  const [openedAt] = useState(() => Date.now());

  if ([400, 403, 404].includes(error?.status)) return <NotFoundPage />;
  const early = event && new Date(event.startsAt) - openedAt > DAY;
  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <Link to={`/organizer/events/${id}/sales`} className="font-medium text-primary underline underline-offset-4">
        Sales and reservations
      </Link>
      {event ? (
        <>
          <h1 className="mt-4 font-display text-3xl sm:text-4xl">Check tickets</h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="min-w-0 font-semibold break-words">{event.title}</p>
            <EventStatus status={event.status} />
          </div>
          <p className="text-muted-foreground">
            {formatShortDateTime(event.startsAt)} · {event.venue}
          </p>
          {event.status === 'DRAFT' ? (
            <div className="mt-8">
              <Notice icon={Ticket} title="No tickets yet">
                Publish the event first.
              </Notice>
            </div>
          ) : (
            <>
              <p className="mt-4 text-lg tabular-nums">
                <span className="font-semibold">{totals.checkedIn.toLocaleString('en-GB')}</span> of{' '}
                {count(totals.confirmed, 'ticket')} used
              </p>
              {early && event.status === 'PUBLISHED' && (
                <p className="mt-2 max-w-xl text-sm text-muted-foreground">
                  The event is more than a day away. A ticket you check now counts as used, and its reservation can no
                  longer be cancelled.
                </p>
              )}
              <Checker event={event} onAdmitted={refetch} />
            </>
          )}
        </>
      ) : error ? (
        <div className="mt-6">
          <LoadError title="Could not load the event" onRetry={refetch} />
        </div>
      ) : (
        <p role="status" className="mt-6 text-muted-foreground">
          Loading event…
        </p>
      )}
    </div>
  );
}
