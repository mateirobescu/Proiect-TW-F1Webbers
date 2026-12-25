// Fills the seed database of the load test: npm run load:seed
//
// 1,000 events, 50,000 reservations, 25,000 users, made in SQL because going
// through the services would take many minutes. The same rows every time (ids
// and choices come from md5 of a counter); only the dates follow today.
import { pathToFileURL } from 'node:url';
import { createMigrator } from '../server/src/db/migrate.js';
import { LAYOUT_TEMPLATES } from '../server/src/domain/layoutTemplates.js';
import { materialize } from '../server/src/domain/layout.js';
import { brokenInvariants } from '../server/test/helpers/invariants.js';
import { SEED_DATABASE, recreateDatabase, urlOf, withDatabase } from './database.js';

export const EVENTS = 1000;
const RESERVATIONS_PER_EVENT = 50;
/** People who already bought something, and people who act during the test. */
const BUYERS = 5000;
export const VISITORS = 20000;

/** Shaped like a random (version 4) UUID, because the API refuses anything else. */
const id = (kind, n) =>
  `overlay(overlay(md5('${kind}-' || ${n}) placing '4' from 13) placing '8' from 17)::uuid`;
/** A number from 0 to `below` - 1 that depends only on `n`. */
const pick = (salt, n, below) => `(('x' || substr(md5('${salt}-' || ${n}), 1, 7))::bit(28)::int % ${below})`;

const STATEMENTS = [
  ['users', `
    INSERT INTO users (id, email, password_hash, role, first_name, last_name)
    SELECT ${id('user', 'n')}, 'user' || n || '@example.test', 'cannot-log-in',
           CASE WHEN n <= 20 THEN 'ORGANIZER' ELSE 'ATTENDEE' END, 'User', 'Number ' || n
      FROM generate_series(1, ${BUYERS + VISITORS}) n`],
  // Every tenth event is over. The others start within the next ten months.
  ['events', `
    INSERT INTO events (id, organizer_id, title, description, venue, starts_at, status, layout, published_at)
    SELECT ${id('event', 'n')}, ${id('user', '(n % 20 + 1)')},
           (ARRAY['Concert', 'Play', 'Lecture', 'Festival'])[n % 4 + 1] || ' number ' || n,
           'Made for the load test.', 'Hall ' || n % 40 || ', ' || (ARRAY['Iași', 'Cluj', 'București'])[n % 3 + 1],
           CASE WHEN n % 10 = 0 THEN now() - n % 90 * interval '1 day' - interval '1 day'
                ELSE now() + n * interval '7 hours' + interval '2 days' END,
           'PUBLISHED', ($layouts::jsonb) -> (n % ${LAYOUT_TEMPLATES.length}), now() - interval '100 days'
      FROM generate_series(1, ${EVENTS}) n`],
  ['reservations', `
    CREATE TEMP TABLE plan AS
    SELECT p.*, sum(quantity) OVER (PARTITION BY e, live ORDER BY i) - quantity + 1 AS first_seat
      FROM (
        SELECT *, status IN ('CONFIRMED', 'HELD') AS live
          FROM (
            SELECT e, i, (e - 1) * ${RESERVATIONS_PER_EVENT} + i AS n,
                   1 + ${pick('quantity', '(e * 100 + i)', 3)} AS quantity,
                   CASE WHEN roll < 60 THEN 'CONFIRMED'
                        WHEN roll < 64 AND e % 10 <> 0 THEN 'HELD'
                        WHEN roll < 80 THEN 'EXPIRED' ELSE 'CANCELLED' END AS status,
                   roll < 60 OR roll >= 85 AS paid
              FROM generate_series(1, ${EVENTS}) e, generate_series(1, ${RESERVATIONS_PER_EVENT}) i,
                   LATERAL (SELECT ${pick('status', '(e * 100 + i)', 100)} AS roll) r
          ) s
      ) p`],
  ['tickets', `
    CREATE TEMP TABLE planned_tickets AS
    SELECT p.n, s.id AS seat_id, s.price_cents
      FROM plan p
      JOIN (SELECT id, event_id, price_cents,
                   row_number() OVER (PARTITION BY event_id ORDER BY section_id, row_label, seat_number) AS place
              FROM seats) s
        ON s.event_id = ${id('event', 'p.e')} AND s.place BETWEEN p.first_seat AND p.first_seat + p.quantity - 1`],
  ['reservations', `
    INSERT INTO reservations (id, user_id, event_id, status, expires_at, total_cents,
                              created_at, updated_at, confirmed_at, cancelled_at, cancelled_by)
    SELECT ${id('reservation', 'p.n')}, u.id, e.id, p.status, c.at + interval '5 minutes', t.total,
           c.at, c.at, CASE WHEN p.paid THEN c.at + interval '2 minutes' END,
           CASE WHEN p.status = 'CANCELLED' THEN c.at + interval '4 minutes' END,
           CASE WHEN p.status = 'CANCELLED' THEN u.id END
      FROM plan p
      JOIN events e ON e.id = ${id('event', 'p.e')}
      JOIN users u ON u.id = ${id('user', `(1 + ${pick('buyer', 'p.n', BUYERS)})`)}
      JOIN (SELECT n, sum(price_cents) AS total FROM planned_tickets GROUP BY n) t ON t.n = p.n
      CROSS JOIN LATERAL (SELECT CASE WHEN p.status = 'HELD' THEN now()
        ELSE least(now(), e.starts_at) - (1 + ${pick('age', 'p.n', 86400)} * 60) * interval '1 second' END AS at) c`],
  ['tickets', `
    INSERT INTO tickets (id, reservation_id, seat_id, event_id, owner_id, price_cents, reservation_status, created_at)
    SELECT ${id('ticket', `(t.n || '-' || t.seat_id)`)}, r.id, t.seat_id, r.event_id, r.user_id, t.price_cents,
           r.status, r.created_at
      FROM planned_tickets t JOIN reservations r ON r.id = ${id('reservation', 't.n')}`],
  ['payments', `
    INSERT INTO payments (id, reservation_id, provider, provider_ref, idempotency_key, amount_cents, status, created_at)
    SELECT ${id('payment', 'id')}, id, 'mock', 'seed', id::text, total_cents,
           CASE status WHEN 'CONFIRMED' THEN 'SUCCEEDED' ELSE 'REFUNDED' END, confirmed_at
      FROM reservations WHERE confirmed_at IS NOT NULL`],
  ['audit entries', `
    INSERT INTO audit_log (occurred_at, actor_type, actor_id, action, target_type, target_id,
                           event_id, reservation_id, outcome, details)
    SELECT at, CASE WHEN action = 'HOLD_EXPIRED' THEN 'SYSTEM' ELSE 'USER' END,
           CASE WHEN action = 'HOLD_EXPIRED' THEN NULL ELSE user_id END,
           action, target_type, target_id, event_id, reservation_id, 'SUCCESS', '{"seed": true}'
      FROM (
        SELECT r.user_id, r.event_id, r.id AS reservation_id, x.*
          FROM reservations r CROSS JOIN LATERAL (VALUES
            (1, r.created_at, 'HOLD_CREATED', 'reservation', r.id, true),
            (2, r.confirmed_at, 'RESERVATION_CONFIRMED', 'reservation', r.id, r.confirmed_at IS NOT NULL),
            (4, r.cancelled_at, 'RESERVATION_CANCELLED', 'reservation', r.id, r.cancelled_at IS NOT NULL),
            (4, r.expires_at, 'HOLD_EXPIRED', 'reservation', r.id, r.status = 'EXPIRED')
          ) x (step, at, action, target_type, target_id, happened)
        UNION ALL
        SELECT r.user_id, r.event_id, r.id, x.*
          FROM tickets t JOIN reservations r ON r.id = t.reservation_id CROSS JOIN LATERAL (VALUES
            (3, r.confirmed_at, 'TICKET_ISSUED', 'ticket', t.id, true),
            (5, r.cancelled_at, 'TICKET_CANCELLED', 'ticket', t.id, r.cancelled_at IS NOT NULL)
          ) x (step, at, action, target_type, target_id, happened)
         WHERE r.confirmed_at IS NOT NULL
        UNION ALL
        SELECT r.user_id, r.event_id, r.id, x.*
          FROM payments p JOIN reservations r ON r.id = p.reservation_id CROSS JOIN LATERAL (VALUES
            (1, r.confirmed_at, 'PAYMENT_REQUESTED', 'payment', p.id, true),
            (1, r.confirmed_at, 'PAYMENT_SUCCEEDED', 'payment', p.id, true),
            (6, r.cancelled_at, 'PAYMENT_REFUNDED', 'payment', p.id, p.status = 'REFUNDED')
          ) x (step, at, action, target_type, target_id, happened)
      ) entries
     WHERE happened ORDER BY at, step`],
];

