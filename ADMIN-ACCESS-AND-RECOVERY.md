# MOAUM administrator access and recovery

## Configured administrator identity

The local `.env` is configured with `ADMIN_EMAIL=admin@univ.edu`, `HOST=127.0.0.1`, and `SEED_SCHOOL_DEMO_DATA=true`. `ADMIN_PASSWORD` is intentionally blank: on a genuinely empty database, MOAUM generates a strong one-time initial administrator password and prints it once in the server console. Change it immediately after signing in.

**Important:** `ADMIN_EMAIL` and `ADMIN_PASSWORD` are bootstrap settings only. They do not overwrite an administrator already stored in `data/db.json`.

## Reset an existing administrator on Windows

1. Stop MOAUM with `Ctrl+C` in the terminal running the server.
2. Open PowerShell in the project folder.
3. Run:

   ```powershell
   Set-Location C:\MOAUM-v3.1.0
   .\scripts\recover-admin.ps1
   ```

4. Enter `admin@univ.edu` (or another existing administrator account) and a new password. Passwords must be 10-128 characters and contain at least one letter and one digit.
5. The script refuses non-admin, disabled, missing, or ambiguous accounts. It creates a timestamped database backup before writing, verifies the MOAUM scrypt hash, clears failed-login lock state, revokes existing sessions for that account, forces a password change at next login, and appends an `ADMIN_PASSWORD_RECOVERY` event to the tamper-evident audit chain.
6. Start MOAUM with `npm start`, sign in, and complete the forced password change.

The script does not include, print, or store the new password in the project files. Keep `.env` private. Do not share `.env`, database files, backup encryption keys, or credentials.

## Existing data preservation

Keep your current `data` directory and `data/.backup.key`. This distribution does not contain your live institutional database or private backup key. Do not replace your existing `data` folder with the archive's empty `data` folder.
