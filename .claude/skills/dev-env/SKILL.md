---
name: dev-env
description: Start, reset and check the local development environment (PostgreSQL via docker-compose, migrations, seed data, backend, frontend). Use when asked to run the app, reset the database, or when the environment seems broken.
---

# dev-env

Stack: Node.js LTS ES modules (no TypeScript), Express API, React + Vite SPA, Sequelize with PostgreSQL started through docker-compose. Requirements: docs/requirements.md sections 9.6 and 11 (D5).

## First, look at what exists
The repository may not have these files yet. Before running anything, check for package.json files, docker-compose.yml, .env.example, and migration/seed scripts. Use the scripts the project actually defines (read package.json scripts). If something is missing, say so and propose adding it; do not invent commands or silently create infrastructure.

## Typical sequence (adapt to the real script names)
1. Copy .env.example to .env if missing. Never commit .env, and never put real keys in .env.example. The default payment provider is the mock; Stripe test keys are optional.
2. Start PostgreSQL: `docker compose up -d` and wait until it is healthy.
3. Install dependencies from the lockfile (`npm ci`).
4. Run migrations, then the deterministic seed.
5. Start the backend and the Vite frontend.
6. Smoke check: an API health endpoint and the event list respond; the SPA loads.

## Reset
To get a clean state, stop the stack, remove the database volume, start again, migrate and seed. Removing a volume destroys local data, so confirm with the user before running it.

## Sandbox notes
Inside a Bash sandbox, binding local ports and reaching Docker may be blocked. If a command fails with "Operation not permitted", tell the user, who can allow local binding in sandbox settings, or give them the exact command to run in their own terminal.

## Troubleshooting checklist
- Port already in use: another process owns 5433/3000/5173 (the sandbox cannot see other processes; ask the user to check).
- Migration errors: confirm the container is up and DATABASE_URL matches docker-compose.yml.
- Test database: tests use a separate database or schema so they never touch dev data.
