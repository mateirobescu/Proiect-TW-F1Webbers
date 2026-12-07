import { CircleAlert, LoaderCircle, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ApiError, apiFetch, messageOf } from '@/api/client.js';
import { useAuth } from '@/auth/AuthProvider.jsx';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { count, formatPrice } from '@/lib/format.js';

/**
 * What is picked at an event, and the button that starts checkout. Only
 * then does the server keep the seats and the clock start.
 *
 * @param {{ picked: ReturnType<typeof import('./useSeatPicks.js').useSeatPicks>, onRefused: () => void }} props
 *   `onRefused` loads the seats again, because somebody else got there first.
 */
export default function PicksPanel({ picked, onRefused }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const attempt = useRef(null);
  const total = picked.items.reduce((sum, item) => sum + item.price, 0);

  async function checkOut() {
    if (busy) return;
    if (!user) {
      navigate('/login', { state: { from: pathname, picks: picked.picks } });
      return;
    }
    const request = picked.toRequest();
    const body = JSON.stringify(request);
    // The same key again if the last answer got lost, so checkout does not start twice.
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    setProblem(null);
    picked.forgetLost();
    try {
      const { reservation } = await apiFetch(`/events/${picked.eventId}/reservations`, {
        method: 'POST',
        body: request,
        headers: { 'Idempotency-Key': attempt.current.key },
      });
      navigate(`/reservations/${reservation.id}`);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) attempt.current = null;
      if (error.status === 409) onRefused();
      setProblem(error);
      setBusy(false);
    }
  }

  // Naming what is gone says more than the refusal: the other seats are still good.
  const message =
    picked.lost > 0
      ? `Somebody else was faster. No longer free: ${count(picked.lost, 'place')}.`
      : problem && messageOf(problem);

  return (
    <>
      {picked.items.length === 0 ? (
        <p className="mt-2 text-muted-foreground">Pick up to {picked.limit} seats on the map.</p>
      ) : (
        <>
          <ul className="mt-2 divide-y">
            {picked.items.map((item) => (
              <li key={item.key} className="flex items-center gap-3 py-1.5">
                <span className="min-w-0 flex-1 break-words">{item.name}</span>
                <span className="shrink-0 tabular-nums">{formatPrice(item.price)}</span>
                <Button variant="ghost" size="icon" aria-label={`Remove ${item.name}`} onClick={item.onRemove}>
                  <X />
                </Button>
              </li>
            ))}
          </ul>
          <p className="mt-2 flex justify-between border-t pt-3 text-lg font-semibold tabular-nums">
            <span>Total</span> <span>{formatPrice(total)}</span>
          </p>
        </>
      )}
      <p role="status" className="mt-3 text-sm text-muted-foreground empty:hidden">
        {picked.limitReached ? `${picked.limit} is the limit. Remove one to pick another.` : ''}
      </p>
      {message && (
        <Alert variant="destructive" className="mt-4">
          <CircleAlert />
          <AlertDescription>
            <p>{message}</p>
            {problem?.code === 'HOLD_LIMIT_REACHED' && (
              <Link to="/reservations?status=HELD" className="font-medium underline underline-offset-4">
                See your checkouts
              </Link>
            )}
          </AlertDescription>
        </Alert>
      )}
      {picked.items.length > 0 && (
        <>
          <Button size="lg" className="mt-4 w-full" aria-disabled={busy} onClick={checkOut}>
            {busy && <LoaderCircle className="animate-spin" />}
            {user ? 'Checkout' : 'Log in to check out'}
          </Button>
          <p className="mt-3 text-sm text-muted-foreground">
            Seats you picked can still be bought by others. Once you start checkout, they are yours while you pay.
          </p>
        </>
      )}
    </>
  );
}
