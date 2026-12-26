# Log Aggregator

A microservice that aggregates logs from multiple sources (web servers, databases) behind a single HTTP API.
Behavior is defined in [`docs/specs/log-aggregator.spec.md`](docs/specs/log-aggregator.spec.md) and the API contract in [`specs/openapi.yaml`](specs/openapi.yaml).

## Architecture at a glance

- **API** (Fastify, port 3000): validates and accepts log batches, serves search and statistics. It is the only entry point; all `/v1` routes require an `x-api-key` header.
- **Ingestion path**: API → Logstash (TCP 5000, internal network only) → Elasticsearch data stream `logs-aggregator-default`. Delivery is at-least-once: Logstash keeps a persisted queue and a dead-letter queue, and Elasticsearch discards a redelivered `log_id` only within the same daily backing index.
- **Reindex**: `POST /v1/admin/reindex` rebuilds a closed UTC day from the archive. It first deletes that day's documents from Elasticsearch, then republishes the partition, so it never duplicates. The current day is refused.
- **Duplicates you can still see**: a client that retries a request after losing the `202` sends the same logs again, and they get new `log_id`s. The archive and the index then hold both copies.
- **Long-term archive**: the API appends compressed NDJSON batches to an S3-compatible bucket (`logs/dt=YYYY-MM-DD/source=<name>/...`). MinIO plays this role locally.
- **Visualization**: Kibana reads the same data stream.

## Running locally

Requirements: Docker with Compose v2, Node.js 22 or newer (for the helper scripts and tests).

```bash
docker compose up -d --build
./scripts/kibana-setup.sh   # creates the "Logs Aggregator" data view (waits up to KIBANA_WAIT_SECONDS, default 300)
npm install
npm run seed:demo           # emits logs for url1, url2 and db1 once per second
```

| Service       | URL                     | Notes                                            |
|---------------|-------------------------|--------------------------------------------------|
| API           | http://localhost:3000   | header `x-api-key: dev-key-change-me-0001`       |
| Health        | `/health/live`, `/health/ready` | unauthenticated                          |
| Elasticsearch | http://localhost:9200   | security disabled, development only              |
| Kibana        | http://localhost:5601   | Discover → "Logs Aggregator"                     |
| MinIO console | http://localhost:9001   | `minioadmin` / `minioadmin`                      |

Every published port is bound to `127.0.0.1`: Elasticsearch runs without security and MinIO uses default credentials, so none of them is reachable from other machines.

Stop and discard all data with `docker compose down -v`.

The development JVM heaps are small (Elasticsearch 512 MB, Logstash 256 MB) so the stack fits on a laptop. Raise `ES_JAVA_OPTS` and `LS_JAVA_OPTS` in `docker-compose.yml` for real workloads.

## API usage

Every `/v1` request needs the `x-api-key` header. With the Compose stack:

```bash
KEY=dev-key-change-me-0001

# Ingest a batch (FR-01). Invalid entries are reported in rejected[]; the rest are accepted.
curl -s -X POST http://localhost:3000/v1/logs \
  -H "x-api-key: $KEY" -H 'content-type: application/json' \
  -d '{"entries":[{"level":"error","message":"GET /checkout 500","source":{"type":"web","name":"url1"},"attributes":{"status":500}}]}'
# → 202 {"accepted":1,"rejected":[],"indexing":"queued"}

# Search the last hour (FR-06). from/to must be ISO-8601 with a zone.
curl -s -G http://localhost:3000/v1/logs -H "x-api-key: $KEY" \
  --data-urlencode 'q=checkout' --data-urlencode 'level=error,fatal' --data-urlencode 'source=url1' \
  --data-urlencode "from=$(date -u -d '-1 hour' +%Y-%m-%dT%H:%M:%SZ)"
# → 200 {"items":[...],"nextCursor":null}; pass nextCursor back as cursor=... for the next page

# Statistics for the last 24 hours in 1-hour buckets (FR-07)
curl -s 'http://localhost:3000/v1/logs/stats?interval=1h' -H "x-api-key: $KEY"

# Rebuild a closed UTC day from the archive (FR-08). Today and future days are refused with 400.
curl -s -X POST http://localhost:3000/v1/admin/reindex \
  -H "x-api-key: $KEY" -H 'content-type: application/json' \
  -d "{\"date\":\"$(date -u -d yesterday +%F)\"}"
# → 200 {"republished":N}, plus "skipped":M when M corrupt archive lines were left out
```

