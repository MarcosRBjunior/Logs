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
./scripts/kibana-setup.sh   # creates the "Logs Aggregator" data view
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

Stop and discard all data with `docker compose down -v`.

The development JVM heaps are small (Elasticsearch 512 MB, Logstash 256 MB) so the stack fits on a laptop. Raise `ES_JAVA_OPTS` and `LS_JAVA_OPTS` in `docker-compose.yml` for real workloads.

## Configuration

The application is configured through environment variables, validated at startup (`src/config.ts`). See `.env.example` for a working local set.

| Variable | Default | Description |
|----------|---------|-------------|
| `API_KEYS` | required | Comma-separated API keys, each at least 16 characters |
| `ELASTICSEARCH_URL` | required | Elasticsearch base URL |
| `LOGSTASH_HOST` / `LOGSTASH_PORT` | required / `5000` | Logstash TCP input |
| `S3_BUCKET` | required | Archive bucket |
| `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, `S3_REGION` | unset, `false`, `us-east-1` | Set the endpoint and path style for MinIO |
| `HOT_RETENTION_DAYS` | `30` | Days of data kept in Elasticsearch |
| `HOST`, `PORT`, `LOG_LEVEL` | `0.0.0.0`, `3000`, `info` | HTTP server |

Standard AWS credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) are read by the S3 client.

## Log shipper (FR-11)

The `shipper` service reads, through the Docker socket (mounted read-only), the logs of any container labeled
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
| `BATCH_MAX_ENTRIES`, `FLUSH_INTERVAL_MS`, `MAX_PENDING` | `500`, `1000`, `50000` | Batch size (max 1000), flush interval, buffer cap |
| `LOG_LEVEL` | `info` | Shipper's own log level |

**Known limitations**

- The shipper keeps no on-disk checkpoint. After a shipper restart, logs that containers emitted while it was down are not collected, because containers that already exist are read from the shipper's start time.
- A reconnect resumes from the last second seen, so lines from that second may be duplicated.

## Real log sources (FR-12)

`sources/` runs five public projects (Node.js and Go services), each with its own database, as a separate compose project (`log-sources`).
Every container carries `logs.aggregator.*` labels, so the `shipper` of the main stack collects its logs through the Docker socket; the two projects share no network.
The repositories are cloned into `sources/repos/` (git-ignored) at the commits pinned in `scripts/sources-clone.sh`, and are never modified: Dockerfiles live in `sources/docker/`.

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
