// Fills the development database with demo accounts and events: npm run db:seed
//
// Everything goes through the services, so the demo data obeys the same rules
// and leaves the same audit trail as real use. Running it twice adds nothing.
import { loadConfig } from '../config/index.js';
import { createSequelize } from '../db/sequelize.js';
import { SystemClock } from '../domain/clock.js';
import { LAYOUT_TEMPLATES } from '../domain/layoutTemplates.js';
import { createServices } from '../services/index.js';

/** For local use only. In production the script wants a password of its own. */
const DEMO_PASSWORD = 'demo-password-2027';
const password = process.env.DEMO_PASSWORD || DEMO_PASSWORD;
const ACCOUNTS = {
  admin: { firstName: 'Ana', lastName: 'Admin', email: 'admin@example.com', role: 'ADMIN' },
  organizer: { firstName: 'Oana', lastName: 'Organizer', email: 'organizer@example.com', role: 'ORGANIZER' },
  attendee: { firstName: 'Andrei', lastName: 'Attendee', email: 'attendee@example.com', role: 'ATTENDEE' },
};

/** `days` from today at `hour` o'clock. The last one stays a draft. */
const EVENTS = [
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
    draft: true,
  },
];

const config = loadConfig();
// One of the accounts is an admin, and the password above is public.
if (config.env === 'production' && (password === DEMO_PASSWORD || password.length < 12)) {
  console.error('Set DEMO_PASSWORD to a secret of at least 12 characters to add demo data in production.');
  process.exit(1);
}

const sequelize = createSequelize(config.databaseUrl);
const clock = new SystemClock();
const { auth, events, users } = createServices({ sequelize, clock, config });
const { User } = sequelize.models;

async function ensureAccount({ role, ...account }) {
  if (!(await User.findOne({ where: { email: account.email } }))) {
    await auth.register({}, { ...account, password });
    if (role === 'ADMIN') await users.grantAdmin(account.email);
  }
  return User.findOne({ where: { email: account.email } });
}

try {
  const admin = await ensureAccount(ACCOUNTS.admin);
  let organizer = await ensureAccount(ACCOUNTS.organizer);
  if (organizer.role === 'ATTENDEE') {
    await users.update({ actor: admin }, organizer.id, { role: 'ORGANIZER' });
    organizer = await User.findByPk(organizer.id);
  }
  await ensureAccount(ACCOUNTS.attendee);

  const ctx = { actor: organizer };
  let created = 0;
  for (const { days, hour, template, draft, ...event } of EVENTS) {
    if (await sequelize.models.Event.findOne({ where: { organizerId: organizer.id, title: event.title } })) continue;
    const startsAt = clock.now();
    startsAt.setDate(startsAt.getDate() + days);
    startsAt.setHours(hour, 0, 0, 0);
    const { layout } = LAYOUT_TEMPLATES.find(({ id }) => id === template);
    const { id } = await events.create(ctx, { ...event, startsAt, layout });
    if (!draft) await events.publish(ctx, id);
    created += 1;
  }
  console.log(`Created ${created} of ${EVENTS.length} demo events.`);
  console.log(`Demo accounts: ${Object.values(ACCOUNTS).map(({ email }) => email).join(', ')}`);
  console.log(`Their password is ${process.env.DEMO_PASSWORD ? 'the one you set' : 'in server/src/cli/seed.js'}.`);
} finally {
  await sequelize.close();
}
