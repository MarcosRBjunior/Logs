#!/usr/bin/env bash
# Creates the roles and users that the services use instead of the `elastic` superuser. Idempotent.
set -euo pipefail
ES_URL="${ES_URL:-http://elasticsearch:9200}"

put() { # path, JSON body
  # The credentials and the body go through file descriptors, so they never show up in the process list.
  curl -fsS -o /dev/null --max-time 30 -X "${METHOD:-PUT}" "$ES_URL/_security/$1" \
    -K <(printf 'user = "elastic:%s"\n' "$ELASTIC_PASSWORD") \
    -H 'Content-Type: application/json' -d @<(printf '%s' "$2")
}

# The API owns the schema (ILM policy, index template) and the purge. ILM acts with the privileges of whoever
# last saved the policy, hence "all" on its own indices.
put role/log_aggregator_app '{
  "cluster": ["monitor", "manage_ilm", "manage_index_templates", "cluster:admin/tasks/cancel"],
  "indices": [{ "names": ["logs-aggregator-*"], "privileges": ["all"] }]
}'
put role/log_aggregator_writer '{
  "cluster": ["monitor"],
  "indices": [{ "names": ["logs-aggregator-*"], "privileges": ["create_doc", "auto_configure", "view_index_metadata"] }]
}'
put role/log_aggregator_reader '{
  "indices": [{ "names": ["logs-aggregator-*"], "privileges": ["read", "view_index_metadata"] }]
}'

put user/log_aggregator_app "{\"password\":\"$ES_APP_PASSWORD\",\"roles\":[\"log_aggregator_app\"]}"
put user/log_aggregator_logstash "{\"password\":\"$ES_LOGSTASH_PASSWORD\",\"roles\":[\"log_aggregator_writer\"]}"
# The person who opens Kibana.
put user/logs "{\"password\":\"$KIBANA_PASSWORD\",\"roles\":[\"kibana_admin\",\"log_aggregator_reader\"]}"
METHOD=POST put user/kibana_system/_password "{\"password\":\"$KIBANA_SYSTEM_PASSWORD\"}"

echo "Elasticsearch users are ready"
