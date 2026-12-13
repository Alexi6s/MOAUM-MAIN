# Commissioning and recovery runbook

## First commissioning

1. Verify Site A v3.6.1 is running and tested.
2. Apply the Site A integration overlay with its hash-checked PowerShell script.
3. Set Site A `OFFSITE_RESTORE_TOKEN` equal to Site B `SITE_A_RESTORE_TOKEN`.
4. Restart Site A.
5. Run Site B `setup-site-b.ps1` and store generated credentials securely.
6. Start Site B and authenticate to `http://127.0.0.1:3100`.
7. Configure Site B's peer URL and `SITE_B_PEER_TOKEN` in Site A Administration → Off-Site Connection.
8. Test the connection and run the first full replication.
9. Confirm Site B shows a verified full recovery point and `Site A Connection: CONNECTED`.
10. Wait for or trigger an incremental replication and verify its parent and sequence.
11. Search a known record in Records Explorer and verify it is read-only and historical.
12. Submit a controlled test restore request for a non-critical collection and approve it on Site A only in a test environment.

## Normal monitoring

- Site B probes authenticated Site A health every 30 seconds.
- Three consecutive failed checks produce `UNREACHABLE`.
- Invalid Site A restore/monitor credential produces `AUTHENTICATION_FAILED`.
- Review `Live Monitoring`, `Alerts & Incidents`, replication queue, latest recovery-point age and integrity status.
- Run recovery validation after a new full baseline or a significant platform upgrade.

## Site A unavailable

1. Site B remains independently accessible if its host is healthy.
2. Do not delete Site A's lock file while a Site A process may still be using it.
3. Browse verified records and stage a Site B recovery workspace.
4. Confirm the full/incremental chain is intact and the manifest digest verifies.
5. Site B's normal restore request cannot be applied while Site A is offline.
6. Use the Emergency Recovery runbook to fence the old Site A host, provision a clean host and perform controlled recovery.

## Site A restoration request

1. Site B operator chooses a recovery point and exact collection scope.
2. Provide a reason and submit.
3. Site A administrator reviews the request in Administration → Off-Site Connection.
4. Reject if the request, reason, digest or scope is not trusted.
5. Before approving, confirm the recovery point and collection scope. Approval applies the exact scope after a safety snapshot.
6. Verify the Site A records and audit logs.
7. Synchronize the final status in Site B Restore Requests.

## Site B restart

- Stop with Ctrl+C in the owning terminal.
- Restart with `npm start`.
- The Site B lock is released on normal shutdown; a stale lock is reclaimed only when its PID is no longer alive.
- In-progress transfer sessions are rehydrated from the persisted transfer manifest and encrypted chunk repository.
- Sessions are process-memory only and users must sign in again after restart.

## Emergency recovery / split-brain prevention

Never promote Site B data to a live Site A while the original Site A may still accept writes. Fence the original host first. Automated break-glass promotion and external witness signing are not part of this release; follow the manual controlled procedure documented in `Emergency Recovery` in the UI.
