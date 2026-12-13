# MOAUM v3.4.0 — Observability and Metrics Contract

## Chart model

1. **Website requests/sec** — HTTP requests observed by the MOAUM HTTP server, including static assets and API actions, divided by the 60-second rolling window for the current KPI. Historical values are aggregated into minute buckets. Internal monitoring, network, intelligence, operations-copilot polling and health endpoints are excluded.
2. **Network throughput** — sum of available host operating-system interface receive/transmit byte counters. These are host counters, not a per-remote-asset traffic collector.
3. **Infrastructure utilization** — mean of observed registered-asset CPU, memory and disk values. Missing values are omitted from the mean; unknown telemetry is not coerced to zero.
4. **Database footprint** — measured MOAUM `db.json` file-size history, with current record and collection counts displayed as separate summary values. Registered external database assets display their actual health-probe status and latency in the Databases group; a TCP check measures connection establishment, not SQL query latency.

## Asset domains

- `ROUTER`, `FIREWALL` → Network & Internet
- `DATABASE` → Databases
- `WEBSITE`, `API` → Websites & APIs
- `SERVER`, `APPLICATION` → Compute & Applications
- `STORAGE` → Storage

Monitoring-disabled assets are intentionally omitted. New monitored assets enter the domain grouping on the next dashboard refresh and are probed immediately on creation by the API.

## Database telemetry boundary

The MOAUM application uses a JSON document store. The platform measures its `db.json` file size, modification time, collection count and record count, and samples file-size/record-count trends on the configured monitoring cycle. External registered databases can provide reachability/latency through a configured TCP check. Query throughput, active connections, locks, cache hit ratio and DB process CPU/memory require a database-specific exporter or agent; these are not inferred from TCP reachability.

## Backup payload

Every full-platform backup includes `__moaumMonitoring` with format `MOAUM-MONITORING-SNAPSHOT-1`, capture timestamp, request history, current request overview, database file metadata and its sampled footprint history, host network history database footprint history, and up to 24 hours of sampled registered-asset telemetry. The monitoring snapshot is inside the existing encrypted AES-256-GCM archive and covered by its integrity verification. This applies to scheduled and manual full-platform backups, including selected school-record backups. Asset-specific directory backups remain scoped to the configured source directory.

## Retention and capacity

Request history is retained for up to seven days in minute-level source buckets; the 7-day chart view summarizes those buckets hourly. Host network samples are retained in the network monitor's bounded history. Asset metric history is persisted in the existing metrics store and the backup snapshot is bounded to 48 half-hour points per asset (24 hours). Database footprint history is bounded to 8,640 samples (24 hours at a 10-second sample interval). Two-minute full backup intervals can materially increase repository consumption; administrators must configure retention and validate real filesystem headroom.
