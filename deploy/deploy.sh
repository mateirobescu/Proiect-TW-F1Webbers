#!/usr/bin/env bash
# Puts the app together here and starts it on the server: deploy/deploy.sh ubuntu@my-server
# Both sides need Docker, the server also its compose plugin. Run it again to update.
set -euo pipefail
host=${1:?Usage: deploy/deploy.sh user@server}
cd "$(dirname "$0")/.."

echo "Building"
docker build -q -t f1webbers-bundle .

echo "Copying to $host"
ssh "$host" 'mkdir -p tickets && rm -rf tickets/release && mkdir tickets/release'
scp -q deploy/compose.yml deploy/initdb.sh deploy/Dockerfile "$host:tickets/"
docker run --rm f1webbers-bundle tar -cz -C /app . | ssh "$host" 'tar -xz -C tickets/release'

echo "Starting"
ssh "$host" 'bash -s' <<'REMOTE'
set -euo pipefail
cd tickets
if [ ! -f .env ]; then
  umask 077
  for name in POSTGRES_PASSWORD OWNER_DB_PASSWORD RUNTIME_DB_PASSWORD SESSION_SECRET; do
    echo "$name=$(openssl rand -hex 32)"
  done > .env
  echo "Created tickets/.env with new random passwords"
fi
if ! grep -q '^WEB_NETWORK=' .env; then
  # The network of the container that answers on port 80, which is the nginx of the other site.
  web=$(docker ps -q --filter publish=80 | head -n 1)
  network=$([ -z "$web" ] || docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$web" | head -n 1)
  case "$network" in
    '' | bridge | host | none)
      echo "Found no network to share with nginx. See \"Connect nginx\" in docs/deployment.md." >&2
      exit 1 ;;
  esac
  echo "WEB_NETWORK=$network" >> .env
  echo "Sharing the network $network with nginx"
fi
docker build -q -t f1webbers-tickets -f Dockerfile release
rm -rf release
docker compose up -d --wait
# Old versions of this app only; other images on the server are left alone.
docker image prune -f --filter label=app=f1webbers-tickets
docker compose ps
REMOTE
