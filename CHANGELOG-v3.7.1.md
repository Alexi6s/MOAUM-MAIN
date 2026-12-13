# MOAUM v3.7.1 — Monitoring replication and report exports

## Corrected
- Site A now attaches the versioned `MOAUM-MONITORING-SNAPSHOT-1` telemetry contract to every off-site full snapshot when the monitoring provider is configured.
- Replication fails closed when the monitoring provider throws or returns an unsupported contract, preventing silent omission of monitoring telemetry.
- Added a separate bearer-authenticated Site A peer health endpoint for Site B heartbeat checks, with constant-time credential comparison.
- Backup creation and off-site replication now share the same monitoring snapshot provider to keep the captured domains and retention windows aligned.
- Network CSV export now honours the selected 1h, 6h or 24h reporting range.

## Added
- Self-contained HTML network monitoring report with receive/transmit throughput, packet-rate, cumulative error/drop charts, labelled axes, units, legends, timestamps, responsive layout, print/PDF support, and hover inspection.
- Embedded source dataset with direct JSON and CSV downloads; no external scripts, chart CDN, or internet connection is required to view the report.
- Bundled Site B Vault 2.0.1, which records monitoring availability and exposes archived telemetry inspection endpoints and record explorer improvements.

## Boundaries
- Host network telemetry remains dependent on OS interface counters being available to the running account.
- Router/firewall health remains based on configured probes; this release does not claim SNMPv3, NetFlow/sFlow or packet capture.
- Site A peer heartbeat is implemented using the separate `OFFSITE_RESTORE_TOKEN` / `SITE_A_RESTORE_TOKEN` credential. Site B-submitted restore-request intake and Site A approval/status synchronization remain unimplemented; Site A-initiated restore remains available.
- A same-host Site A/Site B installation is not independent off-site disaster recovery.

## Verification evidence

- Site A: 63 tests passed, 0 failed in the final full-suite run, including a real Site A → Site B process-level monitoring replication test.
- Site B 2.0.1: 10 tests passed, 0 failed.
- Runtime: Node.js 22.16.0 in the supplied Linux build environment.
- Windows PowerShell and production browser acceptance remain pending on the target machine.
