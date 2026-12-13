# MOAUM v3.7.1 — Safe upgrade instructions

## Scope

This release updates Site A to v3.7.1 and bundles Site B Vault 2.0.1. It preserves the existing JSON store and uses Site B's schema 2 → schema 3 state migration. It does not require third-party npm dependencies.

## 1. Back up the current installation

1. Stop Site A and Site B cleanly.
2. Copy the complete current MOAUM project folder to a separate backup location.
3. Confirm that the backup contains the main `.env`, `data/` (or the directory configured by `DATA_DIR`), `site-b/.env`, Site B's data directory (or `SITE_B_DATA_DIR`), and all encrypted key files. Preserve `.offsite-key` and `.vault-key`; losing either key can make encrypted configuration or recovery objects unusable.
4. Do not upload `.env`, data directories, database files, encryption keys, or backup objects to a public repository.

## 2. Apply the source update

1. Extract the v3.7.1 ZIP into the existing project root, allowing source files to be overwritten.
2. Do not delete the existing `data/` directories or `.env` files. They are deliberately not included in this source package.
3. The existing Site B vault-state schema 2 is accepted and upgraded to schema 3 by Site B 2.0.1. The migration retains existing snapshots, audit records and object references. Keep the original full-folder backup until the upgrade is verified.

## 3. Provision the separate Site A heartbeat credential

Open PowerShell in the project root and run:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\scripts\setup-offsite.ps1
```

The script:
- Preserves a valid existing `SITE_B_PEER_TOKEN` and Site B administrator password.
- Preserves a valid existing `OFFSITE_RESTORE_TOKEN`; otherwise it generates a new 48-byte random token.
- Writes the same separate health-channel credential as `OFFSITE_RESTORE_TOKEN` in Site A `.env` and `SITE_A_RESTORE_TOKEN` in Site B `.env`.
- Does not print the health-channel token.

If the main or Site B `.env` contains other custom settings, review them after the script. Do not paste secrets into chat or source files.

## 4. Verify the source on Windows

Use Node.js 22 or later. For a new production installation, prefer the current Node.js 26 LTS line; the supplied build was tested with Node.js 22.16.0. From the project root:

```powershell
node --version
npm test
Push-Location .\site-b
npm test
Pop-Location
```

The supplied build was tested with Node.js 22.16.0 in a Linux build environment. Windows PowerShell and browser acceptance must still be completed on the target computer.

## 5. Start and verify

Start Site B in one PowerShell window:

```powershell
Set-Location .\site-b
npm start
```

Start Site A in another PowerShell window:

```powershell
Set-Location C:\MOAUM\MOAUM-v3.7.0
npm start
```

Replace the example path with the actual project root.

Verify:

- Site A: `http://127.0.0.1:3000/healthz`
- Site B: `http://127.0.0.1:3100/healthz`
- Site B authenticated Site A heartbeat changes to `CONNECTED` after its configured heartbeat check.
- Site A Administration → Off-Site Connection still shows the saved Site B peer connection. If the saved connection is absent, reconnect using the existing Site B peer token from Site B `.env`.
- Select **Replicate now** in Site A.
- In Site B, inspect the latest recovery point. Its monitoring summary should show `available: true` and include the `network` domain when host network history is present.

## 6. Network monitoring chart report

In Site A → Network Intelligence:

- Select `1h`, `6h` or `24h`.
- Select **Export charts & report** to download a self-contained HTML report.
- Open the HTML file in a browser. It includes throughput, packet-rate, and interface error/drop charts; summary metrics; interface and device tables; hover inspection; and the complete embedded JSON dataset.
- The report can export its dataset as CSV or JSON and can be printed or saved as PDF.
- **Export CSV** remains available as a separate raw-data export.

The report is generated from captured telemetry. If Windows does not expose interface counters to the process, the report will show unavailable counters rather than fabricated values.

## 7. Explicit limitations

- Site A currently sends full logical snapshots. SHA-256 chunk deduplication avoids retransmitting unchanged chunks, but this is not a logical incremental change-set producer.
- Site B-submitted restore requests requiring Site A administrator approval/status synchronization are not yet implemented in Site A v3.7.1. Site A-initiated restore from Site B remains available.
- A same-host Site A/Site B deployment is not independent off-site disaster recovery.
- Production deployment still requires a separate Site B failure domain, HTTPS/TLS, network isolation/VPN, key custody, Windows acceptance and a controlled recovery drill.
