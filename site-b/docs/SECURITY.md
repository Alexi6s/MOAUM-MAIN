# Security and key custody

## Secrets and keys

- `SITE_B_PEER_TOKEN`: authenticates Site A replication to Site B.
- `SITE_A_RESTORE_TOKEN` / Site A `OFFSITE_RESTORE_TOKEN`: separate credential authenticating Site B monitor and restore requests to Site A.
- Site B `.vault-key`: protects AES-256-GCM object chunks and encrypted record indexes.
- Site A `data/.offsite-key`: protects the encrypted Site B peer configuration and Site A's encrypted incremental baseline.
- Site B administrator password: stored as a salted scrypt hash in `data/admins.json`; never store it in the browser or source.

Keep these values in a password manager and maintain an encrypted offline recovery copy of the key material. Loss of the Site B vault key makes encrypted objects unreadable. Do not place keys in the same directory as public downloads or source control.

## Data handling

- New backup payloads are sanitized on Site A before serialization.
- Site B rejects new backup payloads containing prohibited authentication credential fields.
- Legacy v1.1 full snapshots are sanitized during materialization.
- Encrypted object files use AES-256-GCM; object identity is authenticated.
- Manifests and chunks are checked with SHA-256 and HMAC.
- Record search indexes are encrypted at rest and omit or redact sensitive personal fields.
- Session cookies are HttpOnly and SameSite=Strict; production cookies are Secure.
- Site B sessions are memory-resident and are invalidated when the process restarts.
- Mutating browser requests require same-origin validation; API rate limiting and security headers are enabled.
- A single-instance lock prevents two Site B processes from writing to the same data directory.

## Network controls

Local commissioning binds Site B to `127.0.0.1`. Remote production requires:

1. Site B behind a trusted HTTPS reverse proxy.
2. `NODE_ENV=production` and `OFFSITE_HTTPS_TERMINATED=true` only after the proxy is validated.
3. `OFFSITE_TRUSTED_PROXY_IP` set to the actual reverse-proxy source address.
4. The proxy overwrites `X-Forwarded-Proto: https`; direct untrusted remote requests are rejected.
5. Firewall rules restrict the peer API to the Site A VPN address.
6. Site A uses an `https://` Site B URL for non-loopback deployments.
7. Prefer WireGuard or an equivalent authenticated private network between separate hosts.

## Restoration controls

- Site B cannot normally write directly to Site A's operational database.
- Site A approves the exact recovery point, digest and collection scope.
- Protected user identity, sessions, credentials and system configuration are excluded from ordinary restore.
- Site A creates a pre-restore safety snapshot and rolls back if applying the selected data fails.
- Site A and Site B record separate audit events.

## Operational cautions

The local same-computer topology does not protect against host compromise, ransomware, theft or destructive disk failure. Keep independent copies of keys and backups, and move Site B to a separately administered host for real off-site protection.


## Historical staff data access (2.0.1)

Staff collection personal/contact fields are available only to authenticated ADMIN and OPERATOR roles. VIEWER and AUDITOR roles are denied access to staff personal-record detail. Credential, password, session, token, private-key and secret fields are always excluded. Staff-record and archived-monitoring reads are written to the audit chain. Deployers must still apply institutional authorization, privacy, retention and lawful-processing policies before loading production staff records into the vault.


## Historical staff data access (2.0.1)

Staff collection personal/contact fields are available only to authenticated ADMIN and OPERATOR roles. VIEWER and AUDITOR roles are denied access to staff personal-record detail. Credential, password, session, token, private-key and secret fields are always excluded. Staff-record and archived-monitoring reads are written to the audit chain. Deployers must still apply institutional authorization, privacy, retention and lawful-processing policies before loading production staff records into the vault.
