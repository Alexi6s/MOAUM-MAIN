# MOAUM v3.6.0 — Unified Site A + Site B

This distribution places the primary MOAUM application and the independent Site B recovery vault in one project folder and one ZIP package. It includes one setup command, one start command, one stop command, central logs, and reciprocal navigation from Site B back to the main MOAUM website.

## Architecture

- Site A: `http://127.0.0.1:3000` — primary MOAUM application.
- Site B: `http://127.0.0.1:3100` — independent recovery vault.
- Site B dashboard now includes **Open Main MOAUM**.
- Site A and Site B retain separate services, data directories, administrator accounts, and authentication sessions. This is intentional isolation, not duplicated packaging.
- Both services are started and stopped through the root scripts.

## Fresh installation

1. Extract this ZIP to a permanent folder, for example `C:\MOAUM\MOAUM-v3.6.0-UNIFIED-OFFSITE`.
2. Open PowerShell in that folder.
3. Run `Set-ExecutionPolicy -Scope Process Bypass`.
4. Run `.\SETUP-MOAUM.ps1`. This prepares the root Site A `.env` and `site-b\.env`, preserves existing values, and prints the Site B peer token for the Site A connection screen.
5. Run `.\START-MOAUM.ps1`. This starts both Node services, writes logs under `logs\`, and opens both dashboards.
6. In Site A, open Administration → Off-Site connection. Use Site B URL `http://127.0.0.1:3100`, Site ID `MOAUM-SITE-B`, and the peer token printed by setup. Test, save and connect, then select Replicate Now.

## Consolidate your two existing installations

Do not delete either old folder. First stop both running applications (press Ctrl+C in each existing PowerShell window). Extract this unified ZIP into a **new** folder. Open PowerShell in the new folder and run:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\IMPORT-EXISTING-MOAUM.ps1
```

The importer detects the usual Downloads locations from your current installation or prompts for them. It copies:

- Site A `.env` and complete data directory, including the main database, backup repositories, restore data, and encrypted Site B peer credential/key files.
- Site B `.env` and complete vault data directory, including the vault encryption key, administrator registry, snapshot inventory, and encrypted objects.

It refuses to overwrite non-empty destination data directories and leaves both original installations untouched. After import, run `.\SETUP-MOAUM.ps1` and then `.\START-MOAUM.ps1`. Your existing Site A and Site B administrator accounts remain separate and should continue to work. The imported Site B peer token is printed by setup so you can configure or verify Site A's connection.

## Operations

- Start both: `.\START-MOAUM.ps1`
- Stop both: `.\STOP-MOAUM.ps1`
- Logs: `logs\site-a.log`, `logs\site-b.log`, `logs\site-a-error.log`, `logs\site-b-error.log`
- Site A configuration: root `.env`
- Site B configuration: `site-b\.env`

## Security and deployment boundary

The Site B peer token is a secret. Do not share it in screenshots or messages. Site B administrator credentials remain independent from Site A. Do not expose the local HTTP endpoints to a public network. For a real off-site deployment, move Site B to a separate physical/virtual host and failure domain, configure WireGuard and HTTPS, then set `SITE_A_URL` to the externally reachable HTTPS Site A URL. Localhost testing on one PC is integration testing, not independent disaster recovery.

## Requirements

- Windows PowerShell 5.1 or later.
- Node.js 20 or later.
- No additional npm runtime dependencies are required by either application.
