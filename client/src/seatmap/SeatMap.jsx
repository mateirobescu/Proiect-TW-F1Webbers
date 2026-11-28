import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Seat from '@/components/Seat.jsx';
import { count, formatPrice } from '@/lib/format.js';
import { layoutGeometry, neighbour } from './geometry.js';

const UNIT = 20; // Seat.jsx draws one seat in a 20-unit cell
const STATE_NAMES = { free: 'free', held: 'in checkout', taken: 'taken', selected: 'your pick' };

/** One clickable seat. Memoized, so picking one seat does not redraw thousands. */
const SeatButton = memo(function SeatButton({ seat, state, tabbable }) {
  const label = `${seat.section.name}, row ${seat.rowLabel}, seat ${seat.seatNumber}, ${formatPrice(seat.section.price)}, ${STATE_NAMES[state]}`;
  return (
    <g
      role="checkbox"
      aria-checked={state === 'selected'}
      aria-disabled={state === 'held' || state === 'taken'}
      aria-label={label}
      tabIndex={tabbable ? 0 : -1}
      data-seat={seat.key}
      transform={`translate(${seat.x * UNIT} ${seat.y * UNIT}) rotate(${seat.angle})`}
      className="group/seat outline-none"
    >
      <title>{label}</title>
      <rect x="-10" y="-10" width="20" height="20" className="fill-transparent" />
      <Seat state={state} />
      <rect
        x="-10"
        y="-10"
        width="20"
        height="20"
        rx="6"
        className="fill-none stroke-ring opacity-0 group-focus-visible/seat:opacity-100"
        strokeWidth="2"
      />
    </g>
  );
});

/**
 * The seat map, drawn from the stored layout (FR-B2, FR-L4). Without `onToggle`
 * it is a picture; with it, seats can be picked by mouse, touch or keyboard.
 *
 * @param {object} props
 * @param {object} props.layout A valid layout.
 * @param {Map<string, string>} [props.states] Seat key → `FREE`, `HELD` or `TAKEN`; missing means free.
 * @param {Set<string>} [props.selected] Keys of the picked seats.
 * @param {(key: string) => void} [props.onToggle] Called for free and picked seats only. Must be stable.
 * @param {Array<{ id: string, total: number, available: number }>} [props.sections] For the standing zones.
 */
export default function SeatMap({ layout, states, selected, onToggle, sections }) {
  const map = useMemo(() => layoutGeometry(layout), [layout]);
  const svg = useRef(null);
  const box = useRef(null);
  const [focusKey, setFocusKey] = useState(null);

  // On a small screen the map is wider than its box: open it on the middle, not on the left edge.
  useLayoutEffect(() => {
    box.current.scrollLeft = (box.current.scrollWidth - box.current.clientWidth) / 2;
  }, [map.width]);

  const stateOf = (key) => (selected?.has(key) ? 'selected' : (states?.get(key) ?? 'FREE').toLowerCase());
  const seats = map.rows.flatMap((row) => row.seats);
  // The map is one tab stop; the arrow keys move inside it.
  const tabStop = seats.some((seat) => seat.key === focusKey)
    ? focusKey
    : (seats.find((seat) => stateOf(seat.key) === 'free') ?? seats[0])?.key;

  function toggle(target) {
    const key = target.closest('[data-seat]')?.dataset.seat;
    if (key && ['free', 'selected'].includes(stateOf(key))) onToggle(key);
  }

  function handleKeyDown(event) {
    const key = event.target.dataset?.seat;
    if (!key) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) toggle(event.target);
    } else if (event.key.startsWith('Arrow')) {
      event.preventDefault();
      const next = neighbour(map.rows, key, event.key);
      setFocusKey(next);
      svg.current.querySelector(`[data-seat="${next}"]`).focus();
    }
  }

  const interactive = onToggle && {
    onClick: (event) => toggle(event.target),
    onKeyDown: handleKeyDown,
    onFocus: (event) => event.target.dataset?.seat && setFocusKey(event.target.dataset.seat),
  };
  const available = new Map(sections?.map((section) => [section.id, section.available]));

  return (
    // Seats never shrink below a comfortable size; a wide map scrolls inside its box.
    <div ref={box} className="overflow-x-auto [--seat:17px] pointer-coarse:[--seat:26px]">
      <svg
        ref={svg}
        viewBox={`0 0 ${map.width * UNIT} ${map.height * UNIT}`}
        className="mx-auto block"
        style={{ width: '100%', minWidth: `calc(var(--seat) * ${map.width})`, maxWidth: map.width * 34 }}
        role={onToggle ? 'group' : 'img'}
        aria-label={onToggle ? 'Seat map. Move with the arrow keys, pick a seat with Space.' : 'Seat map'}
        {...interactive}
      >
        <g transform={`scale(${UNIT})`}>
          <path d={map.stage.path} className="fill-foreground" />
          {map.sections.map(
            ({ section, pit }) =>
              pit && (
                <path
                  key={section.id}
                  d={pit.path}
                  className="fill-card stroke-seat-free"
                  strokeWidth="0.09"
                  strokeDasharray="0.3 0.2"
                />
              ),
          )}
        </g>
        <g aria-hidden={onToggle ? undefined : true} className="text-[12px] select-none" textAnchor="middle" dominantBaseline="central">
          <text x={map.stage.x * UNIT} y={(map.stage.y + 0.05) * UNIT} className="fill-background font-semibold">
            Stage
          </text>
          {map.sections.map(({ section, title, pit }) => (
            <g key={section.id}>
              <text x={title.x * UNIT} y={title.y * UNIT} className="fill-foreground font-semibold">
                {section.name}
              </text>
              {pit && (
                <text x={pit.x * UNIT} y={(pit.y + 0.05) * UNIT} className="fill-muted-foreground">
                  {available.has(section.id)
                    ? `${count(available.get(section.id), 'place')} free`
                    : count(section.capacity, 'standing place')}
                </text>
              )}
            </g>
          ))}
        </g>
        <g aria-hidden="true" className="fill-muted-foreground text-[10px] select-none" textAnchor="middle" dominantBaseline="central">
          {map.rows.flatMap((row) =>
            row.ends.map((end, i) => (
              <text key={`${row.id}-${i}`} x={end.x * UNIT} y={end.y * UNIT}>
                {row.label}
              </text>
            )),
          )}
        </g>
        {seats.map((seat) =>
          onToggle ? (
            <SeatButton key={seat.key} seat={seat} state={stateOf(seat.key)} tabbable={seat.key === tabStop} />
          ) : (
            <g key={seat.key} transform={`translate(${seat.x * UNIT} ${seat.y * UNIT}) rotate(${seat.angle})`}>
              <Seat state={stateOf(seat.key)} />
            </g>
          ),
        )}
      </svg>
    </div>
  );
}