export async function seed() {
  const started = Date.now();
  await recreateDatabase(SEED_DATABASE);
  await withDatabase(
    urlOf('DATABASE_OWNER_URL', SEED_DATABASE),
    async (db) => {
      // What docker/initdb does for the other two databases.
      await db.query('GRANT USAGE ON SCHEMA public TO app_runtime');
      await db.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public
                        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime`);
      await db.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_runtime');
      await createMigrator(db, { logger: undefined }).up();

      await db.transaction(async (transaction) => {
        const layouts = JSON.stringify(LAYOUT_TEMPLATES.map(({ layout }) => layout));
        for (const [what, sql] of STATEMENTS) {
          const bind = sql.includes('$layouts') ? { layouts } : undefined;
          const [, result] = await db.query(sql, { bind, transaction });
          if (sql.includes('INSERT')) console.log(`  ${what}: ${(result?.rowCount ?? result).toLocaleString('en-GB')}`);
          if (what === 'events') await insertSeats(db, transaction);
        }
      });
      await db.query('VACUUM ANALYZE');
      const broken = await brokenInvariants(db);
      if (broken.length > 0) throw new Error(`The seed is wrong: ${JSON.stringify(broken)}`);
    },
    { poolMax: 1 },
  );
  console.log(`Seeded ${SEED_DATABASE} in ${Math.round((Date.now() - started) / 1000)} s`);
}

async function insertSeats(db, transaction) {
  for (const [index, { layout }] of LAYOUT_TEMPLATES.entries()) {
    await db.query(
      `INSERT INTO seats (id, event_id, section_id, row_label, seat_number, price_cents)
       SELECT ${id('seat', `(n || '-' || s."sectionId" || '-' || s."rowLabel" || '-' || s."seatNumber")`)},
              ${id('event', 'n')}, s."sectionId", s."rowLabel", s."seatNumber", s."priceCents"
         FROM generate_series(1, ${EVENTS}) n,
              jsonb_to_recordset($seats::jsonb)
                AS s ("sectionId" text, "rowLabel" text, "seatNumber" int, "priceCents" int)
        WHERE n % ${LAYOUT_TEMPLATES.length} = ${index}`,
      { bind: { seats: JSON.stringify(materialize(layout)) }, transaction },
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await seed();
