import Seat, { SeatLegend } from './Seat.jsx';

// Curved rows, front to back. S = your pick, h = in checkout, x = taken, . = free.
const ROWS = [
  'xxxx.xxhhx',
  'xx..xxx.xxxx',
  '.xx.hhSS.xx..x',
  'x...xx....x.xx..',
  '..x....hh....x..',
];
const STATE = { S: 'selected', h: 'held', x: 'taken', '.': 'free' };

/** Decorative picture for the home page. The real map is `seatmap/SeatMap.jsx`. */
export default function SeatMapExample() {
  return (
    <figure>
      <svg viewBox="0 0 440 290" className="w-full" role="img" aria-label="Example of a seat map with free seats, seats in checkout and taken seats">
        <path d="M130 24Q220 48 310 24L300 8H140Z" className="fill-foreground" />
        <text x="220" y="26" textAnchor="middle" className="fill-background text-[11px] font-semibold">
          Stage
        </text>
        {ROWS.map((row, r) => {
          const radius = 190 + r * 40;
          const step = 25 / radius;
          return [...row].map((mark, s) => {
            const angle = (s - (row.length - 1) / 2) * step;
            const x = 220 + radius * Math.sin(angle);
            const y = -100 + radius * Math.cos(angle);
            return (
              <g key={`${r}-${s}`} transform={`translate(${x} ${y}) rotate(${(-angle * 180) / Math.PI})`}>
                <Seat state={STATE[mark]} />
              </g>
            );
          });
        })}
      </svg>
      <figcaption className="mt-4 flex justify-center">
        <SeatLegend />
      </figcaption>
    </figure>
  );
}
