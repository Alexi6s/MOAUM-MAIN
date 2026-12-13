# Build verification report — Site B 2.0.1

## Environment

- Runtime: Node.js 22.16.0
- Operating environment: supplied Linux build container
- Site B: 2.0.1
- External runtime dependencies for Site B: none

## Site B test command and result

Run from `MOAUM-SITE-B`:

```text
npm test
```

Latest verified result after the 2.0.1 changes: **10 passed, 0 failed**.

The integration test now explicitly verifies:

- Full and incremental recovery-point reconstruction.
- Staff collection listing with actual staff fields for an authorized ADMIN/OPERATOR.
- Staff record detail lookup using the stable record identifier.
- Denial of staff personal-record detail to a VIEWER account.
- Archived network interface counters and rates returned by the monitoring-data endpoint.
- Site A restore request submission and approval/status synchronization.
- Recovery staging, record indexing, and backup integrity checks.

The remaining Site B tests cover sequence and parent validation, interrupted transfer recovery, single-instance locking, retention-chain preservation, AES-256-GCM tamper detection and content-addressed chunk behavior.

## Site A integration baseline

The supplied release package previously reported **56 passed, 0 failed** for the Site A integration suite. That suite was not rerun as part of this Site B-only 2.0.1 patch; no Site A overlay source was changed in this patch.

## Verification boundaries

- Tests were executed against the extracted build-container source, not installed on the user's Windows computer.
- Windows PowerShell setup scripts were not executed in this environment.
- Browser automation was not run; therefore the UI changes have syntax and API integration coverage but no independent browser screenshot/interaction certification.
- No production TLS, WireGuard or separate-host deployment was provisioned.
- Network and database archive views can show only telemetry present in the corresponding Site A backup payload. They do not create missing device telemetry or turn a monitoring summary into raw network traffic capture.
- Staff personal data exposure is role-gated and audit logged, but institutional authorization and privacy compliance remain deployment responsibilities.
