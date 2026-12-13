# MOAUM v3.4.0 — Infrastructure Monitoring & Backup Automation

## Changed
- Consolidated Real-Time Monitoring and Network Monitoring Centre into one Infrastructure Monitoring view.
- Replaced packet-capture workflows with operating-system interface counters and automatic health checks for registered assets.
- Added 10-second default registered-asset monitoring, including ICMP reachability for records with an IP address or hostname and no configured HTTP/TCP check.
- Kept remote CPU, memory and disk telemetry unknown unless a supported source supplies it.
- Added real backup repository byte totals to Backup & Storage, separating Site A primary backups, same-host mirror copies, authenticated Site B reports and measured filesystem capacity.
- Set baseline backup policies to two-minute automatic scheduling, added one-minute policy granularity, and added an administrator fallback interval for assets without an active policy.
- Preserved the immediate Back Up Now workflow and enabled hourly scheduled policies by setting a policy frequency to 60 minutes.
- Added editable Site B Site ID, peer URL and credential inputs and wired Test, Save & Connect and Disconnect actions.
- Added a v3.2-to-v3.4 migration that adjusts only baseline policy frequencies and preserves other custom frequencies.

## Operational notes
- ICMP may be blocked. Configure an HTTP or TCP service check for assets that do not answer ping.
- Two-minute full backups can consume substantial storage. Configure retention and policy frequencies for actual source sizes.
- Site B remains unknown until the separate peer implements the authenticated MOAUM v1 identity and storage contract.
- Legacy logical capacity targets were later removed in v3.5.0; physical capacity is now measured.
