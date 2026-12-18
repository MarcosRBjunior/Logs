# Spec — Log Aggregator Microservice

> Living document (spec-driven development) and the source of truth for requirements.
> Every `FR-xx`/`NFR-xx` requirement without a `[manual]` or `[ci]` marker must be covered by at least one test
> whose title contains `[FR-xx]`. `npm run check:trace` enforces this in CI.
> The HTTP contract lives in `specs/openapi.yaml`. On conflict, the contract is authoritative for format
> and this spec is authoritative for behavior.

## 1. Context (from the briefing)

A web application emits logs from several sources (web server, database, the application itself).
Without aggregation, logs are scattered and hard to find. The service must **collect** logs from
multiple sources, **store** them in a central, durable location, **index** them for search, and
**support analysis** through an API and a visual dashboard.

Wireframe flow (page 2 of the briefing PDF):

```
url1 (web) ─┐
url2 (web) ─┼─► collection ─► cloud storage (S3 / GCS) ─► indexing (Elasticsearch) ─► UI (Kibana)
db1  (db)  ─┘
```

Requested stack: Node.js, Elasticsearch, Logstash, Kibana, cloud storage (Amazon or Google).

## 2. Critical review of the briefing (corrective decisions)

| # | The briefing says | Problem | Decision |
|---|-------------------|---------|----------|
| 1 | `npm install logstash`, `npm install elasticsearch` | The `elasticsearch` package has been deprecated since 2020. Logstash is a JVM service and does not run as an npm package. | Use `@elastic/elasticsearch` (official v8 client). Logstash runs as a container. |
| 2 | Index with `"mappings": { "_default_": ... }` | `_default_` was removed in Elasticsearch 7. | **Index template** + **data stream** `logs-aggregator-default` with an explicit mapping. |
| 3 | "Start Logstash, then Elasticsearch" | The order is inverted: Logstash needs ES to be up. | Compose starts ES first, with a healthcheck, then Logstash. |
| 4 | Only a `message` field | Without level, source, timestamp or trace there is no way to filter or report (the briefing's own goal). | Canonical model with `level`, `source`, `@timestamp`, `trace_id`, `attributes`. |
| 5 | Retention "on the file system or cloud" and "copied regularly" | No policy defined. | ES holds the hot window (ILM, 30 days). Object storage is the **long-term archive and source of truth**, with a lifecycle (Glacier/Coldline). |
| 6 | No security | Logs contain sensitive data. | API key on `/v1/*`. The Logstash TCP port is reachable only on the internal network. |

## 3. Scope

**In scope:** batch ingestion API; validation and normalization; durable archive in object storage
(S3-compatible: AWS S3, GCS via interoperability, local MinIO); Logstash → Elasticsearch pipeline;
search and statistics API; reindexing from the archive; provisioned Kibana; docker-compose
environment; CI.

Also in scope: a **Docker shipper** (FR-11) that collects stdout/stderr from labeled containers and sends it to the API.
It also includes a **real log sources** environment (FR-12): five public projects running in containers.

Local MinIO and its client run from Chainguard images pinned by digest.

**Out of scope (YAGNI, to revisit later):** multi-tenancy; alerting; Filebeat; a custom UI (Kibana fills that role);
OAuth authentication.

## 4. Architecture (summary; details in the ADRs in section 8)

```mermaid
flowchart LR
  subgraph Sources
    W1[web: url1] & W2[web: url2] & D1[database: db1]
  end
  Sources -->|POST /v1/logs| API[HTTP interface]
  subgraph Node.js service
    API --> CMD[Command side<br/>IngestLogsHandler]
    CMD --> ARC[(LogArchive port<br/>S3 NDJSON.gz)]
    CMD --> PIPE[LogPipeline port<br/>Logstash TCP]
    API --> QRY[Query side<br/>SearchLogs / GetLogStats]
    QRY --> RM[LogReadModel port<br/>Elasticsearch]
  end
  PIPE --> LS[Logstash] --> ES[(Elasticsearch<br/>data stream)]
  RM --> ES
  ES --> KB[Kibana]
  ARC -. ReindexFromArchive .-> PIPE
```

- **Write model / source of truth:** immutable, append-only, partitioned archive in object storage.
- **Read model / projection:** Elasticsearch, fed by Logstash. It is disposable and can be rebuilt from the archive (FR-08).
- **Layers (Clean Architecture):** `domain` ← `application` ← `infrastructure` / `interfaces` ← `main` (composition root). Arrows point inward; `dependency-cruiser` enforces this in CI.

## 5. Functional requirements

### FR-01 — Batch ingestion over HTTP
- **Given** an authenticated client, **when** it sends `POST /v1/logs` with `{ "entries": [...] }` (1 to 1000 items), **then** it receives `202` with `{ accepted, rejected[], indexing }`.
- Empty batch → `400 EMPTY_BATCH`. More than 1000 items → `413 BATCH_TOO_LARGE`.

### FR-02 — Per-entry validation and normalization
- `message`: required, non-empty string. Above 32 KiB (UTF-8) it is truncated and flagged `truncated: true`.
- `level`: `trace|debug|info|warn|error|fatal`, case-insensitive. Aliases: `warning→warn`, `err→error`, `critical|crit→fatal`, `information|notice→info`. Defaults to `info` when absent.
- `timestamp`: strict ISO-8601 date-time with a zone; impossible dates (`2026-02-31`) and hour 24 (`T24:00`) are rejected. Defaults to the receive time when absent. More than 5 min in the future → rejected (`TIMESTAMP_IN_FUTURE`).
- `source.type`: `web|database|application`. `source.name`: `^[a-z0-9][a-z0-9._-]{0,63}$`, normalized to lowercase.
- `traceId` (optional): 16 to 64 hex characters, normalized to lowercase.
- `attributes` (optional): object with at most 50 keys (`TOO_MANY_ATTRIBUTES`). Each key has 1 to 64 characters and is not one of the reserved names `__proto__`, `constructor`, `prototype` (`INVALID_ATTRIBUTE_KEY`). Values are limited to `string|finite number|boolean` (`INVALID_ATTRIBUTE_VALUE`).
- Each accepted entry is assigned an `id` (UUID) and a `receivedAt`.

### FR-03 — Partial rejection
- Invalid entries do not block valid ones. `rejected[]` contains `{ index, errors: [{ field, code, message }] }`, where `index` is the position in the original batch.
- An entry that is not a JSON object (`null`, a number, a string, an array) is rejected on its own with `{ field: "", code: "INVALID_ENTRY" }`; the rest of the batch is still processed.

### FR-04 — Durable archiving before acknowledgment
- Accepted entries are written to object storage **before** the `202`, as gzipped NDJSON at `logs/dt=YYYY-MM-DD/source=<name>/<iso>-<uuid>.ndjson.gz` (date of `receivedAt`, in UTC).
- If archiving fails → `503 ARCHIVE_UNAVAILABLE` and nothing is acknowledged.

### FR-05 — Forwarding to the indexing pipeline
- After archiving, entries are sent to Logstash (TCP, `json_lines`), which writes to the ES data stream.
- A pipeline failure does **not** fail the request: the response is `202` with `indexing: "deferred"` and a warning is logged. On success, `indexing: "queued"`. With no accepted entries, `indexing: "none"`.

### FR-06 — Log search
- `GET /v1/logs` with filters `q` (free text on `message`, AND operator), `level` (CSV), `sourceType` (CSV), `source` (CSV of names), `traceId`, `from`, `to`, `size` (1–200, default 50) and `cursor`.
- Default window: the last 24 h. `from > to` or a window longer than 31 days → `400 INVALID_QUERY`.
- Ordering: `@timestamp desc`, with `log_id desc` as tiebreaker. Pagination uses an opaque cursor (`search_after`); `nextCursor` is `null` on the last page.
  A cursor that does not decode to a finite sort value and a string id → `400 INVALID_QUERY`.
- Elasticsearch unavailable → `503 READ_MODEL_UNAVAILABLE` (same for FR-07). Any other unexpected failure → `500 INTERNAL`, with no internal detail in the body.
- A stored document that is not a valid canonical document (missing or malformed required field) is treated as a read-model
  failure: the search answers `503 READ_MODEL_UNAVAILABLE` and the cause is logged, rather than returning a half-decoded item.
  The remedy is to reindex the day the document was received on (FR-08), which replaces it with the archived line.

### FR-07 — Statistics
- `GET /v1/logs/stats?from&to&interval&source` → `{ total, errorRate, byLevel, bySource[], histogram[] }`.
- `interval ∈ {1m,5m,1h,1d}`, default `1h`. At most 1440 buckets; above that → `400 INVALID_QUERY`.
- `errorRate = (error + fatal) / total`, or `0` when `total = 0`.
- `bySource` lists at most the 50 sources with the most logs in the window, by descending count; `total` and `byLevel` still count every source.

### FR-08 — Reindexing from the archive
- `POST /v1/admin/reindex { "date": "YYYY-MM-DD" }` rebuilds a **closed** UTC day: it deletes from Elasticsearch every document whose `received_at` falls in `[day, day + 1)`, then rereads the day's archive partition and republishes it in batches of 500. The number of purged documents is logged; the response is `{ republished }`, plus `skipped` when some archive lines were left out (below).
- The current UTC day and any future day are refused with `400 INVALID_COMMAND` (the day is still open, and its partition is still growing).
- Running it again for the same day gives the same result: the purge removes what the previous run published. Inside a single backing index, the `create` op with `log_id` as `_id` also discards duplicates; across a daily rollover only the purge prevents them.
- Read model unavailable during the purge → `503 READ_MODEL_UNAVAILABLE`, and nothing is republished.
- An archive line that cannot be parsed or is not a valid canonical document (or an object that is not readable gzip) is
  skipped: a structured warning names the archive object and line number, and the response reports the count as
  `skipped`. One bad line therefore never blocks the rest of the day.
- Archive storage unreadable (listing or fetching an object fails) → `503 ARCHIVE_UNAVAILABLE`. Pipeline unreachable → `503 PIPELINE_UNAVAILABLE`; batches already published stay published, and the reindex can be run again.
- The purge and the republish are not atomic. If the purge succeeds and the republish fails, the day is temporarily
  incomplete in the read model (search and statistics miss some or all of its documents) until the reindex is run again;
  the archive is unchanged, so a rerun restores every valid line of the day without duplicates.
- The purge runs as a background `delete_by_query` task (`conflicts: proceed`, `wait_for_completion: false`) that is polled
  until it completes, so it is not bound by the HTTP client's timeout. If it has not completed within
  `REINDEX_PURGE_TIMEOUT_MS` (default 10 minutes), the task is cancelled and the reindex answers
  `503 READ_MODEL_UNAVAILABLE`; a task that fails or finishes with failures answers the same, and nothing is republished.

### FR-09 — Health checks
- `GET /health/live` → always `200`. `GET /health/ready` → `200` if ES responds, otherwise `503`. Neither requires an API key.

### FR-10 — Kibana visualization [manual]
- The `logs-aggregator-*` data view (time field `@timestamp`) is provisioned by script.

### FR-11 — Docker log shipper
- A separate process (`src/shipper/`) that discovers containers labeled `logs.aggregator.source=<name>` and
  reads `logs.aggregator.type` (`web|database|application`; default `application`). It uses the Docker Engine API over the unix socket.
- It follows stdout/stderr with `follow=1&timestamps=1` and demultiplexes the stream (8-byte header). Containers that
  start later are discovered by polling (5 s interval).
- Per-line parsing:
  - **pino/bunyan JSON:** numeric `level` (10 trace, 20 debug, 30 info, 40 warn, 50 error, 60 fatal) or string; `msg`/`message`; `time`; `traceId`/`trace_id`; remaining primitive fields become `attributes` (at most 50).
  - **MongoDB JSON:** `s` (`D*`→debug, `I`→info, `W`→warn, `E`→error, `F`→fatal), `msg`, `t.$date`.
  - **PostgreSQL text:** `LOG:`→info, `WARNING:`→warn, `ERROR:`→error, `FATAL:`/`PANIC:`→fatal.
  - **Other text:** a word ending in `error`/`errors`/`errored`, `exception`/`exceptions`, or `fail`/`fails`/`failed`/`failing`/`failure`/`failures`
    (case-insensitive, so `TypeError` and `NullPointerException` count, `errorless` and `failsafe` do not; since `_` is a word character,
    snake_case keys such as `error_code=` and prefixes such as `ErrorBoundary` do not count either) → error, the word `warn`/`warning` → warn,
    otherwise info. Unmarked stderr defaults to warn.
  - In all cases, the Docker timestamp is used when the line does not carry one.
- Delivery: a batch is sent to `POST /v1/logs` with `x-api-key` immediately only when it is full (500 entries or the byte limit). Partial batches are sent by the 1 s timer.
  On `408`, `429`, `5xx` or a network error: retry with exponential backoff (1 s → 30 s), without losing the batch. On any other `4xx` the batch is dropped and counted in an error log (it is not counted again as undelivered at shutdown).
  Individually rejected entries (`rejected[]`) are counted and logged. A `202` whose body is unreadable or has no `rejected[]` counts as fully accepted.
- Empty lines are ignored. The message is capped at 32768 characters in the shipper, never splitting a surrogate pair (the exact byte limit remains enforced by the API, FR-02). A line still without a newline after 32768 characters is emitted as is, so the line buffer stays bounded. When a stream ends, its last line is emitted even without a trailing newline.
- Batches stay below 4 MiB serialized (NFR-07). While the aggregator is down, the buffer holds at most 50 000 entries (`MAX_PENDING`, the batch in flight
  included; it must be at least twice `BATCH_MAX_ENTRIES`, so a full batch in flight never forces drops), drops the oldest, and logs the count.
- Shutdown: the shipper gives every pending batch one final delivery attempt within an 8 s deadline and logs the count of undelivered entries.
- Resume: containers that already exist when the shipper starts are read from the shipper's start time. New containers are read from the beginning. On reconnect, reading resumes from the last second seen (lines from that second may be duplicated).
  A stopped container keeps its resume point and is not followed until it runs again; the resume point of a removed container is discarded.
- **Known limitation:** the shipper keeps no on-disk checkpoint. Logs emitted while the shipper is down are not collected, because existing containers are read from the shipper's start time.

### FR-12 — Real log sources
- `sources/docker-compose.yml` (compose project `log-sources`) runs five public projects, each with its database, as real
  log sources. Every container carries the FR-11 labels:

| Project | Containers → `logs.aggregator.source` (type) |
|---------|-----------------------------------------------|
| FinanceIA (Fastify + Postgres) | `financeia-api` (web), `financeia-db` (database) |
| Teste_E2E, livraria (Express 5 + Postgres) | `livraria-api` (web), `livraria-db` (database) |
| MicroservicoGo (Go estoque + faturamento + Postgres) | `notas-estoque` (web), `notas-faturamento` (web), `notas-db` (database) |
| Mapp (Express + Prisma + Postgres) | `mapp-api` (web), `mapp-db` (database) |
| BibliotecaCrud (Express + Mongoose + MongoDB) | `biblioteca-api` (web), `biblioteca-db` (database) |

- The repositories are cloned by `scripts/sources-clone.sh` into `sources/repos/` (git-ignored), each checked out at a
  commit SHA pinned in the script. They are never modified: Dockerfiles live in `sources/docker/`, and database bootstrap
  (migrations, init SQL) runs without manual steps.
- No database port is published on the host; the APIs listen on `127.0.0.1` (ports 4101–4106). No container uses `tty: true`.
- A traffic generator (`sources/traffic.ts`) sends successful and failing requests to the six APIs.
- Verification: the e2e test `real-sources.e2e`, gated by `E2E_REAL_SOURCES=1`, passes when `GET /v1/logs/stats?source=<name>`
  reports at least one entry for each of the 11 containers. It runs on demand (manual workflow), outside the default CI,
  because it depends on external repositories.

## 6. Non-functional requirements

### NFR-01 — API key authentication
- The API-key guard is scoped to the `/v1` route plugin: every `/v1/*` route requires the `x-api-key` header, compared in constant time against the `API_KEYS` list. A missing or wrong key → `401 UNAUTHORIZED`. Health endpoints are outside that plugin and are public.

### NFR-02 — Elasticsearch retention
- ILM policy `logs-aggregator-policy`: daily rollover or at 25 GB per primary shard, delete after `HOT_RETENTION_DAYS` (default 30).

### NFR-03 — Long-term retention in object storage [manual]
- Bucket lifecycle: transition to a cold class after 30 days and expiration after 365. Versioning enabled. Applied via `infra/s3-lifecycle.json`.

### NFR-04 — Architecture dependency rules [ci]
- `domain` imports nothing from outside itself (no npm packages, no Node core modules). `application` does not import `infrastructure` or `interfaces`. `infrastructure` does not import `interfaces`. No cycles. `src/shipper/**` imports nothing from the aggregator
(it talks only through the HTTP contract), and the aggregator does not import `src/shipper/**`.

### NFR-05 — Observability
- Application logs are JSON (pino). Every response returns `x-request-id`: the client-supplied value or one generated by the server.
- Every error response uses the contract `Error` body. Client errors raised by the HTTP framework get stable codes and fixed
  messages, never the framework's own code or message: malformed or empty JSON → `400 INVALID_JSON`, a body above the limit →
  `413 PAYLOAD_TOO_LARGE`, a content type other than JSON → `415 UNSUPPORTED_MEDIA_TYPE`, any other 4xx → a code derived from the
  HTTP reason phrase (e.g. `405 METHOD_NOT_ALLOWED`).

### NFR-06 — Fail-fast configuration
- Environment variables are validated at boot. Invalid configuration aborts before the port is opened.
  URLs must be `http`/`https`; an empty optional variable (e.g. `S3_ENDPOINT=`) counts as unset.
- Any startup failure (invalid configuration, schema setup against Elasticsearch, binding the port) is logged as one
  structured `fatal` entry and the process exits with status 1. On `SIGTERM`/`SIGINT` the server stops accepting requests,
  waits for in-flight ones, then closes the Elasticsearch and S3 clients.

### NFR-07 — Payload limit
- HTTP body of at most 5 MiB. Above that → `413 PAYLOAD_TOO_LARGE`.

### NFR-08 — Performance [manual]
- p95 ingestion latency < 200 ms for a 100-entry batch in a local environment (measured with autocannon, no CI gate).

## 7. Canonical data model (ES document and NDJSON archive line)

```json
{
  "@timestamp": "2026-12-16T12:00:00.000Z",
  "log_id": "6f1c…",
  "received_at": "2026-12-16T12:00:00.120Z",
  "level": "error",
  "source": { "type": "web", "name": "url1" },
  "message": "GET /checkout 500",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "attributes": { "status": 500, "path": "/checkout" },
  "truncated": false
}
```

## 8. ADRs (Architecture Decision Records)

- **ADR-01 — CQRS with separate stores.** Commands write to the archive (S3) and publish to the pipeline. Queries read only from ES. There is no generic bus: each handler is injected into its route (YAGNI). A bus with middleware is introduced once there are more than 6 handlers or a cross-cutting need.
- **ADR-02 — Object storage as the source of truth.** Cheap, durable and immutable, and it allows rebuilding ES (FR-08). Follows the wireframe order (store → index).
- **ADR-03 — Logstash in front of ES** (required by the briefing). Decouples the service from ES, allows enrichment in filters, and buffers. Reads are eventually consistent (seconds).
- **ADR-04 — Data stream + ILM** instead of a single index: automatic rollover and expiry.
- **ADR-05 — At-least-once delivery, bounded duplicates.** The pipeline is at-least-once. ES uses `log_id` as `_id` with the `create` op, which discards a redelivered document only while it lands in the same backing index (the data stream rolls over daily). Reindex (FR-08) does not rely on that dedup: it purges the day and then republishes it. Logstash runs with a persisted queue and a dead-letter queue, so events it has accepted survive a restart and documents ES refuses are kept for inspection. A client that retries an ingest after a lost `202` creates new entries with new `log_id`s: those duplicates are visible in both the archive and the index.
- **ADR-06 — TypeScript ESM + Fastify + Vitest + Testcontainers.** Strong types at the boundaries. Integration tests run against real ES and MinIO, with no SDK mocks.
- **ADR-07 — Custom shipper instead of Filebeat.** The API remains the single entry point, which preserves archive-before-index (FR-04): Filebeat has no generic HTTP output, and sending it straight to Logstash would bypass S3. The shipper is small, written in TypeScript, and testable with the same strategy.

## 9. Test strategy

| Level | Tool | Scope | Gate |
|-------|------|-------|------|
| Unit | Vitest | domain + application (with port fakes) | coverage ≥ 90% lines / 85% branches |
| Contract | Vitest + Ajv | HTTP responses validated against `specs/openapi.yaml` | always |
| Integration | Testcontainers | ES, S3 (MinIO) and Logstash TCP (local socket) adapters | CI with Docker |
| E2E | Vitest + docker-compose | end-to-end ingestion → search | CI (separate job) |
| Architecture | dependency-cruiser | NFR-04 | always |
| Traceability | `check:trace` | every automatable FR/NFR has a test | always |

Mandatory TDD cycle: red test → minimal implementation → green → refactor → commit.

## 10. Risks

| Risk | Mitigation |
|------|------------|
| Pipeline down → ES out of date | `indexing: deferred` + FR-08 (reindex) |
| `_id` dedup does not cross a rollover | Reindex purges the day before republishing; only closed days can be reindexed |
| Client retries after a lost `202` (at-least-once) | Accepted: the retried entries get new `log_id`s and appear twice; documented |
| Logstash restart or ES rejecting a document | Persisted queue + dead-letter queue (`docker-compose.yml`); the archive remains the source for a rebuild |
| Mapping field explosion | `dynamic: false` + `attributes` as `flattened` |
| Logs containing PII | Out of scope for v1; extension point in a Logstash filter (masking) |
