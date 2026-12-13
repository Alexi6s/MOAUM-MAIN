# MOAUM v3.7.1 — Build verification record

## Build identity

- Site A: MOAUM 3.7.1
- Bundled Site B: MOAUM Site B Vault 2.0.1
- Runtime used: Node.js 22.16.0
- Build environment: Linux container
- External runtime dependencies: none added

## Automated verification

| Suite / check | Result |
|---|---:|
| Site A complete test suite | 63 passed, 0 failed |
| Site B 2.0.1 complete test suite | 10 passed, 0 failed |
| Site A → Site B process-level replication with archived monitoring | Passed |
| Authenticated Site A peer-health endpoint | Passed |
| Network report API and HTML content test | Passed |
| Generated report inline JavaScript syntax | Passed |
| JavaScript source syntax scan | Passed |
| Package secret/data-file scan | No `.env`, key, live database or encrypted object files included |

## Important test coverage

- Site A constructs the monitoring snapshot using the same provider used by the backup engine.
- Off-site replication attaches the `MOAUM-MONITORING-SNAPSHOT-1` extension.
- Site B 2.0.1 receives the payload, verifies the chunk transfer, records monitoring availability, and returns archived monitoring data.
- The Network Intelligence HTML export contains local chart rendering, summary metrics, interface/device tables, and the embedded source dataset.
- Network report export supports the selected `1h`, `6h` and `24h` ranges. CSV remains available separately.
- Site A's Site B health endpoint requires a separate bearer credential and rejects unauthenticated requests.

## Verification limits

- Tests ran in the supplied Linux build environment, not on the user's Windows workstation.
- PowerShell setup scripts were not executed because PowerShell is unavailable in this build environment.
- Browser rendering, keyboard interaction, print/PDF output and Windows adapter-counter collection require acceptance on the target Windows machine.
- Production TLS, WireGuard, remote-host failure isolation and a full disaster-recovery drill have not been provisioned or verified.
- Site A sends full logical snapshots. Content-addressed chunk deduplication reduces repeated transfer bytes; logical incremental change-set generation is not enabled in this Site A connector.
- Site B-submitted restore-request approval/status APIs are not implemented by Site A v3.7.1. Site A-initiated restore from Site B remains available.

Passing automated tests is evidence for the tested source paths; it is not a claim that the package has been deployed or commissioned on the user's computer.
