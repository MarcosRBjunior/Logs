# Log Aggregator

A microservice that aggregates logs from multiple sources (web servers, databases) behind a single HTTP API.
Behavior is defined in [`docs/specs/log-aggregator.spec.md`](docs/specs/log-aggregator.spec.md) and the API contract in [`specs/openapi.yaml`](specs/openapi.yaml).

## Architecture at a glance

- **API** (Fastify, port 3000): validates and accepts log batches, serves search and statistics. It is the only entry point; all `/v1` routes require an `x-api-key` header.
- **Ingestion path**: API → Logstash (TCP 5000, internal network only) → Elasticsearch data stream `logs-aggregator-default`. Writes are idempotent per `log_id`.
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
