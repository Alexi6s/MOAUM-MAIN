# Project state — MOAUM Site B Vault

## Locked decisions

- Initial deployment: same computer, independent Site A and Site B processes and data directories.
- Site A: port 3000; Site B: port 3100.
- Normal Site B restore: Site A approval required.
- Records browsing: indexed, searchable, read-only historical explorer.
- Advanced recovery: included within the stated release scope.
- Visual language: MOAUM visual identity reused; Site B has its own information architecture and recovery purpose.

## Source baseline

- Original Site A development baseline: supplied `MOAUM-v3.6.1-PAGE-OWNERSHIP-BACKUP-OBSERVABILITY.zip`.
- Current bundled Site A package version: 3.7.1.
- Compatibility: Site B accepts the Site A v3.7.1 schemaVersion 1 full snapshot payload and its `MOAUM-MONITORING-SNAPSHOT-1` monitoring extension.
- Site B starting point: supplied Site B Vault v1.1.0 source, extended and refactored for logical incrementals, index encryption, restore approval, monitoring and recovery.
- Site A existing JSON document store was preserved.

## Implementation state

- Site B standalone server and admin UI: implemented.
- Independent data directory, key, lock, admin store and audit chain: implemented.
- Full baseline and logical incremental protocol: implemented and tested.
- Daily full baseline policy and five-minute Site A schedule: implemented.
- Durable chunk sessions and idempotent commit replay: implemented and tested.
- Authenticated peer identity/health monitoring: implemented and tested.
- Encrypted indexed record explorer and personal-field redaction: implemented and tested.
- Site A restore request, approval/rejection, safety snapshot and rollback: implemented and tested.
- Isolated Site B recovery workspace, version history, comparison, CSV, recovery validation and chain-safe retention: implemented and tested.
- Emergency recovery: manual runbook and guardrails; automated break-glass promotion is not implemented.

## 2.0.1 update

- Historical collection explorer supports direct drill-down from a snapshot manifest, full record inspection, pagination and CSV export.
- ADMIN and OPERATOR roles can inspect staff personal/contact fields; VIEWER and AUDITOR roles cannot use the staff detail endpoint. Secret and credential fields remain excluded. Access to staff records and archived telemetry is audit logged.
- Snapshot inspection exposes archived network/database/application telemetry when the Site A payload actually contains it. Network history is not fabricated for snapshots without monitoring data.
- Restore staging displays per-collection record totals and remains isolated from live Site A data. Site A restoration still requires Site A approval.

## 2.0.1 update

- Historical collection explorer supports direct drill-down from a snapshot manifest, full record inspection, pagination and CSV export.
- ADMIN and OPERATOR roles can inspect staff personal/contact fields; VIEWER and AUDITOR roles cannot use the staff detail endpoint. Secret and credential fields remain excluded. Access to staff records and archived telemetry is audit logged.
- Snapshot inspection exposes archived network/database/application telemetry when the Site A payload actually contains it. Network history is not fabricated for snapshots without monitoring data.
- Restore staging displays per-collection record totals and remains isolated from live Site A data. Site A restoration still requires Site A approval.

## Verification evidence

See `TEST-REPORT.md`. The final source package must be retested after every subsequent change and checksums recalculated before release.

## Known limitations / pending production gates

See `KNOWN-LIMITATIONS.md`. In particular: same-host deployment is not off-site resilience; Site B uses a versioned JSON metadata store rather than PostgreSQL; no production Windows machine install or production TLS deployment was performed; browser automation was blocked by the execution environment's local-network policy; automated break-glass and independent witness controls remain outside this release.
