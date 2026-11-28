import { createLayoutSchema } from '@f1/shared';
import { AlignCenterHorizontal, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import FormField from '@/components/FormField.jsx';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { zodErrors } from '@/lib/fieldErrors.js';
import { count, currencyCode } from '@/lib/format.js';
import { centreRows, newRow, newSection } from './layoutEdits.js';

/** An empty number field is `null`, which the schema reports as "Enter a number". */
const readNumber = (event) => (event.target.value === '' ? null : event.target.valueAsNumber);
const readPrice = (event) => (event.target.value === '' ? null : Math.round(event.target.valueAsNumber * 100));

function RowsEditor({ rows, fixedRows, path, errors, onChange }) {
  const update = (i, changes) => onChange(rows.map((row, j) => (j === i ? { ...row, ...changes } : row)));
  const fixed = new Map(fixedRows?.map((row) => [row.label, row]));

  return (
    <div className="mt-4">
      <table className="w-full max-w-md">
        <thead className="text-left text-sm">
          <tr>
            {['Row', 'Seats', 'Shift'].map((name) => (
              <th key={name} scope="col" className="pr-2 pb-1 font-medium">
                {name}
              </th>
            ))}
            <th className="w-10">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const error = (name) => errors[`${path}.rows.${i}.${name}`];
            const problem = ['label', 'seats', 'offset'].map(error).find(Boolean);
            const old = i < (fixedRows?.length ?? 0) ? fixed.get(row.label) : undefined;
            const noteId = `${path}-${i}-problem`;
            const cell = (name, title, props) => (
              <td className="pr-2 pb-2 align-top">
                <Input
                  aria-label={`${title}, row ${i + 1}`}
                  aria-invalid={error(name) ? true : undefined}
                  aria-describedby={error(name) ? noteId : undefined}
                  {...props}
                />
                {name === 'label' && problem && (
                  <p id={noteId} className="mt-1 text-sm whitespace-nowrap text-destructive">
                    {problem}
                  </p>
                )}
              </td>
            );
            return (
              // Rows are only added at the end, so the position identifies them well enough.
              <tr key={i}>
                {cell('label', 'Label', {
                  value: row.label,
                  maxLength: 8,
                  readOnly: Boolean(old),
                  onChange: (event) => update(i, { label: event.target.value }),
                })}
                {cell('seats', 'Seats', {
                  type: 'number',
                  min: old?.seats ?? 1,
                  value: row.seats ?? '',
                  onChange: (event) => update(i, { seats: readNumber(event) }),
                })}
                {cell('offset', 'Shift', {
                  type: 'number',
                  step: 0.5,
                  value: row.offset ?? '',
                  onChange: (event) => update(i, { offset: readNumber(event) }),
                })}
                <td className="pb-2 align-top">
                  {!old && rows.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove row ${row.label}`}
                      onClick={() => onChange(rows.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="mt-1 flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => onChange([...rows, newRow(rows)])}>
          <Plus /> Add row
        </Button>
        <Button type="button" variant="ghost" onClick={() => onChange(centreRows(rows))}>
          <AlignCenterHorizontal /> Centre rows
        </Button>
      </div>
    </div>
  );
}

function SectionEditor({ section, fixed, path, errors, removable, onChange, onRemove }) {
  const update = (changes) => onChange({ ...section, ...changes });
  return (
    <fieldset className="border-t pt-5">
      <legend className="sr-only">Section {section.name || section.id}</legend>
      <div className="grid gap-4 sm:grid-cols-[1fr_9rem_auto]">
        <FormField
          label="Section name"
          value={section.name}
          maxLength={60}
          error={errors[`${path}.name`]}
          onChange={(event) => update({ name: event.target.value })}
        />
        <FormField
          label={`Price (${currencyCode})`}
          type="number"
          min={0}
          step={0.01}
          value={section.price === null ? '' : section.price / 100}
          readOnly={Boolean(fixed)}
          hint={fixed && 'Fixed since publishing'}
          error={errors[`${path}.price`]}
          onChange={(event) => update({ price: readPrice(event) })}
        />
        {removable && !fixed && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="self-start sm:mt-7"
            aria-label={`Remove section ${section.name || section.id}`}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        )}
      </div>
      {section.type === 'STANDING' ? (
        <FormField
          label="Standing places"
          type="number"
          min={fixed?.capacity ?? 1}
          className="mt-4 max-w-40"
          value={section.capacity ?? ''}
          error={errors[`${path}.capacity`]}
          onChange={(event) => update({ capacity: readNumber(event) })}
        />
      ) : (
        <RowsEditor
          rows={section.rows}
          fixedRows={fixed?.rows}
          path={path}
          errors={errors}
          onChange={(rows) => update({ rows })}
        />
      )}
    </fieldset>
  );
}

function JsonEditor({ layout, maxCapacity, onApply }) {
  const [text, setText] = useState(null);
  const [problem, setProblem] = useState('');

  function apply() {
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      setProblem('This is not valid JSON.');
      return;
    }
    const parsed = createLayoutSchema({ maxCapacity }).safeParse(value);
    if (!parsed.success) {
      const [[field, issue]] = Object.entries(zodErrors(parsed.error));
      setProblem(field ? `${field}: ${issue}` : issue);
      return;
    }
    setProblem('');
    setText(null);
    onApply(parsed.data);
  }

  return (
    <details className="border-t pt-5" onToggle={() => setText(null)}>
      <summary className="font-medium">Edit as JSON</summary>
      <FormField
        as={Textarea}
        label="Layout"
        className="mt-3 [&_textarea]:max-h-96 [&_textarea]:font-mono [&_textarea]:text-sm"
        spellCheck={false}
        value={text ?? JSON.stringify(layout, null, 2)}
        error={problem}
        onChange={(event) => setText(event.target.value)}
      />
      <Button type="button" variant="outline" className="mt-3" onClick={apply} disabled={text === null}>
        Use this layout
      </Button>
    </details>
  );
}

/**
 * Edits a seat layout (FR-L1): sections, rows, prices, or the JSON itself.
 *
 * @param {object} props
 * @param {object} props.layout May be invalid while typing.
 * @param {object} [props.fixed] The published layout: its seats and prices cannot go away any more (FR-E2).
 * @param {number} props.maxCapacity
 * @param {number} props.seats Current number of places.
 * @param {Record<string, string>} props.errors Keyed by path, e.g. `layout.sections.0.name`.
 * @param {(layout: object) => void} props.onChange
 */
export default function LayoutEditor({ layout, fixed, maxCapacity, seats, errors, onChange }) {
  const setSections = (sections) => onChange({ ...layout, sections });
  const fixedSections = new Map(fixed?.sections.map((section) => [section.id, section]));
  const general = errors.layout ?? errors['layout.sections'];

  return (
    <div className="grid gap-6">
      {layout.sections.map((section, i) => (
        <SectionEditor
          key={section.id}
          section={section}
          fixed={fixedSections.get(section.id)}
          path={`layout.sections.${i}`}
          errors={errors}
          removable={layout.sections.length > 1}
          onChange={(next) => setSections(layout.sections.map((old, j) => (j === i ? next : old)))}
          onRemove={() => setSections(layout.sections.filter((_, j) => j !== i))}
        />
      ))}
      <div className="flex flex-wrap items-center gap-2 border-t pt-5">
        <Button
          type="button"
          variant="outline"
          onClick={() => setSections([...layout.sections, newSection('SEATED', layout.sections)])}
        >
          <Plus /> Add seated section
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => setSections([...layout.sections, newSection('STANDING', layout.sections)])}
        >
          <Plus /> Add standing area
        </Button>
        <span className="text-sm text-muted-foreground tabular-nums">
          {count(seats, 'place')}, at most {maxCapacity.toLocaleString('en-GB')}
        </span>
      </div>
      {general && (
        <p role="alert" className="text-sm text-destructive">
          {general}
        </p>
      )}
      <JsonEditor layout={layout} maxCapacity={maxCapacity} onApply={onChange} />
    </div>
  );
}
