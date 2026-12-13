# MOAUM v3.4.0 — Main-site infrastructure monitoring and backup upgrade

## Scope
This is an additive upgrade to the primary MOAUM application. The independent MOAUM OFF-SITE deployment remains a separate system. Existing school portal, monitoring, backup, recovery, incident, audit, RBAC and theme behavior are retained.

## Storage model
- Logical target: legacy virtual storage target for Site A + legacy virtual storage target for Site B = combined legacy virtual storage target combined.
- Physical capacity: measured only for the filesystem containing `DATA_DIR` using Node `statfs`.
- Site B values: unavailable until the authenticated peer returns storage metadata.
- Off-site replication status, queue depth and recovery-point count are unknown unless the peer returns them. A local off-site backup directory is not evidence of a remote site.

## Network telemetry
- Linux counters: `/proc/net/dev`.
- Windows counters: `Get-NetAdapterStatistics` via a fixed PowerShell command, invoked without a shell.
- Host interface sampling: configurable `NETWORK_SAMPLE_INTERVAL_MS`, default 5,000 ms. Registered asset checks default to 10 seconds (`SAMPLE_INTERVAL_SEC`) and can use configured HTTP/TCP probes or automatic ICMP reachability against the registered hostname/IP.
- Retention: bounded 4,320-sample rolling history in `data/network-metrics.json`.
- The following are not implemented by this main-site package: protocol dissection, TCP stream follow, packet loss/jitter/RTT measurement, SNMPv3 polling, NetFlow/IPFIX/sFlow ingestion, syslog collection, topology discovery and switch/router configuration management. They must be integrated through dedicated collectors and verified before being represented as live.

## Unified monitoring and automated backups
The primary navigation exposes one Infrastructure Monitoring panel for host network counters and registered-asset health. The asset monitor checks enabled records every 10 seconds by default. Assets with HTTP/TCP checks use those checks; assets with only a registered IP/hostname use ICMP reachability. ICMP may be blocked by network policy; configure a service-specific HTTP/TCP check for those hosts. Remote CPU, memory and disk telemetry is only displayed when a supported source supplies it.

Fresh installations receive two-minute encrypted backup policies. Existing untouched v3.2 baseline policies are migrated to two minutes; administrator-customized policy intervals are preserved. Each policy remains configurable, including a 60-minute hourly schedule. Assets without an active assigned policy use the administrator-configured fallback interval. The Back Up Now control triggers an immediate manual backup. The scheduler checks for due work every 10 seconds and caps concurrent starts. Frequent full backups can consume substantial disk capacity; administrators must configure retention and policy intervals for the actual workload.

Backup & Storage distinguishes the legacy logical capacity targets from measured filesystem capacity. Repository bytes are measured from files actually present in each backup repository; same-host mirrors are explicitly not counted as remote Site B storage.

## Site B peer contract
Main-site `POST /api/v1/offsite/connection` tests and saves a credential only after a successful identity handshake. It expects:

`GET /api/v1/peer/identity` authenticated with `Authorization: Bearer <peer-token>` and a JSON object with `siteId`, `role: OFFSITE`, `apiVersion: v1`, and `capabilities`.

`GET /api/v1/peer/storage` returns aggregate metadata only. It must not return user, student, parent, staff, session, backup-content, private-key or secret data.

Non-loopback URLs require HTTPS. Redirects are rejected. The credential is encrypted using AES-256-GCM; key and ciphertext files are stored in `DATA_DIR` with restrictive permissions. On Windows, administrators must apply an explicit restrictive NTFS ACL to the data directory. The UI receives only masked credential metadata.

This contract is not yet proof of integration with the separate OFF-SITE build. The connector stays disconnected/unverified until Site B implements and passes the handshake. It does not implement replication, failover, mTLS, fencing or leadership leases.

## Operations Copilot
Eight read-only specialist roles aggregate existing measurements and state. The shipped mode is deterministic rules, not an LLM. It does not perform autonomous actions. Local-model integration through `OMNI_AI_BASE_URL` is intentionally not activated until a reviewed API contract and data-minimization policy exist.

## Security and operations
- Keep `.env`, `data/`, `.backup.key`, `.offsite-key`, peer ciphertext and operational data files out of source control and shared archives.
- Rotate administrator and peer credentials after commissioning.
- Keep `HOST=127.0.0.1` for local use. Any non-loopback deployment requires a TLS reverse proxy, trusted proxy configuration, secure cookies, firewall restrictions and a security review.
- The uploaded project archive's local `.env` is not shipped in the upgraded ZIP. Configure from `.env.example`.

## Verification boundary
Passing unit tests does not validate host-specific Windows interface counter permissions, ICMP reachability through local firewalls, external Site B compatibility, SNMP/flow integrations, production TLS termination, or physical capacity commissioning. These require commissioning tests on the actual deployment hardware and Site B environment.
