# MOAUM v3.4.0 — Data Science Observability & Monitoring Protection

- Replaced the single-interface monitoring layout with four synchronized line charts for website request rate, aggregate host network throughput, registered-asset compute utilization and database probe latency.
- Added asset-domain grouping for network/internet, databases, websites/APIs, compute/applications and storage. Newly registered monitored assets are included automatically and checked immediately by the existing asset monitor.
- Expanded request instrumentation to include website/static requests while excluding internal monitoring/intelligence polling and health endpoints to avoid self-inflating traffic metrics.
- Added measured MOAUM JSON database file size, collection count and record count. Database-specific CPU, memory and query telemetry remains unavailable until an actual exporter/agent is configured.
- Added a combined monitoring analytics API and a backup-page telemetry dashboard with request and network charts.
- Embedded monitoring snapshots in full-platform and selected-record encrypted backup archives: request history, host network history, database file metadata and per-asset telemetry.
- Added v3.3-to-v3.4 data migration that preserves administrator-defined backup intervals. Existing 2-minute baseline policies remain in force.
- Added tests for domain grouping, aggregation, request-counter self-poll exclusion, analytics API output and monitoring inclusion in both backup paths.

## Data integrity boundaries

No traffic or database values are generated synthetically. CPU, memory, disk, latency and throughput are displayed only when measured by a supported host or asset probe. TCP health checks do not represent database query performance.
