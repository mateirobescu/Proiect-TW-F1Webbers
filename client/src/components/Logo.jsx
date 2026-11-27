import { Link } from 'react-router';

export default function Logo() {
  return (
    <Link to="/" className="flex shrink-0 items-center gap-2.5 rounded-sm">
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden="true">
        <path
          className="fill-primary"
          d="M3 8a2 2 0 0 1 2-2h22a2 2 0 0 1 2 2v4.5a3.5 3.5 0 0 0 0 7V24a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4.500a3.500 3.500 0 0 0 0-7z"
        />
        <path className="stroke-primary-foreground" strokeWidth="2" strokeDasharray="2.5 2.5" d="M20 8v17" />
      </svg>
      <span className="font-bold tracking-tight font-stretch-expanded max-[22rem]:sr-only">
        F1Webbers<span className="hidden font-medium text-muted-foreground sm:inline"> Tickets</span>
      </span>
    </Link>
  );
}