**Reindexing a day.** The purge and the republish are two separate steps. If the purge succeeds and the republish then fails (`503 ARCHIVE_UNAVAILABLE` or `PIPELINE_UNAVAILABLE`), the day is temporarily incomplete in Elasticsearch: search and statistics miss some or all of its logs. The archive is untouched, so running the same reindex again once the backend is back restores every valid line of the day, without duplicates. An archive line that cannot be parsed or validated is skipped rather than failing the reindex: it is logged as `corrupt archive line skipped` with the archive object and line number, and counted in `skipped`. `503 ARCHIVE_UNAVAILABLE` means the storage itself could not be read. On a large day the purge can take minutes. It runs as a background Elasticsearch task that the API polls; if it has not finished within `REINDEX_PURGE_TIMEOUT_MS` (10 minutes by default), the task is cancelled and the reindex answers `503 READ_MODEL_UNAVAILABLE`.

Errors always use the body `{ "error": { "code", "message" } }`. When Elasticsearch, Logstash or the archive is down, the API answers `503` with `READ_MODEL_UNAVAILABLE`, `PIPELINE_UNAVAILABLE` or `ARCHIVE_UNAVAILABLE`.

**Running the API on the host.** `.env.example` is meant for `npm run dev` against the Compose backing services. Logstash's TCP port 5000 is deliberately not published (the API is the only way in, spec §2 #6), so a host-run API cannot reach it: ingests are archived and answered with `indexing: "deferred"`, and they do not show up in search. To index them, run the API in Compose (`docker compose up -d --build app`), or reindex the day once it has closed.

## Configuration

The application is configured through environment variables, validated at startup (`src/config.ts`). See `.env.example` for a working local set.

