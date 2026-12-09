#!/bin/sh
set -eu

case "${1:-}" in
  --reset)
    shift
    reset=1
    ;;
  *)
    reset=0
    ;;
esac

base_url="${1:-}"

if [ ! -f .env ]; then
  if [ -z "$base_url" ]; then
    printf 'usage: %s [--reset] https://nova.example.edu\n' "$0" >&2
    exit 1
  fi

  command -v openssl >/dev/null 2>&1 || {
    printf 'openssl is required to generate deployment secrets\n' >&2
    exit 1
  }

  db_password="$(openssl rand -hex 32)"
  master_key="$(openssl rand -hex 32)"
  cookie_secure=true
  case "$base_url" in
    http://*) cookie_secure=false ;;
  esac

  umask 077
  {
    printf 'POSTGRES_DB=nova\n'
    printf 'POSTGRES_USER=nova\n'
    printf 'POSTGRES_PASSWORD=%s\n' "$db_password"
    printf 'NOVA_DATABASE_URL=postgres://nova:%s@db:5432/nova\n' "$db_password"
    printf 'NOVA_MASTER_KEY=%s\n' "$master_key"
    printf 'NOVA_PUBLIC_BASE_URL=%s\n' "$base_url"
    printf 'NOVA_COOKIE_SECURE=%s\n' "$cookie_secure"
    printf 'NOVA_CAS_BASE_URL=https://authserver.nju.edu.cn\n'
  } > .env
  unset db_password master_key
fi

compose_profile=
if grep -Eq '^NOVA_BROWSER_ENABLED=(true|1|yes|on)$' .env; then
  compose_profile="--profile browser"
fi

if [ "$reset" = 1 ]; then
  docker compose $compose_profile down -v --remove-orphans
else
  docker compose $compose_profile down --remove-orphans
fi

docker compose $compose_profile up -d --build

attempt=1
while [ "$attempt" -le 30 ]; do
  if curl -fsS --max-time 5 http://127.0.0.1:3000/healthz >/dev/null; then
    printf 'nova-mcp is healthy\n'
    exit 0
  fi
  attempt=$((attempt + 1))
  sleep 2
done

printf 'nova-mcp did not become healthy; recent logs:\n' >&2
docker compose logs --tail=100 app >&2
exit 1
