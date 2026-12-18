#!/usr/bin/env bash
set -euo pipefail
KIBANA_URL="${KIBANA_URL:-http://localhost:5601}"

TIMEOUT_SECONDS="${KIBANA_WAIT_SECONDS:-300}"

deadline=$((SECONDS + TIMEOUT_SECONDS))
until curl -fs --max-time 5 "$KIBANA_URL/api/status" >/dev/null; do
  if ((SECONDS >= deadline)); then
    echo "Kibana did not answer at $KIBANA_URL within ${TIMEOUT_SECONDS}s" >&2
    exit 1
  fi
  echo "waiting for Kibana..."
  sleep 5
done

curl -fsS --max-time 30 -X POST "$KIBANA_URL/api/data_views/data_view" \
  -H 'kbn-xsrf: true' -H 'Content-Type: application/json' \
  -d '{"data_view":{"title":"logs-aggregator-*","name":"Logs Aggregator","timeFieldName":"@timestamp"},"override":true}'
echo
echo "Data view created: open $KIBANA_URL/app/discover"
