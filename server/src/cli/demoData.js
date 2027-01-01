import { LAYOUT_TEMPLATES } from '../domain/layoutTemplates.js';
import { createMockProvider } from '../payments/mock.js';
import { createServices } from '../services/index.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The story starts this many days before today. */
const HISTORY_DAYS = 40;
/** The story was written for these rules, whatever the server uses now. */
const RULES = {
  holdTtlSeconds: 300,
  maxSeatsPerReservation: 20,
  maxActiveHolds: 2,
  cancelCutoffHours: 24,
  maxCapacity: 5000,
};
const RESERVATIONS = 200;
/** Checkouts that are still open when it ends. Nobody finishes them, so their seats come back. */
const OPEN_CHECKOUTS = 8;

const STAFF = [
  { firstName: 'Ana', lastName: 'Admin', email: 'admin@example.com', role: 'ADMIN' },
  { firstName: 'Oana', lastName: 'Organizer', email: 'organizer@example.com', role: 'ORGANIZER' },
  { firstName: 'Mircea', lastName: 'Manole', email: 'organizer2@example.com', role: 'ORGANIZER' },
  { firstName: 'Ioana', lastName: 'Iliescu', email: 'organizer3@example.com', role: 'ORGANIZER' },
];
const ATTENDEE = { firstName: 'Andrei', lastName: 'Attendee', email: 'attendee@example.com', role: 'ATTENDEE' };
const FIRST_NAMES = ['Maria', 'Ion', 'Elena', 'Vlad', 'Ruxandra', 'Tudor', 'Ilinca', 'Radu'];
const LAST_NAMES = ['Dobre', 'Enache', 'Grigore', 'Lungu', 'Neagu'];
const BUYERS = Array.from({ length: FIRST_NAMES.length * LAST_NAMES.length }, (_, i) => ({
  firstName: FIRST_NAMES[i % FIRST_NAMES.length],
  lastName: LAST_NAMES[Math.floor(i / FIRST_NAMES.length)],
  email: `buyer${String(i + 1).padStart(2, '0')}@example.com`,
  role: 'ATTENDEE',
}));

/** Events with a date of their own, `days` from today at `hour` o'clock. */
const FEATURED = [
  {
    title: 'Chamber orchestra: winter programme',
    venue: 'Sala Mică, București',
    days: 12,
    hour: 19,
    template: 'small-theatre',
    description: 'Works by Enescu and Lipatti.\n\nTwo parts of 45 minutes, with a break of 20 minutes.',
  },
  {
    title: 'Rock night',
    venue: 'Arena Nord, Cluj-Napoca',
    days: 26,
    hour: 20,
    template: 'arena-pit',
    description: 'Three local bands on one stage. Doors open an hour earlier.',
  },
  {
    title: 'How browsers draw a page',
    venue: 'Aula Magna, Iași',
    days: 33,
    hour: 18,
    template: 'lecture-hall',
    description: 'An open lecture about layout, painting and compositing.',
  },
  {
    title: 'A play in one act',
    venue: 'Teatrul de Cameră, București',
    days: 47,
    hour: 19,
    template: 'small-theatre',
    description: '',
  },
  {
    title: 'Student film evening',
    venue: 'Aula Magna, Iași',
    days: 60,
    hour: 18,
    template: 'lecture-hall',
    description: 'Short films by students, followed by a discussion.',
    kind: 'DRAFT',
  },
  {
    title: 'Open day for schools',
    venue: 'Aula Magna, Iași',
    days: 9,
    hour: 10,
    template: 'lecture-hall',
    description: 'Short experiments in physics and chemistry, for classes with their teacher.',
    kind: 'SOLD_OUT',
  },
];

/** The other events. Each list is a series in one place. */
const SERIES = [
  {
    venue: 'Teatrul de Cameră, București',
    template: 'small-theatre',
    hour: 19,
    description: 'Played in Romanian, without a break.',
    titles: [
      'The lost letter', 'Night train', 'The glass garden', 'Three sisters', 'The inspector', 'A winter tale',
      'The seagull', 'Letters never sent', 'The last tenant', 'Two chairs', 'The lighthouse', 'Silence, please',
      'The watchmaker', 'Carnival stories', 'The empty stage',
    ],
  },
  {
    venue: 'Arena Nord, Cluj-Napoca',
    template: 'arena-pit',
    hour: 20,
    description: 'Doors open an hour earlier. Bags are checked at the entrance.',
    titles: [
      'Jazz under the roof', 'Brass and drums', 'Folk meets electronic', 'Battle of the choirs', 'Blues weekend',
      'Songs of the nineties', 'Percussion night', 'Indie marathon', 'Synthesizers live', 'The big band returns',
      'Acoustic evening', 'Hip-hop session', 'Metal fest', 'Tango and friends', 'Balkan party',
    ],
  },
  {
    venue: 'Aula Magna, Iași',
    template: 'lecture-hall',
    hour: 18,
    description: 'An open lecture with time for questions.',
    titles: [
      'Databases under pressure', 'The history of the web', 'Maps and how they lie', 'Why bridges stand',
      'The sound of space', 'Reading old handwriting', 'Bees in the city', 'How vaccines work', 'Designing for everyone',
      'The mathematics of queues', 'Weather and chaos', 'Languages that vanished', 'Robots at home', 'The deep sea',
    ],
  },
];

