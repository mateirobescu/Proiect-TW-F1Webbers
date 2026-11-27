import { CircleAlert, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, messageOf } from '@/api/client.js';
import FormField from '@/components/FormField.jsx';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { fieldErrors, zodErrors } from '@/lib/fieldErrors.js';
import { submitOnEnter } from '@/lib/submitOnEnter.js';

/**
 * Form shared by the login and sign-up pages. It checks the input with the
 * shared schema first, then shows whatever the API says.
 *
 * @param {object} props
 * @param {import('zod').ZodType} props.schema
 * @param {Array<{ name: string, label: string, hint?: string, type?: string, half?: boolean, autoComplete: string }>} props.fields
 *   `half` puts two fields side by side when there is room.
 * @param {(values: object) => Promise<void>} props.onSubmit Receives the validated values.
 * @param {string} props.submitLabel
 */
export default function AccountForm({ schema, fields, onSubmit, submitLabel }) {
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(0);
  const form = useRef(null);
  const submitButton = useRef(null);

  // After a failed attempt, go to the first field that needs attention.
  useEffect(() => {
    form.current?.querySelector('[aria-invalid="true"]')?.focus();
  }, [errors]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;
    const parsed = schema.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
    if (!parsed.success) {
      setMessage('');
      setErrors(zodErrors(parsed.error));
      return;
    }

    setErrors({});
    setBusy(true);
    try {
      await onSubmit(parsed.data);
    } catch (error) {
      const byField = error instanceof ApiError ? fieldErrors(error.details) : {};
      setErrors(byField);
      setMessage('');
      if (!fields.some(({ name }) => byField[name])) {
        setMessage(messageOf(error));
        setFailures((count) => count + 1);
        // Safari does not focus a clicked button. Keep focus in the form, so Enter tries again.
        if (!form.current?.contains(document.activeElement)) submitButton.current?.focus();
      }
      setBusy(false);
    }
  }

  return (
    <form
      ref={form}
      onSubmit={handleSubmit}
      onKeyDown={submitOnEnter}
      noValidate
      className="grid gap-x-4 gap-y-5 sm:grid-cols-2"
    >
      {fields.map(({ half, ...field }, i) => (
        <FormField
          key={field.name}
          {...field}
          autoFocus={i === 0}
          error={errors[field.name]}
          className={half ? 'sm:col-span-1' : 'sm:col-span-2'}
        />
      ))}
      {message && (
        // The key replays the entrance, so the same error twice in a row is noticed.
        <Alert
          key={failures}
          variant="destructive"
          className="animate-in fade-in-0 slide-in-from-top-2 duration-300 sm:col-span-2"
        >
          <CircleAlert />
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
      {/* Not `disabled` while busy: that would drop the focus, and Enter with it. */}
      <Button ref={submitButton} type="submit" size="lg" aria-disabled={busy} className="mt-1 sm:col-span-2">
        {busy && <LoaderCircle className="animate-spin" />}
        {submitLabel}
      </Button>
    </form>
  );
}
