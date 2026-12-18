#!/usr/bin/env bash
set -euo pipefail
KIBANA_URL="${KIBANA_URL:-http://localhost:5601}"

until curl -fs "$KIBANA_URL/api/status" >/dev/null; do echo "waiting for Kibana..."; sleep 5; done

curl -fsS -X POST "$KIBANA_URL/api/data_views/data_view" \
  -H 'kbn-xsrf: true' -H 'Content-Type: application/json' \
  -d '{"data_view":{"title":"logs-aggregator-*","name":"Logs Aggregator","timeFieldName":"@timestamp"},"override":true}'
echo
echo "Data view created: open $KIBANA_URL/app/discover"