/** What becomes of a reservation. Repeated in this order, so every kind appears early. */
const OUTCOMES = [
  'PAID', 'PAID', 'EXPIRED', 'PAID', 'PAID', 'LEFT_CHECKOUT', 'PAID', 'PAID', 'RETURNED', 'PAID',
  'DECLINED_FIRST', 'PAID', 'EXPIRED', 'PAID', 'PAID', 'CANCELLED_BY_ORGANIZER', 'PAID', 'EXPIRED', 'PAID', 'PAID',
];

/** The same numbers from 0 to 1 every time (mulberry32). */
function createRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** All 50 events with their dates: 8 are over, 2 get cancelled, 3 stay drafts, 1 sells out. */
function planEvents(now, random) {
  const others = SERIES.flatMap(({ titles, ...series }) => titles.map((title) => ({ ...series, title })))
    .map((event) => ({ event, order: random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ event }, i) => {
      if (i < 8) return { ...event, kind: 'OVER', days: -2 - 2 * i };
      const kind = i < 10 ? 'CANCELLED' : i < 12 ? 'DRAFT' : undefined;
      return { ...event, kind, days: 5 + 2 * i };
    });
  return [...FEATURED, ...others].map(({ days, hour, template, ...event }, i) => {
    const startsAt = new Date(now);
    startsAt.setDate(startsAt.getDate() + days);
    startsAt.setHours(hour, 0, 0, 0);
    // Put on sale one after another in the first ten days.
    const publishedAt = now - HISTORY_DAYS * DAY + DAY + i * 5 * HOUR;
    return {
      ...event,
      startsAt,
      publishedAt,
      layout: LAYOUT_TEMPLATES.find(({ id }) => id === template).layout,
      // All featured events belong to the first organizer.
      organizer: STAFF[i < FEATURED.length ? 1 : 1 + (i % 3)].email,
      featured: i < FEATURED.length,
    };
  });
}

/**
 * Fills a database with a demonstration: 45 accounts, 50 events and 200
 * reservations in every state, spread over the last 40 days.
 *
 * Everything goes through the services, with a clock that is moved through those
 * days. So the data obeys the same rules and leaves the same audit trail as real
 * use. The choices are the same every time; only ids, codes and dates differ.
 *
 * Events that exist already are left alone, with their reservations, so running
 * it twice adds nothing.
 *
 * @param {{
 *   sequelize: import('sequelize').Sequelize, config: object, password: string, now?: Date,
 * }} options `password` is for all accounts. `now` is where the story ends.
 * @returns {Promise<{ events: number, reservations: number }>} How many were added.
 */
