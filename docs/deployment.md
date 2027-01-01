# Deployment on a small server

For one server with 1 CPU and 1 GB of memory that also hosts another site, whose nginx runs in a container. The app gets its own address, for example `tickets.example.com`.

```
browser ── HTTPS ──▶ nginx container of the other site
                       ├── example.com          the other site
                       └── tickets.example.com  ──▶ tickets:3000 ──▶ tickets-db
```

The app and the database are containers too. Neither has an open port: nginx reaches the app through a shared Docker network, and only the app reaches the database.

## Is there enough memory?

Measured on 2026-12-28 with [compose.yml](../deploy/compose.yml), one CPU per container, on a developer's Mac:

| | Idle | Peak, 30 clients and 30 sign-ups at once | Limit |
| :-- | --: | --: | --: |
| App | 47 MB | 124 MB | 256 MB |
| Database | 38 MB | 118 MB | 256 MB |

The CPU of a free server is much slower, so expect far fewer requests per second than the numbers in [capacity.md](capacity.md). Memory use should be about the same.

Deployed on 2026-12-28 to an Oracle Cloud server (2 threads, 956 MB, Ubuntu 22.04) next to a Django site: about 420 MB stay available when idle, and checking a password takes 0.1 s.

Before the first deployment, look at `free -m` on the server. At least 350 MB should be "available".

## Prepare the server, once

1. **Swap.** Without it, a short peak makes Linux stop a program, and that could be the other site.
   ```bash
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```
   Then keep running programs out of it, or a site answers slowly after a quiet time:
   ```bash
   echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/60-swappiness.conf && sudo sysctl -p /etc/sysctl.d/60-swappiness.conf
   ```
2. **Docker** with the compose plugin: <https://docs.docker.com/engine/install/>. The user who deploys must be in the `docker` group.
3. **DNS.** An `A` record for `tickets.example.com` with the server's address.

HTTPS is required: browsers do not send the login cookie without it, and phones refuse the camera on the check-in page.

## Deploy and update

On the developer's machine, with Docker running:

```bash
deploy/deploy.sh ubuntu@example.com
```

It builds here, copies about 18 MB, writes `~/tickets/.env` with random passwords the first time, applies migrations and waits until the app is healthy. The same command updates it; the app is away for a few seconds. It deploys the files as they are, committed or not.

## Connect nginx, once

1. **Network.** The script finds the network of the container that answers on port 80 and joins it. If it cannot, nginx is on Docker's default network, where containers have no names. Give both a network of their own, then run the script again:
   ```bash
   docker network create web && docker network connect web <nginx container> && echo 'WEB_NETWORK=web' >> ~/tickets/.env
   ```
   Add the network to the nginx service in the other site's compose file as well, or it is gone when that container is made again.
2. **Certificate.** With a certbot container that shares `/var/www/certbot` with nginx, this works before nginx knows the new address:
   ```bash
   docker exec <certbot container> certbot certonly --webroot -w /var/www/certbot -d tickets.example.com
   ```
   Its renewals then include the new certificate.
3. **Site.** Put [nginx.conf](../deploy/nginx.conf), with the right name, next to the other site's compose file, and this `docker-compose.override.yml` beside it. Compose reads it by itself, so deployments of the other site keep it, and its repository does not change:
   ```yaml
   services:
     nginx:
       volumes:
         - ./tickets.nginx.conf:/etc/nginx/conf.d/tickets.conf:ro
   ```
   Then `docker compose up -d --no-deps --no-build nginx`. nginx starts again, so the other site is away for a few seconds. Later changes to the file need `docker compose restart nginx`.

The other site does not depend on this one: nginx starts, and keeps answering, when the app is down.

## First admin and demo data

Sign up on the site, then on the server, in `~/tickets`:

```bash
docker compose exec tickets node server/src/cli/grantAdmin.js you@example.com
```

On a public site, close sign-up once everybody has an account: account menu → **Manage accounts** → **Close sign-up**. Existing accounts keep working, and the command below still adds the demo accounts.

For the demo accounts and events, choose a new password. The one in the source code is public, and one of the accounts is an admin, so the script refuses it.

```bash
read -rs DEMO_PASSWORD && export DEMO_PASSWORD && docker compose exec -e DEMO_PASSWORD -e TZ=Europe/Bucharest tickets node server/src/cli/seed.js
```

This adds 50 events, 200 reservations and 45 accounts. Their dates count from today, so do it shortly before you need them. Events that exist already, by their title, stay as they are, and so do accounts with their passwords.

To compare the audit log with the data, at any time:

```bash
docker compose exec tickets node server/src/cli/auditCheck.js
```

## Payments with Stripe

Payments are simulated until you choose Stripe. Put the **test** keys (README, "Stripe in test mode") into `~/tickets/.env` on the server with an editor, so that they do not end up in the history of the shell:

```
PAYMENT_PROVIDER=stripe
STRIPE_PUBLISHABLE_KEY=pk_test_...
STRIPE_SECRET_KEY=sk_test_...
```

Then `docker compose up -d --wait`. Visitors can then pay only with test cards. To go back, set `PAYMENT_PROVIDER=mock` and run the command again.

## Backup

```bash
docker compose exec -T tickets-db pg_dump -U postgres -Fc tickets > tickets.dump
```

Copy the file away from the server. To restore, into the same setup:

```bash
docker compose stop tickets && docker compose exec -T tickets-db pg_restore -U postgres -d tickets --clean --if-exists < tickets.dump && docker compose start tickets
```

`docker compose down -v` deletes the database. Keep `.env`: the passwords in it belong to the existing database.

## When something is wrong

| Sign | Look at |
| :-- | :-- |
| `502` from nginx | `docker compose ps`, `docker compose logs tickets`; is nginx still on the network in `WEB_NETWORK`? |
| Every form answers "Cross-site request refused" | nginx must pass on `Host` |
| Logging in works, but the next page is logged out | the address is not HTTPS |
| Everybody gets "Too many attempts" | `X-Forwarded-For` is missing; see `TRUST_PROXY` in compose.yml |
| Containers restart | `dmesg` for "Out of memory", `docker stats` |
