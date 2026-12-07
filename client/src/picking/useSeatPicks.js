import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { count } from '@/lib/format.js';
import { seatKey } from '@/seatmap/geometry.js';
import { NO_PICKS, placesIn, stillFree } from './picks.js';

/**
 * The seats picked at one event, together with what is still free there.
 * Leaving the page forgets them, except for logging in on the way to checkout.
 *
 * @param {object} event From `GET /events/:id`.
 * @param {{ seats: object[], sections: object[] }} seats From `GET /events/:id/seats`.
 */
export function useSeatPicks(event, seats) {
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const [stored, setStored] = useState(state?.picks ?? NO_PICKS);
  // Brought back from the login once. Going back or reloading must not bring them again.
  const returned = Boolean(state?.picks);
  useEffect(() => {
    if (returned) navigate(pathname, { replace: true });
  }, [returned, navigate, pathname]);

  const limit = event.maxSeatsPerReservation;
  const open = event.status === 'PUBLISHED';
  const [limitReached, setLimitReached] = useState(false);
  const [lost, setLost] = useState(0);

  const states = useMemo(() => new Map(seats.seats.map((seat) => [seatKey(seat), seat.state])), [seats]);
  const picks = useMemo(
    () => (open ? stillFree(stored, states, seats.sections) : stored),
    [open, stored, states, seats],
  );
  const size = placesIn(picks);

  // What somebody else took is no longer picked, and the user is told.
  const gone = placesIn(stored) - size;
  useEffect(() => {
    if (gone === 0) return;
    setLost(gone);
    setStored(picks);
  }, [gone, picks]);

  const change = useCallback(
    (next) => {
      const tooMany = placesIn(next) > limit;
      setLost(0);
      setLimitReached(tooMany);
      if (!tooMany) setStored(next);
    },
    [limit],
  );
  const toggleSeat = useCallback(
    (key) => {
      const others = picks.seats.filter((other) => other !== key);
      change({ ...picks, seats: others.length < picks.seats.length ? others : [...picks.seats, key] });
    },
    [picks, change],
  );
  const setPlaces = (id, n) => {
    const { [id]: _old, ...others } = picks.places;
    change({ ...picks, places: n > 0 ? { ...picks.places, [id]: n } : others });
  };

  const sections = new Map(event.layout.sections.map((section) => [section.id, section]));
  const items = [
    ...picks.seats.map((key) => {
      const [sectionId, row, number] = key.split('-');
      const { name, price } = sections.get(sectionId);
      return { key, name: `${name}, row ${row}, seat ${number}`, price, onRemove: () => toggleSeat(key) };
    }),
    ...Object.entries(picks.places).map(([id, n]) => {
      const { name, price } = sections.get(id);
      return { key: id, name: `${name}, ${count(n, 'place')}`, price: price * n, onRemove: () => setPlaces(id, 0) };
    }),
  ];

  return {
    eventId: event.id,
    items,
    limit,
    limitReached,
    lost,
    forgetLost: () => setLost(0),
    states,
    selected: useMemo(() => new Set(picks.seats), [picks]),
    places: picks.places,
    picks,
    toggleSeat,
    setPlaces,
    /** Body for `POST /events/:id/reservations`. Built when needed: a big hall has thousands of seats. */
    toRequest() {
      const ids = new Map(seats.seats.map((seat) => [seatKey(seat), seat.id]));
      return {
        seatIds: picks.seats.map((key) => ids.get(key)),
        places: Object.entries(picks.places).map(([sectionId, quantity]) => ({ sectionId, quantity })),
      };
    },
  };
}