export async function addDemoData({ sequelize, config: ownConfig, password, now = new Date() }) {
  const config = { ...ownConfig, ...RULES };
  const end = now.getTime();
  let time = end - HISTORY_DAYS * DAY;
  const payments = createMockProvider();
  const services = createServices({ sequelize, config, payments, clock: { now: () => new Date(time) } });
  const { auth, checkIns, events, reservations, users } = services;
  const { User, Event } = sequelize.models;
  const random = createRandom(2027);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const between = (from, to) => from + random() * (to - from);

  const accounts = new Map();
  /** Who acts, as in a request of theirs. */
  const as = ({ email }) => ({ actor: accounts.get(email) });
  for (const { role, ...account } of [...STAFF, ATTENDEE, ...BUYERS]) {
    const { email } = account;
    time += 10 * MINUTE;
    if (!(await User.findOne({ where: { email } }))) {
      await auth.register({}, { ...account, password }, { evenIfClosed: true });
      if (role === 'ADMIN') await users.grantAdmin(email);
    }
    accounts.set(email, await User.findOne({ where: { email } }));
    if (role === 'ORGANIZER' && accounts.get(email).role === 'ATTENDEE') {
      await users.update(as(STAFF[0]), accounts.get(email).id, { role });
      accounts.set(email, await User.findOne({ where: { email } }));
    }
  }

  /** What happens, and when. Sorted at the end, so the log is in the order of time. */
  const steps = [];
  const at = (when, run) => steps.push({ when, run });

  const known = new Set((await Event.findAll({ attributes: ['title'] })).map(({ title }) => title));
  const planned = planEvents(now, random);
  const added = planned.filter(({ title }) => !known.has(title));
  for (const event of added) {
    const { kind, organizer, publishedAt, title, venue, description, startsAt, layout } = event;
    const owner = { email: organizer };
    at(publishedAt - HOUR, async () => {
      event.id = (await events.create(as(owner), { title, venue, description, startsAt, layout })).id;
    });
    if (kind === 'DRAFT') continue;
    at(publishedAt, () => events.publish(as(owner), event.id));
    if (kind === 'CANCELLED') {
      event.cancelledAt = end - 2 * DAY;
      at(event.cancelledAt, async () => {
        await events.cancel(as(owner), event.id);
        await reservations.sweep(); // pays the buyers back
      });
    }
  }

  const onSale = planned.filter(({ kind }) => kind !== 'DRAFT' && kind !== 'SOLD_OUT');
  const over = onSale.filter(({ kind }) => kind === 'OVER');
  const upcoming = onSale.filter(({ kind }) => !kind);
  const soldOut = planned.find(({ kind }) => kind === 'SOLD_OUT');
  const everybody = [ATTENDEE, ...BUYERS];
  let count = 0;

  /** Plans one reservation. What is chosen does not depend on what exists already. */
  function plan(event, outcome, when, quantity = null) {
    // The attendee keeps clear of the featured events, which guides and tests use as a new buyer.
    const next = everybody[count % everybody.length];
    const buyer = next === ATTENDEE && event.featured ? pick(BUYERS) : next;
    count += 1;
    const places = quantity ?? 1 + Math.floor(random() * 4);
    const section = pick(event.layout.sections);
    const where = random();
    const first = random();
    if (!added.includes(event)) return;
    const owner = { email: event.organizer };
    let id;

    at(when, async () => {
      // Every third buyer lets the server choose; standing places have no seat to choose.
      let request = { seatIds: [], places: [{ sectionId: section.id, quantity: places }] };
      if (!quantity && section.type === 'SEATED' && where > 1 / 3) {
        const { seats } = await events.seats(null, event.id);
        const free = seats.filter(({ sectionId, state }) => sectionId === section.id && state === 'FREE');
        const start = Math.floor(first * (free.length - places));
        request = { seatIds: free.slice(start, start + places).map((seat) => seat.id), places: [] };
      }
      ({ id } = (await reservations.hold(as(buyer), event.id, request)).reservation);
    });
    if (outcome === 'OPEN') return;
    if (outcome === 'EXPIRED') {
      at(when + config.holdTtlSeconds * 1000, () => reservations.sweep());
      return;
    }
    if (outcome === 'LEFT_CHECKOUT') {
      at(when + MINUTE, () => reservations.cancel(as(buyer), id));
      return;
    }
    if (outcome === 'DECLINED_FIRST') {
      at(when + MINUTE, async () => {
        payments.next('DECLINE');
        await reservations.confirm(as(buyer), id).catch((error) => {
          if (error.code !== 'PAYMENT_FAILED') throw error;
        });
      });
    }
    let bought;
    at(when + 2 * MINUTE, async () => {
      bought = await reservations.confirm(as(buyer), id);
    });
    if (outcome === 'RETURNED') at(when + 6 * HOUR, () => reservations.cancel(as(buyer), id));
    if (outcome === 'CANCELLED_BY_ORGANIZER') at(when + 8 * HOUR, () => reservations.cancel(as(owner), id));
    if (event.kind === 'OVER' && !['RETURNED', 'CANCELLED_BY_ORGANIZER'].includes(outcome)) {
      const arrival = event.startsAt - between(5, 40) * MINUTE;
      const everyoneCame = random() > 0.15;
      at(arrival, async () => {
        for (const { code } of everyoneCame ? bought.seats : bought.seats.slice(1)) {
          await checkIns.checkIn(as(owner), event.id, code);
        }
      });
    }
  }

  const places = soldOut.layout.sections[0].rows.reduce((sum, { seats }) => sum + seats, 0);
  for (let left = places; left > 0; left -= 20) {
    plan(soldOut, 'PAID', between(soldOut.publishedAt + HOUR, end - DAY), Math.min(left, 20));
  }
  while (count < RESERVATIONS - OPEN_CHECKOUTS) {
    // A fifth goes to the events that are over, so their sales and check-ins are worth a look.
    const event = count % 5 === 0 ? pick(over) : pick(onSale.filter(({ kind }) => kind !== 'OVER'));
    const until = Math.min(end - DAY, event.startsAt - 2 * DAY, (event.cancelledAt ?? end) - DAY);
    plan(event, OUTCOMES[count % OUTCOMES.length], between(event.publishedAt + HOUR, until));
  }
  while (count < RESERVATIONS) plan(upcoming[count % upcoming.length], 'OPEN', end);

  steps.sort((a, b) => a.when - b.when);
  const before = await countReservations(sequelize);
  for (const { when, run } of steps) {
    time = Math.round(when);
    await run();
  }
  return { events: added.length, reservations: (await countReservations(sequelize)) - before };
}

async function countReservations(sequelize) {
  const [[{ count }]] = await sequelize.query('SELECT count(*)::int AS count FROM reservations');
  return count;
}

export const DEMO_EMAILS = [STAFF[0], STAFF[1], ATTENDEE].map(({ email }) => email);
/** They can log in too, for a script that needs many people at once. */
export const BUYER_EMAILS = BUYERS.map(({ email }) => email);
