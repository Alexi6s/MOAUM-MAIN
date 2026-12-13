# MOAUM Site A / Site B Recovery Architecture — v3.5.0

## 1. Deployment topology

- Site A: existing MOAUM v3.5 application, existing JSON document store, existing backup scheduler and existing main website UI.
- Site B: independent Node.js process under `site-b/`, independent port, `SITE_B_DATA_DIR`, encrypted object repository, vault state, admin registry and login session store.
- Development: both processes may run on the same host using `127.0.0.1:3000` and `127.0.0.1:3100`.
- Production: Site B must be moved to a separate host / VM / storage and network failure domain. WireGuard supplies the private overlay; HTTPS and authenticated service identity protect the application protocol on top of it.

Same-host replication proves that the data pipeline works. It does not protect against a shared host, power, OS, filesystem, ransomware or local administrator failure.

## 2. Storage truth

All 900 TB / 1,800 TB logical planning targets have been removed from the application and tests. Site A reports `statfs(DATA_DIR)` and actual repository file inventory. Site B reports `statfs(SITE_B_DATA_DIR)` and the measured encrypted object directory inventory. The dashboard does not fabricate capacity or infer Site B storage while disconnected.

The approximate 256 GB value previously observed is not hard-coded. The exact number will be whatever the active Site B filesystem reports at runtime; if Site B is co-located on the same volume, the total capacity can match Site A while the used bytes differ.

## 3. Replication protocol

1. Site A serializes a consistent store snapshot using the existing `Store.snapshot()` method (volatile sessions are excluded).
2. Site A wraps the payload with `siteId`, schema version, source version and capture time, then gzip-compresses it.
3. Site A splits the compressed payload into 1 MiB chunks and calculates SHA-256 per chunk and for the complete compressed snapshot.
4. Site A calls `POST /api/v1/peer/snapshots/init` with the manifest.
5. Site B checks its encrypted object repository and returns only missing chunk identifiers.
6. Site A sends missing chunks with `PUT /api/v1/peer/snapshots/{transferId}/chunks/{sha256}`.
7. Site B encrypts each chunk with AES-256-GCM and authenticated object-id data, verifies digest and byte count, validates the HMAC-SHA-256 manifest/commit signature using the peer secret, then atomically commits the snapshot manifest.
8. The current Site A connector sends full logical snapshots. Site B stores verified recovery points and reuses content-addressed 1 MiB chunks by SHA-256, so unchanged chunks are not retransmitted. This chunk-level deduplication is not equivalent to a logical incremental change-set stream. Site B 2.0.1 can receive logical incrementals when a Site A producer supplies a valid `MOAUM-DELTA-1` envelope, but this Site A release does not yet generate those envelopes.
9. Retries negotiate again; chunks already stored are not retransmitted. A process restart does not invalidate uploaded objects.

Compression occurs at Site A before encryption at Site B. This preserves compact transfer and encrypted-at-rest objects. The object identifier is SHA-256; it reveals equality of identical chunks inside the vault, but not their contents. All object payload bytes are encrypted.

## 4. Site B API contract

### Machine-to-machine peer API

All peer endpoints require `Authorization: Bearer <SITE_B_PEER_TOKEN>`.

- `GET /api/v1/peer/identity` — Site B identity, protocol version and capabilities.
- `GET /api/v1/peer/storage` — authenticated physical filesystem and object-store measurements.
- `GET /api/v1/peer/snapshots` — recovery point inventory without chunk payloads.
- `POST /api/v1/peer/snapshots/init` — create transfer session from `{sourceSiteId,snapshotAt,totalBytes,sha256,chunks:[{id,bytes}],signature}`; signature is HMAC-SHA-256 over the canonical manifest fields.
- `PUT /api/v1/peer/snapshots/{transferId}/chunks/{sha256}` — upload one binary chunk; idempotent by digest.
- `POST /api/v1/peer/snapshots/{transferId}/commit` — HMAC-authenticated commit; verify all chunks, reconstruct, validate the gzip payload and commit the manifest.
- `GET /api/v1/peer/snapshots/{snapshotId}/export` — encrypted peer-authenticated recovery export for Site A pull/restore.

### Independent administrator API

- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`.
- `GET /api/overview`, `GET /api/snapshots`, `GET /api/snapshots/{id}`.
- `POST /api/snapshots/{id}/restore` — stage selected collections in an isolated recovery workspace.
- `GET /api/restore-jobs`, `GET /api/restore-jobs/{id}/download`.
- `GET /api/settings`, `PUT /api/settings`, `POST /api/retention/run`.
- `GET /api/admins`, `POST /api/admins`, `GET /api/audit`, `GET /api/audit/verify`.

## 5. Site B storage model

`vault-state.json` stores snapshot metadata, transfer history, restore jobs, retention settings and hash-chained audit events. Payloads live outside the metadata file in `objects/<sha256>.mob`. Each object is `MOB1 || IV(12) || GCM_TAG(16) || CIPHERTEXT`. The 256-bit vault key is generated once in `.vault-key` with restrictive file permissions. Losing this key makes stored chunks unrecoverable; keep an offline protected copy.

Snapshot metadata includes: `id`, `sourceSiteId`, `createdAt`, `receivedAt`, `kind`, `parentSnapshotId`, `sourceGeneration`, `compressedBytes`, `logicalBytes`, `storedBytes`, `chunkCount`, `uniqueChunks`, `manifestDigest`, `verification`, `collections`, and chunk references.

## 6. Restore semantics

### Restore on Site B

Site B decrypts and verifies the complete chunk chain, decompresses and validates the source payload, then stages selected collections into a separate recovery workspace. It does not automatically execute the Site A application as a live production service. Operators can inspect the staged output and download the selected collection package.

### Restore back to Site A

Site A fetches the chosen Site B recovery point through its authenticated peer connection. An administrator selects collections, enters the exact confirmation phrase `RESTORE FROM SITE B`, and confirms the operation. Site A writes a pre-restore snapshot to its restore directory, validates the selected collection names, applies only selected non-security collections, flushes the store and audits the result. User accounts, sessions, settings, security metadata and audit-chain internals are intentionally excluded from this UI restore path.

## 7. Security boundaries

- Separate Site A and Site B admin identities; no shared password database or session cookies.
- Separate Site B peer token; token is stored encrypted at Site A and never returned to the browser.
- WireGuard peer keys are configured at OS/network level and must never be pasted into the MOAUM UI.
- HTTPS is mandatory for non-loopback peer URLs. Site B production startup requires a verified HTTPS reverse proxy flag.
- AES-256-GCM encryption at rest; SHA-256 chunk and full-snapshot verification.
- HttpOnly, SameSite=Strict session cookie; secure cookie in production; origin check for state-changing admin API requests.
- Login throttling, API rate limiting, content security policy, nosniff, no-referrer, request-size limits.
- Hash-chained audit records for account, retention, transfer and restore events.
- Site A peer identity can upload snapshots and read inventory; it cannot log into the Site B administration console or change Site B retention/users.

## 8. Capacity and monitoring

Site B uses Node `statfs` for total, used and available bytes. Object bytes and object-file counts are measured by walking the actual encrypted object repository. CPU count, host load average, OS uptime and memory usage are read from Node's OS metrics. No simulated throughput or invented time-series values are presented as real measurements.

## 9. Acceptance test coverage

- Site A baseline and all existing MOAUM tests remain green.
- Site B peer identity rejects missing/invalid token.
- Snapshot initialization validates source identity, manifest sizes and SHA-256 IDs.
- A repeated identical full payload can reuse all previously stored chunks and send zero missing chunk bytes; its logical backup type remains FULL in the current Site A connector.
- Encrypted objects decrypt and authenticate; tampering fails GCM validation.
- Snapshot manifest digest is checked after reconstruction.
- Inventory only exposes committed, verified snapshots.
- Site B restore stages selected collections and provides a recovery export.
- Site A selected restore creates a pre-restore safety copy and excludes protected identity/security collections.
- Physical capacity is measured; no logical storage targets are exposed.
- Site B retention preserves latest recovery point and all chunks referenced by retained snapshots.

## 10. Known commissioning requirements

This build's automated tests use localhost and temporary directories. Before production: deploy Site B to a separate failure domain, configure WireGuard and TLS, restrict firewall access to the VPN peer, copy the vault key to offline secure escrow, verify physical capacity, run a large-file transfer/resume drill, test restore against a staging Site A, define retention based on actual disk headroom, and run a ransomware/credential-compromise tabletop. Same-host deployment is not production DR.
