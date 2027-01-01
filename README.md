# Proiect-TW-F1Webbers

Event Ticketing and Reservations: organizers publish events, attendees temporarily hold and then confirm seats. Course project for Web Technologies (2026–2027). Mandatory packages: **CON** (concurrency) and **AUD** (auditability).

### Membri echipei:
- Buzatu Mihai-Florian
- Caraenache Stefan
- Robescu Matei-Gabriel

## Documentation
- [Course specs](docs/specs/) · [Requirements](docs/requirements.md) · [Architecture](docs/architecture.md) · [Test plan](docs/testing.md) · [Demonstration](docs/demo.md) · [Design guide](DESIGN.md)

## Stack
Node.js (ES modules, plain JavaScript) · Express 5 · Sequelize + PostgreSQL · React + Vite + React Router · Tailwind CSS + shadcn/ui · Zod (shared schemas) · argon2, helmet, express-rate-limit, cookie, PDFKit, uqr · Vitest.

## Repository layout
```
server/   Express API, Sequelize, migrations, tests
client/   React + Vite single-page app
shared/   Zod schemas used by both sides (accounts, events, reservations, seat layout, pagination)
docker/   database initialisation (roles, databases)
deploy/   files for a small production server
demo/     live demonstration of the packages CON and AUD
docs/     specs, requirements, architecture, test plan
```

## Setup
Requirements: Node.js 22 or newer, Docker (for PostgreSQL).

```bash
cp .env.example .env     # local development defaults, no real secrets
npm ci                   # install all workspaces from the lockfile
npm run db:up            # start PostgreSQL (docker compose) and wait until healthy
npm run db:migrate       # apply migrations to the development database
npm run db:migrate:test  # apply migrations to the test database
```

Optional: `npm run db:seed` adds 50 demo events, 200 reservations and 45 accounts of every role to the development database. It prints the e-mails; the password is in `server/src/cli/seed.js`. Running it twice adds nothing.

## Run (development)
```bash
npm run dev              # API on http://localhost:3000, SPA on http://localhost:5173
```
If port 5173 is taken, Vite prints the address it chose instead.

New accounts are attendees. To create the first admin, sign up in the app, then run:
```bash
npm run admin:grant -- you@example.com
```
That admin can then change roles and deactivate accounts in the app: account menu → **Manage accounts** (`/admin/users`). The same page closes sign-up for everybody, and opens it again.

To try a reservation: open an event, pick seats (up to 20), press **Checkout**, then pay. Payments are simulated. A checkout lasts 5 minutes; set `HOLD_TTL_SECONDS` in `.env` to see one run out sooner.

The SPA proxies `/api` to the API, so cookies are same-origin and no CORS setup is needed.

## Tests
The commands cover all three workspaces.
```bash
npm run test:unit         # no database needed
npm run test:integration  # needs the database from `npm run db:up`
npm run test:concurrency  # package CON: races on a real database, about 20 seconds
npm run test:audit        # package AUD: atomicity, immutability, reconstruction, faults; about 20 seconds
npm run test:e2e          # buys and sells tickets in a real browser; needs the database and Google Chrome
npm test                  # everything except test:e2e
npm run load              # load test, about two minutes; results in docs/capacity.md
npm run audit:check       # compares the audit log of the development database with its data
npm run demo              # live demonstration, see docs/demo.md
npm run load:strategies   # compares four ways to lock seats; results in docs/adr/0001
npm run coverage          # server coverage (thresholds: 70% statements, 60% branches)
```

## Production-mode build and start
```bash
npm run build                          # builds client/dist
NODE_ENV=production npm start          # Express serves the API and the built SPA
```
Production needs a `SESSION_SECRET` of at least 32 characters. To put it on a server, see [docs/deployment.md](docs/deployment.md).

## Database helpers
```bash
npm run db:down    # stop PostgreSQL
npm run db:reset   # destroy the local volume and recreate roles/databases (deletes local data)
```
