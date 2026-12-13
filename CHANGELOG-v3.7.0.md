# MOAUM v3.7.0 — Real Operations

## Infrastructure operations
- Removed simulated infrastructure fixture seeding and the simulated secondary vault inventory.
- Removed synthetic asset telemetry generation and historical backfill.
- Removed simulated health-check and backup-source options and the simulated backup/verify/restore execution paths.
- Disaster-recovery runs now require real backup verification and isolated restore outputs. DRILL mode skips live failover; LIVE failover requires a configured webhook. Missing steps cannot be counted as successful.
- New assets start with unknown uptime. Uptime is derived only from elapsed observed health samples.
- Executive health remains UNKNOWN until actual availability and RPO evidence exist.
- Intelligence capabilities explicitly report network-device and external database collectors as NOT_CONFIGURED when they are not installed.

## Data preservation
- Added a dry-run-first migration to remove infrastructure demo assets and dependent demo alerts, incidents, jobs, recovery plans and runs.
- The migration preserves school portal demo records, user accounts, audit history, existing backup payloads, encryption keys and environment files.
- The fake simulated repository inventory is removed; Site B remains the independent encrypted recovery vault.

## Verification
- Site A test suite: 57 passed, 0 failed.
- Site B test suite: 4 passed, 0 failed.
- Migration dry-run and apply verified against a disposable fixture; school demo rows and audit rows remained intact.
- Production browser, external infrastructure, external DB exporters, SNMP device collection and remote-host agent commissioning remain deployment tasks, not claims made by this source-only verification.
