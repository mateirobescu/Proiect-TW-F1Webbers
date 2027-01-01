import { Link } from 'react-router';
import { useAuth } from '@/auth/AuthProvider.jsx';
import SeatMapExample from '@/components/SeatMapExample.jsx';
import { Button } from '@/components/ui/button';
import EventList from '@/events/EventList.jsx';

const STEPS = [
  ['Pick your seats', 'See the whole room and choose exactly where you want to sit.'],
  ['Start checkout', 'From here a timer runs, and nobody else can take your seats.'],
  ['Pay', 'Pay in time and your tickets are ready. Change your mind and the seats go back.'],
];

export default function HomePage() {
  const { user, registrationOpen, loading } = useAuth();
  // Guests get the introduction, others go straight to the list. Wait, so it does not jump.
  if (loading) return null;
  const ListTitle = user ? 'h1' : 'h2';

  return (
    <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
      {!user && (
        <section className="grid items-center gap-10 border-b py-12 lg:grid-cols-2 lg:gap-14 lg:py-20">
          <div>
            <h1 className="font-display text-4xl sm:text-5xl xl:text-6xl">Pick your seats. Make them yours.</h1>
            <p className="mt-5 max-w-[46ch] text-lg text-muted-foreground">
              Choose on the map and check out. While you pay, nobody else can take your seats.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              {registrationOpen && (
                <Button asChild size="lg">
                  <Link to="/register">Create an account</Link>
                </Button>
              )}
              <Button asChild size="lg" variant={registrationOpen ? 'outline' : 'default'}>
                <Link to="/login">Log in</Link>
              </Button>
            </div>
          </div>
          <SeatMapExample />
        </section>
      )}

      <section aria-labelledby="events" className="py-12">
        <ListTitle id="events" className="mb-6 font-display text-2xl sm:text-3xl">
          Upcoming events
        </ListTitle>
        <EventList />
      </section>

      <section aria-labelledby="how" className="border-t py-12 pb-16">
        <h2 id="how" className="font-display text-2xl sm:text-3xl">
          How booking works
        </h2>
        <ol className="mt-8 grid gap-8 md:grid-cols-3">
          {STEPS.map(([title, text], i) => (
            <li key={title} className="flex gap-4">
              <span
                aria-hidden="true"
                className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary font-bold text-primary-foreground tabular-nums"
              >
                {i + 1}
              </span>
              <div>
                <h3 className="pt-1 text-lg font-semibold">{title}</h3>
                <p className="mt-1 text-muted-foreground">{text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
