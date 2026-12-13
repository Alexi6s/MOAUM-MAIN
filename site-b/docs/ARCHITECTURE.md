# Architecture and operational design

## 1. Deployment boundary

- Site A: existing MOAUM v3.6.1, default loopback port 3000, existing JSON document store.
- Site B: independent MOAUM Site B Vault 2.0.0, default loopback port 3100.
- Site B has its own state file, encrypted object repository, key file, administrator database, sessions, lock file, retention policy, monitoring state, audit chain and recovery workspace.
- Stopping one process does not require stopping the other. Site B can continue browsing already received recovery points while Site A is unavailable.

The same-host commissioning topology is not off-site fault-domain separation.

## 2. Site B storage layout

```text
MOAUM-SITE-B/
  server.js
  src/
    backup-chain.js
    retention.js
  public/
  tests/
  data/                    # runtime; not part of source ZIP
    vault-state.json
    admins.json
    .vault-key
    .site-b.lock
    objects/                # encrypted content-addressed objects
    restore-workspace/      # isolated staged recovery packages
```

Site B's metadata store is a versioned JSON document store. Object payloads are encrypted separately. It is independent of Site A's database and is not a PostgreSQL deployment.

## 3. Full and logical incremental protocol

A full backup contains a complete sanitized Site A state, sequence number, capture time, schema version, application version, and optional monitoring snapshot.

An incremental backup contains:

- `backupType: INCREMENTAL`;
- monotonically increasing `sequence`;
- exact `parentSnapshotId`;
- `MOAUM-DELTA-1` changes;
- array upserts and deletion tombstones;
- replacement operations for changed singleton/object values;
- current observability sample window.

Site B requires the parent to be the latest committed recovery point and the sequence to be contiguous. It reconstructs the candidate state before committing the recovery point. A full baseline is generated initially and every 288 five-minute generations (daily default). If Site A detects that Site B's latest generation has diverged from its encrypted local baseline, it safely resets the chain with a new full baseline rather than submitting a gap.

## 4. Transfer and integrity

- Gzip-compressed payload.
- 1 MiB content-addressed chunks.
- SHA-256 per chunk and full compressed manifest.
- HMAC-authenticated manifest and commit proof.
- AES-256-GCM encryption for each object, with authenticated object identity.
- Transfer sessions are persisted and rehydrated after Site B restarts.
- Replayed commit payloads are idempotent by manifest digest.
- Incomplete transfers remain resumable; invalid credentials, schema, sequence, parent or integrity are rejected and audited.

## 5. Historical records explorer

The index is built only after a backup passes integrity and chain validation. The index is itself encrypted at rest. It stores searchable, redacted field text and stable record identifiers; it does not duplicate raw backup records. Search results and details are reconstructed from the encrypted recovery point. The explorer is read-only and supports pagination, version history, comparison and redacted CSV export.

Authentication secrets are excluded from new backups. Sensitive personal fields such as addresses, email addresses and phone numbers are redacted in the explorer and index. Older v1.1 full-snapshot payloads are sanitized on materialization.

## 6. Monitoring

Site B calls the authenticated Site A peer-health endpoint every 30 seconds, with a 7-second timeout. It validates the peer identity and restore-channel credential. Three consecutive network failures transition the peer to `UNREACHABLE`; invalid credentials transition it to `AUTHENTICATION_FAILED`. Status, latency, error, last successful contact and state transitions are persisted.

Site B independently reports process uptime, memory use, CPU core count, host load where available, object storage usage and transfer queue depth. Missing platform telemetry remains unavailable rather than being fabricated.

## 7. Restoration workflow

1. Site B operator selects a verified recovery point and exact collection scope.
2. Site B validates the recovery chain and submits a request with a unique ID, manifest digest, reason and requested scope.
3. Site A authenticates Site B and records the request in its own store.
4. Site A's Administration → Off-Site Connection page displays the pending request and provides approve/reject controls.
5. Approval re-checks the exact recovery point and digest, fetches the materialized payload from Site B, creates a pre-restore safety snapshot, applies only the approved non-protected collections, and verifies the write.
6. On failure, Site A restores the pre-restore state and records the failure.
7. Both systems retain their respective audit evidence and Site B can synchronize the final status.

Protected identity, session, credential and configuration collections are not eligible for ordinary Site B restoration.

## 8. Advanced recovery

- isolated recovery workspace that does not modify live Site A;
- recovery-point integrity verification;
- historical record version history;
- recovery-point collection comparison;
- recovery validation tests;
- retention that preserves every in-window point and any older full baseline required by a retained incremental chain;
- emergency recovery runbook with explicit host-fencing and approval requirements.

Automated break-glass promotion, external witness signing and automatic host fencing are not implemented.
