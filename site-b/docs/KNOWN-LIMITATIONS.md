# Known limitations and production gates

1. **Same host is not off-site resilience.** A single computer failure or compromise can affect Site A and Site B. A separate secured host and failure domain are required for genuine off-site protection.
2. **Metadata database.** Site B uses its own versioned JSON metadata store plus encrypted object files. PostgreSQL and Docker were not available in the build environment. A PostgreSQL-backed production migration has not been implemented or tested.
3. **Windows acceptance.** The project was built and tested in the supplied Linux container under Node.js 22.16.0. The PowerShell commissioning scripts were authored for Windows but not executed on the user's Windows PC.
4. **Browser acceptance.** Chromium was available, but the execution environment blocked navigation to its own loopback server with an organization policy page. UI JavaScript syntax and API integration were tested; full browser interaction and accessibility acceptance remain pending on the user's machine.
5. **Production TLS.** The app requires a verified HTTPS reverse proxy for production and enforces a trusted proxy source. No public certificate, proxy, DNS or firewall deployment was provisioned or tested.
6. **mTLS.** Application peer authentication uses separate bearer credentials and signed manifests. Mutual TLS is not configured by this package; deploy WireGuard/private networking and a reverse proxy with appropriate client-certificate policy for production.
7. **Emergency recovery.** A manual emergency runbook is included. Automated break-glass promotion, independent witness signatures, external fencing and split-brain prevention automation are not implemented.
8. **RTO.** Recovery validation measures materialization/indexing time; it is not a full end-to-end production RTO measurement. A controlled recovery drill on a separate host is required to establish actual RTO.
9. **Monitoring coverage.** Site B's own process/host metrics and authenticated Site A reachability are measured. Site B does not yet independently poll every Site A database, network interface, storage device or certificate subsystem. The monitoring history supplied by Site A is included in the backup package where available.
10. **Storage limits.** A single transfer is capped at 512 MiB compressed. Larger backups require chunked manifest transfer across multiple logical segments or a separately engineered large-object transport.
11. **Data model mapping.** Site B indexes approved top-level collections from the actual Site A snapshot. New Site A modules/collections will be included in the backup automatically, but the record explorer's collection/field policies should be reviewed after schema changes.
12. **Restore dependencies.** Site A protects identity and system collections and applies exact collection scope. Complex cross-collection business dependency validation is not yet a complete domain-specific restore planner.

These are explicit gates, not claims of completed capabilities.

13. **Site A restore-request approval API.** The Site A v3.7.1 package now exposes the authenticated peer-health endpoint used by Site B heartbeat monitoring. It does not yet implement Site B-submitted restore-request intake, administrator approval/rejection, or status synchronization endpoints. Site A administrators can still use the existing Site A-initiated off-site restore workflow; do not treat Site B request-based restore as commissioned.
