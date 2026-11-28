import { useId, useState } from 'react';
import FormField from '@/components/FormField.jsx';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { submitOnEnter } from '@/lib/submitOnEnter.js';

/** Left out of the address, which stays short that way. */
const DEFAULTS = { sort: 'startsAt-asc' };

const SORTS = [
  ['startsAt-asc', 'Soonest first'],
  ['startsAt-desc', 'Latest first'],
  ['price-asc', 'Cheapest first'],
  ['price-desc', 'Most expensive first'],
  ['availability-desc', 'Most free seats'],
];

/**
 * The filters live in the address, so a filtered list can be shared and the
 * back button works.
 *
 * @param {{ params: URLSearchParams, onApply: (filters: Record<string, string>) => void }} props
 */
export default function EventFilters({ params, onApply }) {
  return (
    // Starts over when the address changes, so the fields always show what is applied.
    <FilterForm key={params.toString()} params={params} onApply={onApply} />
  );
}

function FilterForm({ params, onApply }) {
  const checkboxId = useId();
  const moreId = useId();
  // On a phone only the name is visible at first, so the events stay in view.
  const [more, setMore] = useState(['venue', 'from', 'to', 'sort', 'available'].some((name) => params.has(name)));

  function apply(event) {
    event.preventDefault();
    const entries = [...new FormData(event.currentTarget)].map(([name, value]) => [name, value.trim()]);
    onApply(Object.fromEntries(entries.filter(([name, value]) => value && value !== DEFAULTS[name])));
  }

  return (
    <form onSubmit={apply} onKeyDown={submitOnEnter} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <FormField label="Event name" name="q" type="search" maxLength={100} defaultValue={params.get('q') ?? ''} />
      <div id={moreId} className={more ? 'contents' : 'hidden sm:contents'}>
        <FormField
          label="Venue or city"
          name="venue"
          type="search"
          maxLength={100}
          defaultValue={params.get('venue') ?? ''}
        />
        <FormField label="From" name="from" type="date" defaultValue={params.get('from') ?? ''} />
        <FormField label="Until" name="to" type="date" defaultValue={params.get('to') ?? ''} />
        <FormField
          as={NativeSelect}
          label="Sort by"
          name="sort"
          defaultValue={params.get('sort') ?? DEFAULTS.sort}
          className="lg:col-span-2"
        >
          {SORTS.map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </FormField>
        <div className="flex items-end">
          <label htmlFor={checkboxId} className="flex h-11 items-center gap-2.5 text-sm font-medium">
            <Checkbox id={checkboxId} name="available" value="1" defaultChecked={params.get('available') === '1'} />
            Only with free seats
          </label>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Button type="submit" className="h-11 flex-1">
          Show events
        </Button>
        {!more && (
          <Button
            type="button"
            variant="outline"
            className="h-11 sm:hidden"
            aria-expanded={false}
            aria-controls={moreId}
            onClick={() => setMore(true)}
          >
            More filters
          </Button>
        )}
        {params.size > 0 && (
          <Button type="button" variant="ghost" className="h-11" onClick={() => onApply({})}>
            Clear
          </Button>
        )}
      </div>
    </form>
  );
}
