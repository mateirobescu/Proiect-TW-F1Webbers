import { countSeats, createEventSchemas, createLayoutSchema } from '@f1/shared';
import { CircleAlert, LoaderCircle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, apiFetch, messageOf } from '@/api/client.js';
import { useApi } from '@/api/useApi.js';
import { ConfirmAction } from '@/components/ConfirmDialog.jsx';
import FormField from '@/components/FormField.jsx';
import { LoadError } from '@/components/Notice.jsx';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import EventStatus from '@/events/EventStatus.jsx';
import { fieldErrors, zodErrors } from '@/lib/fieldErrors.js';
import { count, fromLocalInput, toLocalInput } from '@/lib/format.js';
import { submitOnEnter } from '@/lib/submitOnEnter.js';
import NotFoundPage from '@/pages/NotFoundPage.jsx';
import SeatMap from '@/seatmap/SeatMap.jsx';
import LayoutEditor from './LayoutEditor.jsx';

const emptyEvent = (templates) => ({ title: '', description: '', venue: '', startsAt: '', layout: templates[0].layout });
const valuesOf = ({ title, description, venue, startsAt, layout }) => ({
  title,
  description,
  venue,
  startsAt: toLocalInput(startsAt),
  layout,
});

function EventForm({ event, templates, maxCapacity, onSaved }) {
  const navigate = useNavigate();
  const [initial, setInitial] = useState(() => (event ? valuesOf(event) : emptyEvent(templates)));
  const [values, setValues] = useState(initial);
  // The preview keeps the last layout that can be drawn while a field is half typed.
  const [preview, setPreview] = useState(initial.layout);
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(0);
  const form = useRef(null);
  const schemas = useMemo(() => createEventSchemas({ maxCapacity }), [maxCapacity]);

  const status = event?.status ?? 'DRAFT';
  const editable = status === 'DRAFT' || status === 'PUBLISHED';
  const dirty = JSON.stringify(values) !== JSON.stringify(initial);

  // Only after a failed save: errors also change while the user is typing.
  useEffect(() => {
    if (failures > 0) form.current.querySelector('[aria-invalid="true"]')?.focus();
  }, [failures]);

  /** Changes some values and drops the errors about them. */
  function set(changes) {
    setValues((previous) => ({ ...previous, ...changes }));
    setErrors((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([path]) => !(path.split('.')[0] in changes))),
    );
    setSaved(false);
  }
  function setLayout(layout) {
    set({ layout });
    const parsed = createLayoutSchema({ maxCapacity }).safeParse(layout);
    if (parsed.success) setPreview(parsed.data);
  }

  async function save(submitted) {
    submitted.preventDefault();
    if (busy) return;
    setMessage('');
    setSaved(false);
    const parsed = schemas.create.safeParse({ ...values, startsAt: fromLocalInput(values.startsAt) });
    if (!parsed.success) {
      setErrors(zodErrors(parsed.error));
      setFailures((n) => n + 1);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const answer = event
        ? await apiFetch(`/events/${event.id}`, { method: 'PATCH', body: parsed.data })
        : await apiFetch('/events', { method: 'POST', body: parsed.data });
      if (!event) {
        navigate(`/organizer/events/${answer.event.id}`, { replace: true });
        return;
      }
      const next = valuesOf(answer.event);
      setInitial(next);
      setValues(next);
      setPreview(next.layout);
      setSaved(true);
      onSaved(answer.event);
    } catch (error) {
      const details = error instanceof ApiError ? error.details : [];
      // Problems with the layout as a whole, such as seats in use, belong under the message.
      const general = details.filter(({ field, issue }) => field === 'body.layout' && issue !== error.message);
      setErrors(fieldErrors(details.filter(({ field }) => field !== 'body.layout')));
      setFailures((n) => n + 1);
      setMessage([messageOf(error), ...general.map(({ issue }) => issue)].join('. '));
    } finally {
      setBusy(false);
    }
  }

  const act = (action) => async () => {
    const answer = await apiFetch(`/events/${event.id}/${action}`, { method: 'POST' });
    onSaved(answer.event);
  };
  const field = (name) => ({
    value: values[name],
    error: errors[name],
    disabled: !editable,
    onChange: (changed) => set({ [name]: changed.target.value }),
  });

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
      <Link to="/organizer/events" className="font-medium text-primary underline underline-offset-4">
        All your events
      </Link>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="min-w-0 font-display text-3xl break-words sm:text-4xl">{event ? event.title : 'New event'}</h1>
          {event && <EventStatus status={status} />}
        </div>
        {event && (
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="ghost">
              <Link to={`/events/${event.id}`}>View event page</Link>
            </Button>
            {status !== 'DRAFT' && (
              <Button asChild variant="outline">
                <Link to={`/organizer/events/${event.id}/sales`}>Sales and reservations</Link>
              </Button>
            )}
            {status === 'DRAFT' && (
              <>
                <ConfirmAction
                  trigger="Delete draft"
                  title="Delete this draft?"
                  description="The draft and its layout will be gone. This cannot be undone."
                  confirm="Delete draft"
                  destructive
                  onConfirm={async () => {
                    await apiFetch(`/events/${event.id}`, { method: 'DELETE' });
                    navigate('/organizer/events', { replace: true });
                  }}
                />
                <ConfirmAction
                  trigger="Publish"
                  title="Publish this event?"
                  description={`Everyone will see it, with ${count(countSeats(event.layout), 'place')}. After this you can add seats, but not remove them or change their prices.`}
                  confirm="Publish"
                  disabled={dirty}
                  onConfirm={act('publish')}
                />
              </>
            )}
            {status === 'PUBLISHED' && (
              <ConfirmAction
                trigger="Cancel event"
                title="Cancel this event?"
                description="Every checkout and ticket for it is cancelled too. This cannot be undone."
                confirm="Cancel event"
                destructive
                onConfirm={act('cancel')}
              />
            )}
          </div>
        )}
      </div>
      {status === 'DRAFT' && event && dirty && (
        <p className="mt-2 text-sm text-muted-foreground sm:text-right">Save your changes before publishing.</p>
      )}

      <form
        ref={form}
        onSubmit={save}
        onKeyDown={submitOnEnter}
        noValidate
        className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
      >
        <div>
          <div className="grid gap-5 sm:grid-cols-2">
            <FormField label="Title" maxLength={200} autoFocus={!event} className="sm:col-span-2" {...field('title')} />
            <FormField label="Venue" maxLength={200} hint="Include the city" {...field('venue')} />
            <FormField label="Starts" type="datetime-local" {...field('startsAt')} />
            <FormField
              as={Textarea}
              label="Description"
              maxLength={5000}
              className="sm:col-span-2"
              {...field('description')}
            />
          </div>

          {editable && (
            <section className="mt-10">
              <h2 className="font-display text-2xl">Seats</h2>
              {!event && (
                <FormField
                  as={NativeSelect}
                  label="Start from"
                  className="mt-4"
                  onChange={(changed) => setLayout(templates.find(({ id }) => id === changed.target.value).layout)}
                >
                  {templates.map(({ id, name, layout }) => (
                    <NativeSelectOption key={id} value={id}>
                      {name} ({count(countSeats(layout), 'place')})
                    </NativeSelectOption>
                  ))}
                </FormField>
              )}
              <p className="mt-4 text-sm text-muted-foreground">
                Shift moves a row to the right, counted in seats. Half a seat is allowed.
              </p>
              <div className="mt-6">
                <LayoutEditor
                  layout={values.layout}
                  fixed={status === 'PUBLISHED' ? event.layout : undefined}
                  maxCapacity={maxCapacity}
                  seats={countSeats(values.layout)}
                  errors={errors}
                  onChange={setLayout}
                />
              </div>
            </section>
          )}

          {message && (
            <Alert variant="destructive" className="mt-6">
              <CircleAlert />
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          )}
          {editable && (
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Button type="submit" size="lg" aria-disabled={busy}>
                {busy && <LoaderCircle className="animate-spin" />}
                {event ? 'Save changes' : 'Create draft'}
              </Button>
              <p role="status" className="text-muted-foreground">
                {saved && !dirty && 'Saved'}
              </p>
            </div>
          )}
        </div>
        <section aria-label="Preview" className="min-w-0 self-start lg:sticky lg:top-6">
          <SeatMap layout={preview} />
          <p className="mt-3 text-center text-sm text-muted-foreground">This is how visitors will see the seats.</p>
        </section>
      </form>
    </div>
  );
}

/** Creates an event, or edits, publishes, cancels and deletes one (FR-E1 to FR-E4). */
export default function EditEventPage() {
  const { id } = useParams();
  const templates = useApi('/layout-templates');
  if (templates.error) {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <LoadError title="Could not open the editor" onRetry={templates.refetch} />
      </div>
    );
  }
  if (!templates.data) return <Loading />;
  return id ? <ExistingEvent key={id} id={id} {...templates.data} /> : <EventForm {...templates.data} />;
}

function ExistingEvent({ id, ...rest }) {
  const { data, error, refetch } = useApi(`/events/${id}`);
  const [changed, setChanged] = useState(null);
  const event = changed ?? data?.event;

  if (error?.status === 404 || error?.status === 400) return <NotFoundPage />;
  if (error) {
    return (
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <LoadError title="Could not load this event" onRetry={refetch} />
      </div>
    );
  }
  if (!event) return <Loading />;
  if (!event.canManage) return <NotFoundPage />;
  return <EventForm event={event} onSaved={setChanged} {...rest} />;
}

function Loading() {
  return (
    <p role="status" className="mx-auto w-full max-w-6xl px-5 py-10 text-muted-foreground sm:px-8">
      Loading…
    </p>
  );
}