| Variable | Default | Description |
|----------|---------|-------------|
| `API_KEYS` | required | Comma-separated API keys, each at least 16 characters |
| `ELASTICSEARCH_URL` | required | Elasticsearch base URL (`http` or `https`) |
| `LOGSTASH_HOST` / `LOGSTASH_PORT` | required / `5000` | Logstash TCP input |
| `S3_BUCKET` | required | Archive bucket |
| `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, `S3_REGION` | unset, `false`, `us-east-1` | Set the endpoint and path style for MinIO; an empty `S3_ENDPOINT` counts as unset |
| `HOT_RETENTION_DAYS` | `30` | Days of data kept in Elasticsearch |
| `REINDEX_PURGE_TIMEOUT_MS` | `600000` | Deadline for the reindex purge task (`delete_by_query`), after which it is cancelled |
| `HOST`, `PORT`, `LOG_LEVEL` | `0.0.0.0`, `3000`, `info` | HTTP server |

Standard AWS credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) are read by the S3 client.

If the configuration is invalid, or the startup cannot reach Elasticsearch or bind the port, the API logs a single
JSON `fatal` entry (`startup failed`, with the error) and exits with status 1.

## Log shipper (FR-11)

The `shipper` service reads, through the Docker socket, the logs of any container labeled
`logs.aggregator.source=<name>` (and optionally `logs.aggregator.type=web|database|application`, default `application`) and sends them to `POST /v1/logs`.
To collect one of your own containers, label it:

```bash
docker run -d --label logs.aggregator.source=my-app --label logs.aggregator.type=web my-image
```

Containers must not use `tty: true`, and `app` and `shipper` themselves must stay unlabeled to avoid a feedback loop.
Entries are sent in batches of up to 500 (or just under 4 MiB), at most 1 s after they are read. While the API is down the shipper retries with a 1 s to 30 s backoff and keeps up to 50 000 entries, dropping the oldest beyond that.

| Variable | Default | Description |
|----------|---------|-------------|
| `AGGREGATOR_URL`, `AGGREGATOR_API_KEY` | required | API base URL and key (at least 16 characters) |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Docker Engine socket |
| `POLL_INTERVAL_MS` | `5000` | How often new labeled containers are discovered |
| `BATCH_MAX_ENTRIES`, `FLUSH_INTERVAL_MS`, `MAX_PENDING` | `500`, `1000`, `50000` | Batch size (max 1000), flush interval, buffer cap (counts the batch in flight; at least 2 × `BATCH_MAX_ENTRIES`) |
| `LOG_LEVEL` | `info` | Shipper's own log level |

**Security.** Access to the Docker socket is root-equivalent on the host. The `:ro` flag in `docker-compose.yml` only makes the socket file read-only; it does not restrict the Docker API, so a compromised shipper could start privileged containers. The shipper container runs as root because the socket's group id differs from host to host, but with every Linux capability dropped (`cap_drop: [ALL]`) and a read-only root filesystem. Where your kernel allows it, also add `security_opt: ['no-new-privileges:true']`; it is not set by default because on at least one host (Linux 7.0) it was seen to make every exec in the container fail with `operation not permitted`. That limits what a compromise can do inside the container; it does not limit the Docker API. The production overlay puts a filter in front of it that allows only `GET /containers/json` and `GET /containers/{id}/logs`.

**Known limitations**

- The shipper keeps no on-disk checkpoint. After a shipper restart, logs that containers emitted while it was down are not collected, because containers that already exist are read from the shipper's start time.
- A reconnect resumes from the last second seen, so lines from that second may be duplicated.
- Discovery polls every 5 s. A container that starts and exits between two polls is never seen, and its logs are not collected.
- A labeled container that was stopped when the shipper started, and is started again later, is treated as new and read from the beginning of its log. Docker keeps a container's log across restarts, so the lines from its earlier runs are sent again. (A container that restarts while the shipper keeps running resumes from the last second seen instead.)

## Real log sources (FR-12)

`sources/` runs five public projects (Node.js and Go services), each with its own database, as a separate compose project (`log-sources`).
Every container carries `logs.aggregator.*` labels, so the `shipper` of the main stack collects its logs through the Docker socket; the two projects share no network.
The repositories are cloned into `sources/repos/` (git-ignored) at the commits pinned in `scripts/sources-clone.sh`, and are never modified: Dockerfiles live in `sources/docker/`. Base and database images are pinned by version and digest.

```bash
docker compose up -d --build
npm run sources:clone && npm run sources:up
DURATION_MS=60000 npm run sources:traffic &
npm run test:e2e:sources
```

`sources:traffic` sends successful and failing requests (unknown ids, invalid bodies, unknown routes) to the six APIs every 2 s, and `test:e2e:sources` checks that every source below has logs in the aggregator (`GET /v1/logs/stats?source=<name>`).
The `real-sources` GitHub workflow runs the same steps on demand (`workflow_dispatch`); it is not part of the default CI because it depends on external repositories.

| Project | `logs.aggregator.source` (type) | API on the host |
|---------|---------------------------------|-----------------|
| [FinanceIA](https://github.com/MarcosRBjunior/FinanceIA) (Fastify + Postgres) | `financeia-api` (web), `financeia-db` (database) | 127.0.0.1:4101 |
| [Teste_E2E](https://github.com/MarcosRBjunior/Teste_E2E), livraria (Express 5 + Postgres) | `livraria-api` (web), `livraria-db` (database) | 127.0.0.1:4102 |
| [MicroservicoGo](https://github.com/MarcosRBjunior/MicroservicoGo) (Go + Postgres) | `notas-estoque` (web), `notas-faturamento` (web), `notas-db` (database) | 127.0.0.1:4103, 127.0.0.1:4104 |
| [Mapp](https://github.com/MarcosRBjunior/Mapp) (Express + Prisma + Postgres) | `mapp-api` (web), `mapp-db` (database) | 127.0.0.1:4105 |
| [BibliotecaCrud](https://github.com/MarcosRBjunior/BibliotecaCrud) (Express + MongoDB) | `biblioteca-api` (web), `biblioteca-db` (database) | 127.0.0.1:4106 |

Database schemas are created without manual steps: the Postgres containers run the projects' own SQL (`drizzle/`, `docker/init`, `scripts/init-db.sql`) from `docker-entrypoint-initdb.d`, the Go services migrate their tables on start, and `mapp-api` runs `prisma migrate deploy` and creates its read-only role before it starts. No database port is published on the host.
FinanceIA reads an optional language-model API key from the environment; without one (the intended mode here), transactions that the rules cannot classify fall back to the language model, the call fails, and the transaction is saved unclassified and flagged for review.
Mapp's dataset is filled by a sync job that is not run here, so its data routes answer with server errors and log them.
Each source container has a `mem_limit` (64 to 384 MB) so the eleven containers fit next to the aggregator; on a machine with little memory, start the main stack without Kibana (`docker compose up -d --build app shipper`).
Stop the sources with `docker compose -f sources/docker-compose.yml down -v`.

## Production on a single host

`docker-compose.prod.yml` is an overlay for one Linux VM with Docker, amd64 or arm64 (for example an Oracle Cloud Ampere A1 with 2 OCPUs and 12 GB). Compared with the development stack:

- **HTTPS**: Caddy is the only service published to the network (80/443). It issues and renews the certificate, and exposes only `/health/*` and `/v1/*`, without `/v1/admin`.
- **Authentication**: Elasticsearch requires a login, and the API, Logstash and Kibana each use their own limited user. No default password is left.
- **Docker socket**: the shipper runs unprivileged and talks to a filter that allows only listing containers and reading their logs.
- **Always on**: services restart after a crash or a reboot, and have memory limits and rotated container logs.

Requirements: Docker with Compose v2.24.4 or newer, a domain whose DNS points to the VM, and inbound TCP 80 and 443 open (on Oracle Cloud, in the subnet's security list; keep every other port closed except SSH).

```bash
git clone https://github.com/MarcosRBjunior/Logs.git && cd Logs
./scripts/prod-env.sh logs.example.com   # writes .env with random secrets; keep a copy outside the VM
docker compose up -d --build             # .env sets COMPOSE_FILE, so both files are used
./scripts/prod-smoke.sh                  # checks HTTPS, authentication, exposure and the shipper
(set -a; source .env; ./scripts/kibana-setup.sh)
```

Clients call `https://<domain>/v1/...` with the first key of `API_KEYS`. Kibana and the admin route stay on the VM's loopback; open them through an SSH tunnel and sign in to Kibana as `logs` with `KIBANA_PASSWORD`:

```bash
ssh -L 5601:127.0.0.1:5601 -L 3000:127.0.0.1:3000 <user>@<vm>   # then http://localhost:5601
```

Everything lives on one disk, so copy the archive elsewhere regularly. It is enough to rebuild the index, one day at a time, with the reindex route. From another machine:

```bash
ssh <user>@<vm> 'docker run --rm -v log-aggregator_miniodata:/data:ro node:22-alpine tar czf - -C /data .' > logs-archive.tgz
```

Traffic between the containers is plain HTTP on the host's private Compose network. Running the services on several hosts would require TLS between them.

## Retention (NFR-03)

- **Hot tier**: an ILM policy (`logs-aggregator-policy`) manages the data stream in Elasticsearch.
- **Archive tier**: [`infra/s3-lifecycle.json`](infra/s3-lifecycle.json) moves objects under `logs/` to `GLACIER_IR` after 30 days, expires them after 365 days and expires noncurrent versions after 30 days. Apply it on AWS with:

  ```bash
  aws s3api put-bucket-lifecycle-configuration \
    --bucket <bucket> --lifecycle-configuration file://infra/s3-lifecycle.json
  ```

  On GCS the equivalent is `SetStorageClass COLDLINE` at 30 days and `Delete` at 365.
- **Local MinIO**: Compose enables versioning and applies the expiration rules (365 days, 30 days for noncurrent versions). MinIO has no `GLACIER_IR` class, so the transition is not reproduced locally.

## Tests

| Command | Scope |
|---------|-------|
| `npm run verify` | typecheck, architecture rules, unit and contract tests with coverage |
| `npm run test:int` | adapters against real Elasticsearch and MinIO (Docker required) |
| `npm run test:e2e` | full flow against the running Compose stack |
| `npm run check:trace` | every spec requirement has a test |

`npm run test:e2e` expects the stack from `docker compose up -d --build` to be healthy. Override the target with `E2E_BASE_URL` and `E2E_API_KEY`.
