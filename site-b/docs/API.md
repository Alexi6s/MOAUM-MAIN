# API reference (v1)

All Site B administrator endpoints require a valid Site B session. Mutating browser requests are subject to same-origin checks, role checks and rate limits. Peer endpoints require `Authorization: Bearer <SITE_B_PEER_TOKEN>` unless stated otherwise.

## Site A → Site B peer API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/peer/identity` | Authenticated Site B identity and capabilities |
| GET | `/api/v1/peer/storage` | Measured storage and vault health |
| GET | `/api/v1/peer/snapshots` | Recovery-point inventory |
| POST | `/api/v1/peer/snapshots/init` | Validate and initialize signed transfer manifest |
| PUT | `/api/v1/peer/snapshots/:transferId/chunks/:hash` | Upload encrypted, content-addressed chunk |
| POST | `/api/v1/peer/snapshots/:transferId/commit` | Verify and commit complete recovery point |
| GET | `/api/v1/peer/snapshots/:id/export` | Export a materialized full recovery package |

## Site B administrator API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/overview` | Dashboard, storage, replication and RPO freshness |
| GET | `/api/monitoring` | Site A heartbeat and Site B host metrics |
| POST | `/api/monitoring/probe` | Trigger authenticated Site A probe |
| GET | `/api/snapshots` | Recovery-point inventory |
| GET | `/api/snapshots/:id` | Recovery-point manifest details |
| GET | `/api/snapshots/:id/monitoring` | Archived monitoring summary |
| GET | `/api/snapshots/:id/monitoring.csv` | Archived monitoring CSV export |
| GET | `/api/snapshots/:id/export` | Materialized full recovery package |
| POST | `/api/snapshots/:id/verify` | Verify full recovery chain and index |
| GET | `/api/records?snapshotId=&collection=&q=&page=&pageSize=` | Indexed, read-only historical records |
| GET | `/api/records/:collection/:recordId` | Historical record detail |
| GET | `/api/records/:collection/:recordId/versions` | Record version history across recovery points |
| GET | `/api/records/export.csv?snapshotId=&collection=` | Redacted CSV export |
| GET | `/api/recovery-points/compare?from=&to=` | Compare two recovery points |
| POST | `/api/recovery-tests` | Materialize and validate a recovery point |
| GET | `/api/recovery-tests` | Recovery validation history |
| POST | `/api/snapshots/:id/restore` | Stage isolated Site B recovery workspace |
| GET | `/api/restore-jobs/:id/download` | Download staged recovery data |
| POST | `/api/restore-requests` | Submit exact-scope restore request to Site A |
| GET | `/api/restore-requests` | Local restore-request history |
| POST | `/api/restore-requests/:id/sync` | Synchronize Site A decision and result |
| GET | `/api/incidents` | Monitoring incidents |
| POST | `/api/incidents/:id/acknowledge` | Acknowledge incident |
| GET | `/api/replication/jobs` | Replication transfer history |
| GET | `/api/replication/rejected` | Rejected transfer history |
| GET | `/api/audit` | Site B audit events |
| GET | `/api/audit/verify` | Verify audit chain |

## Site B → Site A restore and monitor API

These endpoints require the separate `SITE_A_RESTORE_TOKEN`, which must match Site A `OFFSITE_RESTORE_TOKEN`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/offsite/peer/health` | Authenticated Site A identity and health |
| POST | `/api/v1/offsite/restore-requests` | Submit idempotent restore request |
| GET | `/api/v1/offsite/restore-requests/:id/status` | Read approval and completion status |

Site A administrator endpoints:

- `GET /api/v1/offsite/restore-requests`
- `POST /api/v1/offsite/restore-requests/:id/decision` with `{ "decision": "APPROVE" }` or `{ "decision": "REJECT", "reason": "..." }`

The Site A approval endpoint is restricted to the existing configuration-administrator permission. It validates the exact manifest digest and scope before applying any data.
