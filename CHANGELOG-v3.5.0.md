# MOAUM v3.5.0 — Independent Off-Site Recovery

## Site A integration
- Preserved the existing MOAUM v3.4 application shell, navigation, pages, authentication and workflows.
- Added a five-minute Site A → Site B replication worker and a manual Replicate Now action.
- Added resumable chunk-transfer negotiation. Site B requests only missing SHA-256-addressed chunks; unchanged chunks are not retransmitted.
- Added a Site B recovery-point inventory and an administrator-controlled selected-collection restore workflow back into Site A.
- Site A creates a protected pre-restore safety snapshot before applying selected collections.
- Existing Site A local backup schedules and AES-256-GCM backup engine remain intact.

## Independent Site B application
- Added a separate Site B web application, process, port, data directory, admin registry and login boundary.
- Added live filesystem capacity reporting; all virtual/logical storage targets have been removed.
- Added encrypted object storage (AES-256-GCM), SHA-256 chunk validation, full baseline + incremental deduplicated chunk transfers, inventory, restore workspace, retention, audit and monitoring.
- Added Site B recovery exports for controlled import into Site A.
- Added independent account provisioning and retention administration.

## Security and operational notes
- Site B peer API requires a separate bearer credential. Site A stores its peer credential encrypted at rest.
- Remote operation requires WireGuard connectivity and HTTPS/TLS. Local same-host development uses loopback HTTP only.
- Same-host Site A/Site B deployment is a development and integration topology, not independent disaster-recovery protection. Move Site B to a separate host and failure domain for production DR.
- Site B encryption key is stored separately from encrypted objects. Back up the key offline and test recovery before relying on the vault.
