# MOAUM v3.6.1 — Monitoring Page Ownership and Backup Observability

## Page ownership correction

- Infrastructure Monitoring now owns application/API performance, websites, servers, compute, storage, CPU, memory, disk, availability, endpoint latency, infrastructure capacity profiles and infrastructure events.
- Network Intelligence now owns host network interfaces, interface counters, RX/TX throughput, packet rates, errors/drops, router/firewall health and network exports.
- Database & Backup Recovery now owns MOAUM database file size, record/collection counts, database history, registered database endpoint health and database latency.
- Added domain-specific API contracts so the Network page does not fetch database telemetry and the Infrastructure page does not fetch network interface telemetry.

## Backup observability and recovery

- Manual backup dialog now defaults to a full-platform archive containing all MOAUM platform records and retained monitoring history.
- Selected University Portal record-group backups remain a separate option.
- Full-platform backup jobs are explicitly labelled `FULL_PLATFORM`; selected portal backups are labelled `SELECTED_RECORD_SETS`.
- Full-platform backups retain raw database samples, raw retained host network samples, per-asset telemetry history, application request buckets and aggregated chart series inside the encrypted archive.
- Added archive monitoring inspection and CSV export endpoints/UI. Charts are reconstructed from the selected backup archive, not current live telemetry.
- Backup inventory now displays off-site repository placement per job.
- Full archive restore is available to an isolated recovery folder; it does not overwrite live data.

## Data retention and accuracy

- Host network telemetry retention increased to 24 hours at the default 5-second sample interval.
- Per-asset telemetry retention expanded to support approximately 24 hours at the configured sampling interval, subject to the retention cap.
- Unavailable external database query, CPU, memory, lock and connection-pool metrics remain explicitly unavailable until an exporter/agent is configured.
- Network device health remains based on configured reachability probes; this release does not claim SNMPv3 or flow collection.

## Verification

- Added regression tests for page-level asset ownership and rendered page separation.
- Added API contract tests for dedicated infrastructure, network and database endpoints.
- Added backup tests for full-platform scope, off-site repository inventory, raw monitoring snapshot retention and monitoring CSV export.
