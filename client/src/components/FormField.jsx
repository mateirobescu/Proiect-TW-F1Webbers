import { useId } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

/**
 * A labelled control with its hint or error (DESIGN.md, "Forms").
 *
 * @param {object} props Other props go to the control.
 * @param {string} props.label
 * @param {string} [props.hint]
 * @param {string} [props.error]
 * @param {string} [props.className] For the whole field.
 * @param {React.ElementType} [props.as] The control; `Input` by default.
 */
export default function FormField({ label, hint, error, className = '', as: Control = Input, ...control }) {
  const id = useId();
  const noteId = `${id}-note`;
  return (
    <Field data-invalid={error ? true : undefined} className={`gap-2 ${className}`}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Control
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? noteId : undefined}
        {...control}
      />
      {error ? (
        // Focus moves to the field, which reads this out; no extra announcement.
        <FieldError id={noteId} role={undefined}>
          {error}
        </FieldError>
      ) : (
        hint && <FieldDescription id={noteId}>{hint}</FieldDescription>
      )}
    </Field>
  );
}
