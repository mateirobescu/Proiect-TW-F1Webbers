/**
 * One seat of the seat map, drawn as SVG around (0, 0) in a 20-unit cell.
 * Each state differs in shape as well as colour, so it can be told apart
 * without seeing colour (DESIGN.md, "Seat states").
 *
 * @param {{ state: 'free' | 'held' | 'selected' | 'taken' }} props
 */
export default function Seat({ state }) {
  const box = { x: -7, y: -7, width: 14, height: 14, rx: 4 };
  switch (state) {
    case 'selected':
      return (
        <g>
          <rect {...box} x={-8.5} y={-8.5} width={17} height={17} rx={5} className="fill-seat-selected" />
          <path d="M-4 0.5 -1.2 3.3 4.2 -2.8" className="fill-none stroke-card" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case 'held':
      return (
        <g>
          <rect {...box} className="fill-seat-held/25 stroke-seat-held" strokeWidth="1.8" />
          <path d="M-7 3a4 4 0 0 0 4 4h6a4 4 0 0 0 4-4v-3h-14z" className="fill-seat-held" />
        </g>
      );
    case 'taken':
      return <rect {...box} className="fill-seat-taken" />;
    default:
      return <rect {...box} className="fill-card stroke-seat-free" strokeWidth="1.8" />;
  }
}

/** Explains the seat states next to a map. */
export function SeatLegend() {
  const states = [
    ['free', 'Free'],
    ['selected', 'Your pick'],
    ['held', 'In checkout'],
    ['taken', 'Taken'],
  ];
  return (
    <ul className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
      {states.map(([state, label]) => (
        <li key={state} className="flex items-center gap-1.5">
          <svg viewBox="-10 -10 20 20" className="size-5" aria-hidden="true">
            <Seat state={state} />
          </svg>
          {label}
        </li>
      ))}
    </ul>
  );
}
