# MOAUM v3.4.0 — main-site upgrade instructions

This archive contains the upgraded primary MOAUM application. It intentionally excludes `.env`, runtime `data/`, administrator passwords, backup keys, Site B credentials, runtime database contents.

## Upgrade the existing v3.3.0 installation (recommended)

Run this in Windows PowerShell. It extracts the new application into a separate folder and copies the existing `.env` and `data` directory forward without placing either inside the release archive.

```powershell
$zip = "$HOME\Downloads\MOAUM-v3.4.0-DATA-SCIENCE-OBSERVABILITY-UPGRADE.zip"
$old = "$HOME\Downloads\MOAUM-v3.3.0"
$new = "$HOME\Downloads\MOAUM-v3.4.0"

if (!(Test-Path -LiteralPath $zip)) { throw "Release ZIP not found: $zip. Download the archive from ChatGPT into your Downloads folder first." }
if (!(Test-Path -LiteralPath "$old\.env")) { throw "Existing .env not found in $old" }
if (!(Test-Path -LiteralPath "$old\data")) { throw "Existing data directory not found in $old" }

Expand-Archive -LiteralPath $zip -DestinationPath $new -Force
Copy-Item -LiteralPath "$old\.env" -Destination "$new\.env" -Force
if (Test-Path -LiteralPath "$new\data") { Remove-Item -LiteralPath "$new\data" -Recurse -Force }
Copy-Item -LiteralPath "$old\data" -Destination "$new\data" -Recurse -Force
Set-Location $new
notepad .env
```

In the existing `.env`, change `SAMPLE_INTERVAL_SEC=30` to `SAMPLE_INTERVAL_SEC=10` if that old setting is present. Keep the existing `ADMIN_PASSWORD`, `BACKUP_ENCRYPTION_KEY`, `DATA_DIR`, `OFFSITE_BACKUP_DIR` and other deployment settings unchanged unless you deliberately intend to change them.

Then run:

```powershell
node --version   # Node.js 20 or newer
npm test
npm start
```

Open `http://localhost:3000`. Sign in using the existing administrator account. The migration preserves administrator-defined backup intervals. Existing baseline two-minute policies remain unchanged. Do not delete the old project until the new installation is validated.

## Fresh installation

```powershell
$dir = "$HOME\Downloads\MOAUM-v3.4.0"
Expand-Archive -LiteralPath "$HOME\Downloads\MOAUM-v3.4.0-DATA-SCIENCE-OBSERVABILITY-UPGRADE.zip" -DestinationPath $dir -Force
Set-Location $dir
Copy-Item .env.example .env
notepad .env
```

Set a strong `ADMIN_PASSWORD` and a separate `BACKUP_ENCRYPTION_KEY`. Keep `HOST=127.0.0.1` for local-only operation. Then run `npm test` and `npm start`.

## Off-Site peer

Administration → Connect to Off-Site accepts the Site B base URL, expected Site ID and peer credential. The Site B service must implement the contract in `docs/INFRASTRUCTURE-UPGRADE-v3.4.0.md`. The credential is encrypted under `data/`; restrict the directory with NTFS ACLs. Non-loopback peers require HTTPS. The connection will remain unverified if Site B does not implement the identity API.

## Important operational boundaries

- Legacy logical storage targets have been removed; only measured physical capacity is displayed.
- The physical storage figure is the actual filesystem hosting `DATA_DIR` only.
- No replication, automatic failover, fencing, mTLS, SNMPv3, NetFlow/IPFIX/sFlow or packet loss/jitter measurement is implied by this main-site upgrade.
- Any non-loopback deployment requires TLS termination, secure cookies, firewall restrictions, correct trusted-proxy settings and a security review.

## v3.4.0 monitoring and backup changes

- Infrastructure Monitoring is one page combining host network counters and all registered monitored assets. It does not use packet capture, Wireshark, TShark or dumpcap.
- Asset checks default to every 10 seconds. If your existing `.env` contains `SAMPLE_INTERVAL_SEC=30`, change it to `SAMPLE_INTERVAL_SEC=10` and restart MOAUM. Remote assets with only an IP address/hostname use ICMP; firewalls that block ICMP require a configured HTTP or TCP service check.
- New baseline backup policies run every 2 minutes. Existing untouched v3.2 baseline policies migrate to 2 minutes; administrator-customized intervals are retained. Change a policy to 60 minutes for hourly scheduled backups. **Back Up Now** remains an immediate manual backup.
- Two-minute full backups can use significant disk space. Review source sizes, retention days and repository capacity before enabling backup on very large assets. The scheduler limits concurrent backup starts.
- Backup & Storage displays logical targets separately from measured physical capacity and actual repository backup bytes. A same-host mirror is not represented as remote Site B storage.
- Administration now provides editable Site ID, peer URL and credential fields with Test, Save & Connect and Disconnect actions. The independent Site B application must implement the documented `/api/v1/peer/identity` and `/api/v1/peer/storage` contract before the connection can be verified.

- The monitoring page contains exactly four fixed line charts: MOAUM website request rate, host network RX/TX, registered-asset CPU/memory/disk utilization, and the measured MOAUM database file-size trend. The time range can be changed to 1h, 6h, 24h or 7d. Axis scaling is adaptive so low request rates and bandwidth peaks remain visible.
- Registered assets are grouped automatically into Network & Internet, Databases, Websites & APIs, Compute & Applications and Storage. A newly created monitored asset is probed immediately and appears in its group on the next dashboard refresh.
- Request rate counts ordinary website documents and application API requests. Internal monitoring/intelligence polling and health endpoints are excluded so the dashboard does not inflate its own request-rate graph. Current rate uses a rolling 60-second window; historical points are time-bucket averages.
- The MOAUM JSON database is measured by file size, modification time, record count and collection count; file-size history is sampled on the asset-monitoring cycle. External database assets display measured health-probe latency. SQL query throughput, locks, connection pools and database CPU/memory require a database-specific exporter or agent and are not inferred from TCP checks.
- Backup & Storage displays website-request and host-network charts. Full-platform encrypted backups include request history, database footprint history, host network samples and up to 24 hours of registered-asset telemetry. This applies to scheduled and manual full-platform/selected-record backups. Asset-specific PATH backups remain limited to their configured directory.
