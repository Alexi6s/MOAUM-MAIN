# MOAUM v3.5.0 verification record

## Automated tests executed

| Suite | Result |
|---|---:|
| Site A main platform (`npm test`) | 49 passed, 0 failed, 0 skipped |
| Site B vault (`cd site-b; npm test`) | 4 passed, 0 failed, 0 skipped |
| Site A ↔ Site B localhost end-to-end | Included in Site B suite; passed |

## Verified behaviors

- Existing Site A platform, backup, monitoring, security and university workflow regression tests pass.
- Virtual storage target model removed; storage tests now require measured physical capacity.
- Site A peer credentials are encrypted at rest and never returned to the browser.
- Site A sends gzip-compressed snapshots through signed, resumable SHA-256 chunk negotiation.
- Site B receives only missing chunks, encrypts objects with AES-256-GCM and verifies chunk and full-snapshot digests.
- Site B inventory exposes only committed and verified recovery points.
- Site B can stage selected collections in a separate restore workspace.
- Site A can retrieve a Site B snapshot, save a pre-restore safety snapshot and restore selected collections after explicit confirmation.
- Site B administrator authentication, independent account creation, role restrictions, retention policy and audit-chain verification were exercised.
- Site A and Site B both report real filesystem capacity via `statfs`; Site B reports real object repository usage.

## Not represented as tested

- A real WireGuard tunnel was not provisioned by the automated tests.
- Production HTTPS reverse proxy configuration, certificate lifecycle and public firewall posture require host commissioning.
- A same-host deployment is not an independent disaster-recovery failure domain.
- Large-scale throughput, multi-gigabyte transfer behavior and production storage endurance were not load-tested.
- The local runtime test does not prove the user's Windows host has a specific filesystem capacity; the UI will measure the actual volume at runtime.
