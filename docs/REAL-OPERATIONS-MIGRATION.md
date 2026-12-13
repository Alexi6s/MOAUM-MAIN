# MOAUM 3.7.0 — Real Operations Conversion

## Scope

This release removes simulated infrastructure operations from Site A. It does not delete school portal demo records or school portal workflows.

## What changed

- New Site A installations seed only the platform's own real local-host asset and a real platform-backup runbook. No fictional university infrastructure inventory, simulated alerts, incidents, backup jobs, historical DR runs or fake secondary vault are seeded.
- The school portal's separately tagged demo dataset remains supported. `SEED_SCHOOL_DEMO_DATA=true` enables it on a new data directory. Existing school demo records are not removed by the infrastructure migration.
- Infrastructure health checks accept only `LOCAL`, `HTTP`, `TCP` and `NONE`. Synthetic probe generation and synthetic 24-hour backfill have been removed.
- New assets start with unknown uptime. Uptime is accumulated only from observed, time-stamped health samples; charts retain gaps where no real sample exists.
- Backup sources accept only real `PLATFORM` or `PATH` sources. Simulated backup creation, verification and restore paths have been removed. A backup is successful only after real data has been archived, encrypted and verified.
- Disaster-recovery drills perform actual backup verification and restore into an isolated recovery directory. Failover is never simulated: it is deliberately skipped in DRILL mode and requires a configured webhook in LIVE mode. Missing integrations are reported as skipped or failed, not successful.
- The fake `simRepos` secondary vault inventory is removed from the active repository inventory.
- System health is `UNKNOWN` until enough observed telemetry and backup/RPO evidence exists. No-assets/no-samples states are no longer converted into 100% availability or health.
- A controlled migration script removes only simulated infrastructure records and preserves school portal data, users, audit history, encryption keys and backup payload files.

## Real data source boundaries

| Workspace | Data that is genuinely collected | Not claimed as collected |
|---|---|---|
| Executive Overview | Aggregates of registered asset probes, actual backup jobs, observed incidents and RPO/RTO evidence | Invented asset health, assumed 100% uptime or success |
| Infrastructure Assets | Operator-registered hosts/services and configured probe targets | Automatically discovered or fictional university assets |
| Infrastructure Monitoring | Local host metrics where supported; HTTP/TCP reachability and latency; application request telemetry | Remote server CPU/memory/disk without an installed agent/exporter |
| Network Intelligence | Host OS interface counters where the OS exposes them; configured device reachability/latency | SNMP interface counters or router/firewall telemetry without a configured collector |
| Database & Backup Recovery | Actual MOAUM JSON-store footprint, record/collection counts, configured database endpoint reachability/latency, real encrypted backup inventory | External DB query latency, lock, replication, connection-pool or CPU metrics without an exporter |
| Disaster Recovery | Real checksum/authentication verification and isolated restore; configured webhook execution in LIVE mode | Simulated failover, assumed recovery success or automatic traffic changes |
| Alerts & Incidents | Threshold and state transitions generated from observed telemetry and actual backup outcomes | Seeded sample incidents |
| Audit Trail | Real operator/system actions and integrity-chain verification | Seeded infrastructure activity |
| Reports | Calculations over persisted observations, jobs, incidents and audit events | Synthetic historic records |

A metric that has no source remains `null`/`UNKNOWN` and should be displayed as unavailable. The presence of an asset record does not itself prove that the asset is being monitored.

## Database architecture clarification

Site A has one authoritative application database: `data/db.json`. `data/metrics.json` and `data/network-metrics.json` are persisted telemetry histories, not independent application databases or replicas. The fake `simRepos` object was a simulated backup-repository inventory and is removed. Site B remains an independent encrypted recovery vault, not a secondary application database. Its separation is essential to off-site recovery.

The current JSON document store is appropriate only for the present single-instance scale. It is not a substitute for PostgreSQL or a dedicated time-series database at larger scale. This release does not silently migrate the production database engine or discard telemetry histories.

## Upgrade procedure (Windows PowerShell)

1. Stop Site A and Site B cleanly.
2. Back up the entire Site A `data` directory and the Site B data directory to a separate location. Keep `.env`, `.backup.key`, Site B `.vault-key`, Site A `.offsite-key`, certificates and tokens protected.
3. Extract this release into a new release directory. Do not extract over the live project.
4. Copy the existing Site A `.env` and Site B `.env` into the new release's matching locations without changing secrets or `DATA_DIR`/`SITE_B_DATA_DIR`.
5. From the new Site A project root, run a dry-run:
   ```powershell
   npm run migrate:real-ops
   ```
6. Review the counts and confirm that only infrastructure demo records are selected. The migration deliberately preserves school portal demo data.
7. With both servers stopped, apply:
   ```powershell
   npm run migrate:real-ops -- --apply
   ```
   The script creates a complete sibling backup of the data directory before writing the cleaned `db.json` and filtering the legacy `metrics.json` series for removed demo asset IDs. It does not delete backup payload files or key files.
8. Run:
   ```powershell
   npm test
   ```
9. Start Site B, then Site A. Verify `/healthz`, peer identity from Site A's Off-Site Connection page, and the system information page.
10. Register real infrastructure assets and configure actual probes and backup source paths. Do not enable automatic backup for an asset until its source and repository are validated.
11. Run a real platform baseline backup, verify its checksum, replicate it to Site B, and inspect the Site B recovery-point inventory.

## Operational acceptance gates

- Every monitored asset has an explicit real probe (`LOCAL`, `HTTP` or `TCP`) or is clearly `UNKNOWN`.
- Every backup job references real files and a real repository; no simulated job can be created or verified.
- Site B replication has a successful authenticated transfer and an integrity-verified recovery point.
- DR restore testing produces a real isolated artifact; LIVE failover is not enabled until a real orchestrator endpoint and authorization controls are configured.
- Network-device and external database metrics remain visibly unconfigured until their collectors/exporters are implemented and commissioned.
