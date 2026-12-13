# MOAUM v3.5.0 — Windows installation and commissioning

## 1. Prepare the new project

Stop the previous MOAUM server before using port 3000. Extract `MOAUM-v3.5.0-OFFSITE-RECOVERY-UPGRADE.zip` into a new folder, then open PowerShell in that folder.

```powershell
Set-ExecutionPolicy -Scope Process Bypass
if (!(Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Review the Site A settings. Set a strong `ADMIN_PASSWORD` before the first start if you want a known initial administrator password. Infrastructure demo fixtures are never seeded. Set `SEED_SCHOOL_DEMO_DATA=true` only if you want the separate school-portal demonstration dataset on a genuinely new data directory.

If you are upgrading an existing MOAUM installation and need to preserve its current users and records, stop the old server and take a full copy of its `data` directory before migrating it. Copy that data directory into the new project only after taking the backup. Keep the new `.env` and verify all paths and keys; do not overwrite the new configuration blindly. If you want a clean installation, do not copy the old `data` directory.

## 2. Generate Site B credentials

Run this from the project root:

```powershell
.\scripts\setup-offsite.ps1
```

The script:
- Ensures the main `.env` exists, creating it from `.env.example` only when absent.
- Creates `site-b/.env` from `site-b/.env.example` if needed.
- Generates a strong independent Site B peer token and Site B administrator password if placeholders are still present.
- Preserves an existing main `.env` and existing Site B credentials.
- Prints newly generated secrets once. Store them securely.

## 3. Start Site B

Open PowerShell window 1:

```powershell
cd .\site-b
npm start
```

Site B listens on `http://127.0.0.1:3100` for local same-host development.

## 4. Start Site A

Open PowerShell window 2 in the project root:

```powershell
npm start
```

Site A listens on `http://127.0.0.1:3000` by default.

## 5. Connect the sites

1. Sign in to Site A using the Site A administrator credentials in the main `.env` (or the one-time password printed by Site A on first boot if `ADMIN_PASSWORD` was left empty).
2. Open **Administration → Off-Site connection**.
3. Enter Site ID `MOAUM-SITE-B`.
4. Enter peer URL `http://127.0.0.1:3100`.
5. Paste `SITE_B_PEER_TOKEN` from `site-b/.env`.
6. Select **Test connection**, then **Save & Connect**.
7. Select **Replicate now**. The first received recovery point is `FULL`.
8. Sign in to Site B at `http://127.0.0.1:3100` using the independent Site B administrator email/password from `site-b/.env`.
9. Confirm the received snapshot appears under **Received Backups** and that Site B's physical storage values match the live filesystem measurement.

After connection, Site A automatically replicates every five minutes. The Backup & Storage page and Administration page both provide a manual replication action.

## 6. Restore workflow

### Stage a recovery on Site B

Open **Restore Centre**, select a verified snapshot and the required data collections, then stage the restore. Site B writes the selected data to an isolated recovery workspace. Download the staged JSON package for inspection or recovery operations.

### Restore selected data into Site A

Open **Site A → Administration → Off-Site connection → Restore from Site B**. Select the snapshot and collections, enter `RESTORE FROM SITE B`, and confirm. Site A writes a pre-restore safety snapshot before replacing the selected non-security collections. User accounts, sessions, settings and audit internals are excluded from this UI restore operation.

## 7. Production topology — important

The requested initial hosting choice runs Site A and Site B on the same computer. This proves the application integration and replication workflow, but it is not independent disaster recovery. A host, power, OS, local disk, ransomware or administrator failure can affect both services.

For production DR, move Site B to a separate physical/virtual host and storage failure domain. Configure WireGuard and HTTPS/TLS as described in `docs/WIREGUARD-DEPLOYMENT.md`. Site A rejects remote peer URLs using cleartext HTTP. Never paste WireGuard private keys into the MOAUM interface. Keep Site B's `.vault-key` in offline secure escrow; without it, encrypted objects cannot be decrypted.

## 8. Test commands

```powershell
# From the project root
npm test

# From site-b
cd .\site-b
npm test
```

See `VERIFICATION-v3.5.0.md` for the recorded automated test results and the production commissioning items that remain.
