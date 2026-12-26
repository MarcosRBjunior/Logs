#!/usr/bin/env bash
# Checks a running production stack from its own host. Reads the secrets from .env.
# It writes one log entry (source "smoke") and deletes nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a

BASE="https://$DOMAIN"
KEY="${API_KEYS%%,*}"
KIBANA="http://127.0.0.1:5601"
failures=0

check() { # description, expected, actual
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected $2, got $3"; failures=$((failures + 1)); fi
}
# CURL_CA_BUNDLE is honoured by curl, for a domain served with a private CA.
status() { curl -s -o /dev/null --max-time 20 -w '%{http_code}' "$@" || true; }

for _ in $(seq 1 60); do
  [[ "$(status "$BASE/health/ready")" == 200 ]] && break
  sleep 5
done
check 'API is ready over HTTPS' 200 "$(status "$BASE/health/ready")"
check 'HTTP redirects to HTTPS' 308 "$(status "http://$DOMAIN/")"
check 'a request without a key is refused' 401 "$(status "$BASE/v1/logs")"
check 'the development key is refused' 401 "$(status -H 'x-api-key: dev-key-change-me-0001' "$BASE/v1/logs")"
check 'search works with a key' 200 "$(status -H "x-api-key: $KEY" "$BASE/v1/logs")"
check 'admin routes are not public' 404 "$(status -X POST -H "x-api-key: $KEY" "$BASE/v1/admin/reindex")"
check 'Elasticsearch is not published' 000 "$(status http://127.0.0.1:9200)"
check 'MinIO is not published' 000 "$(status http://127.0.0.1:9000)"

for _ in $(seq 1 36); do
  [[ "$(status -u "logs:$KIBANA_PASSWORD" "$KIBANA/api/data_views")" == 200 ]] && break
  sleep 5
done
check 'Kibana accepts the "logs" user' 200 "$(status -u "logs:$KIBANA_PASSWORD" "$KIBANA/api/data_views")"
check 'Kibana refuses anonymous access' 401 "$(status "$KIBANA/api/data_views")"

# Shipper -> socket proxy -> API -> Logstash -> Elasticsearch
marker="smoke$(date +%s)"
container="$(docker run -d --label logs.aggregator.source=smoke node:22-alpine sh -c "echo $marker; sleep 90")"
trap 'docker rm -f "$container" >/dev/null' EXIT
found=no
for _ in $(seq 1 30); do
  if curl -s --max-time 10 -H "x-api-key: $KEY" "$BASE/v1/logs?q=$marker" | grep -q "\"message\":\"$marker"; then found=yes; break; fi
  sleep 2
done
check 'container logs reach the search' yes "$found"

((failures == 0)) || exit 1
echo 'Production stack is healthy'
