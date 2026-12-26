#!/usr/bin/env bash
# Writes the .env used by docker-compose.prod.yml, with a random value for every secret.
# Usage: ./scripts/prod-env.sh logs.example.com
set -euo pipefail
DOMAIN="${1:?usage: $0 <domain>}"
ENV_FILE="${ENV_FILE:-.env}"

if [[ -e "$ENV_FILE" ]]; then
  echo "$ENV_FILE already exists; not overwriting it (its secrets match the data volumes)" >&2
  exit 1
fi

# Hex only: the values are also used inside URLs.
secret() { openssl rand -hex 24; }
client_key="$(secret)"
shipper_key="$(secret)"

umask 077
cat >"$ENV_FILE" <<ENV
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
DOMAIN=$DOMAIN

# API keys accepted by /v1, comma-separated. The shipper has its own, so either can be rotated alone.
API_KEYS=$client_key,$shipper_key
SHIPPER_API_KEY=$shipper_key

# Kibana login: user "logs"
KIBANA_PASSWORD=$(secret)

ELASTIC_PASSWORD=$(secret)
KIBANA_SYSTEM_PASSWORD=$(secret)
ES_APP_PASSWORD=$(secret)
ES_LOGSTASH_PASSWORD=$(secret)
KIBANA_SECURITY_KEY=$(secret)
KIBANA_SAVED_OBJECTS_KEY=$(secret)
MINIO_ROOT_USER=log-aggregator
MINIO_ROOT_PASSWORD=$(secret)

ES_HEAP=2g
HOT_RETENTION_DAYS=30
ENV
echo "Wrote $ENV_FILE for $DOMAIN. Keep a copy somewhere safe: it is not in git."
