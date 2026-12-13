# MOAUM v3.6.1 Upgrade Instructions

This release upgrades the existing MOAUM v3.6.0 unified Site A/Site B project. It preserves the existing UI, account store, configuration and runtime data.

## Before upgrading

1. Stop MOAUM using the existing `STOP-MOAUM.ps1` or your normal service manager.
2. Make a separate copy of the current project folder.
3. Preserve the existing `.env`, `data/`, backup repository directories, off-site repository directories, encryption key files and Site B peer configuration. Do not replace them with files from this source release.
4. Confirm that the current backup encryption key and off-site repository paths are known before changing folders.

## Install

1. Extract the v3.6.1 release ZIP to a new folder.
2. Copy the existing `.env` into the new folder.
3. Copy the existing `data/` directory into the new folder, preserving permissions where supported.
4. Keep backup and off-site repositories at their existing configured paths. Do not merge or overwrite repository contents.
5. From PowerShell, run:

```powershell
Set-Location "<new MOAUM folder>"
node --version
npm test
```

Node.js 20 or newer is required. This project has no runtime npm dependencies to install.

6. Start MOAUM with the existing `START-MOAUM.ps1` script.
7. Sign in and verify these three pages:
   - Infrastructure Monitoring: application, API, compute, storage and infrastructure graphs.
   - Network Intelligence: interfaces, throughput, packet rates, routers and firewalls only.
   - Database & Backup Recovery: database footprint, database assets, backup jobs and recovery.
8. Run a manual full-platform backup and verify that the job is labelled `FULL PLATFORM`, includes a monitoring snapshot and has a copy in the configured off-site repository.
9. Open the backup job, inspect its monitoring charts and export the monitoring CSV.
10. Verify an isolated full archive restore. Confirm that the live database remains unchanged.

## Important boundaries

- A same-host off-site mirror is not a separate failure domain. The repository UI distinguishes repository placement from authenticated Site B reporting.
- Site B peer snapshot replication remains a separate operation from a backup job's `repo-offsite` copy. Do not interpret a local repository copy as proof that Site B received the backup archive.
- External database query rate, active connections, locks, buffer/cache and pool metrics require a database exporter/agent. TCP probes only establish reachability and connection latency.
- Network interface counters depend on host operating-system support. Router/firewall monitoring depends on configured probes; SNMP/flow telemetry is not implied.
- No `.env`, live `data/`, credentials, encryption keys or repository data are included in the source release ZIP.
