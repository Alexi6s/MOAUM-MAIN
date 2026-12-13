# MOAUM v3.6.0 — Unified Off-Site Distribution

- Consolidated Site A and the independent Site B recovery vault into one distributable project folder.
- Added a single setup wrapper and one-command dual-service launcher/stopper.
- Added centralized service logs and safe PID-aware shutdown.
- Added Site B → Main MOAUM navigation using the configurable `SITE_A_URL`.
- Added a guarded import script for existing standalone Site B `.env` and vault data.
- Preserved separate Site A/Site B processes, data stores, and administrator authentication boundaries.
