# Backup, restore and integrity monitoring

The ERP's MySQL database and uploaded files are both business records. A backup
is considered successful only when both archives are complete, encrypted,
verified in an off-site store, and the scheduled-job monitor receives its
success ping.

## What is backed up

| Data | Source | Backup file |
|---|---|---|
| Database and Prisma migration history | `DATABASE_URL` | `utech-<timestamp>.sql.gz.age` |
| Drawings and other uploads | `UPLOAD_DIR` (default `backend/uploads`) | `utech-uploads-<timestamp>.tar.gz.age` |

The scripts refuse a missing or symlinked uploads directory, a missing
recipient, a non-named rclone destination, and a missing monitor URL. They use
a private local directory, mode-0600 temporary/encrypted files, age
encryption, gzip/tar validation, a MySQL dump completion marker, remote
checksum verification, and an HTTPS success ping. Plaintext temporary archives
are removed on exit. A failed stage exits non-zero and does not send a success
ping. The script cannot determine whether an rclone alias is physically
independent/off-site; verify the remote account, storage and retention policy
as an operational control.

## One-time setup

1. Install Node.js 20+, `mysqldump`, `mysql`, GNU `coreutils`/`findutils`,
   `gzip`, `tar`, `age`, `rclone`, and `curl` on the backup host. The Node URL
   parser is used to safely decode percent-escaped MySQL credentials.
2. Generate an age key pair. Put the **public recipient** in the backup
   environment. Store the **private identity** offline or in a separate
   recovery vault, not beside the database or backup files.
3. Configure an rclone remote to an independent off-site account/bucket. Use
   encrypted archives (the script uploads only `.age` files), restrict remote
   access, and configure object-lock/versioning or lifecycle retention there.
4. Create a scheduled-job monitor (for example, a Healthchecks-style HTTPS
   ping) for the expected backup schedule. Its URL is a secret; keep it outside
   Git and restrict who can read it.
5. Provide a shell-compatible environment file outside the repository, owned
   by the backup account and mode `0600` (or root-owned and group-readable only
   by that account):

```bash
DATABASE_URL='mysql://user:percent-encoded-password@db-host:3306/utech_erp'
UPLOAD_DIR='/path/to/utech-repo/backend/uploads'
BACKUP_AGE_RECIPIENT='age1...'
BACKUP_REMOTE='r2:utech-backups/production'
BACKUP_HEALTHCHECK_URL='https://hc-ping.com/<secret-id>'
```

`DATABASE_URL` is parsed as a URL and percent-encoded username/password are
decoded before invoking MySQL tools. Do not put plaintext credentials in a
command argument or commit the environment file.

## Taking a backup

Run as the service account with read access to uploads and the environment
file. The target must be a dedicated private directory (mode 0700); the script
will not change permissions on an existing directory and refuses target/upload
directory overlap. Upload paths containing links, special files, hard links,
control characters or backslashes are refused.

```bash
cd /path/to/utech-repo/backend
set -a; . /etc/utech/backup.env; set +a
./scripts/backup.sh /var/backups/utech
```

The script will:

- require an existing, readable, non-symlink `UPLOAD_DIR` and refuse symlinks
  inside it;
- make a consistent `mysqldump --single-transaction`, verify the gzip stream,
  require at least 50 table definitions and mysqldump's completion marker;
- archive and validate uploads, then age-encrypt both archives;
- upload both encrypted files with `rclone copyto` and compare local and remote
  SHA-256 hashes; and
- send the success ping only after both remote copies verify.

The local target directory is private (mode `0700`). Local encrypted files
older than 14 days are deleted. Configure the off-site provider's retention
policy separately; a backup on the same VPS or disk is not disaster recovery.

**Consistency window:** MySQL's `--single-transaction` snapshot and the upload
tar are taken sequentially; the script does not make a cross-resource atomic
snapshot. Quiesce document/upload writes for the duration of the run, or use a
storage snapshot/versioning procedure coordinated with the database backup. A
successful checksum proves archive integrity, not that every database
attachment row and uploaded file came from the exact same instant.

### Schedule and alert

Use the system's scheduler (cron or a systemd timer) under a dedicated backup
account. For cron, use a wrapper that sources the protected environment and
logs output; keep that wrapper outside Git. Configure the monitor to expect a
daily success ping at the scheduled time and alert when one is missed. Test
both the successful ping and a deliberately failed backup using a staging
remote/monitor before relying on production alerts.

## Restoring

Restore to the intended database only after stopping the API. Confirm that the
age private identity has been retrieved from its independent recovery location.
The encrypted database restore decrypts into a private temporary directory,
validates the *complete* gzip stream and mysqldump completion marker, and only
then opens a MySQL connection.

```bash
cd /path/to/utech-repo/backend
set -a; . /etc/utech/restore.env; set +a
sudo systemctl stop utech-api       # or: pm2 stop utech-api

BACKUP_AGE_IDENTITY=/secure/recovery/utech-age-identity.txt \
  ./scripts/restore.sh /secure/backups/utech-<timestamp>.sql.gz.age

BACKUP_AGE_IDENTITY=/secure/recovery/utech-age-identity.txt \
RESTORE_UPLOADS_YES=1 \
  ./scripts/restore-uploads.sh /secure/backups/utech-uploads-<timestamp>.tar.gz.age \
  /path/to/utech-repo/backend

npx prisma migrate status          # must say the schema is up to date
npm run db:check-integrity         # must report every check as OK
sudo systemctl start utech-api
curl -fsS https://your-erp-domain/health
```

`restore-uploads.sh` validates every archive path and member type, extracts
into a private directory on the destination filesystem, and restores the
previous upload directory if installation fails. Keep the API stopped until
the database, uploads, migration status and integrity report are all verified.
A valid compressed SQL file can still contain a SQL error, so a restore drill
on a disposable database remains essential.

The explicit `ALLOW_UNENCRYPTED_RESTORE=1` option exists only for trusted
legacy `.sql.gz` files created before encryption was required. Never set it for
an archive retrieved from an untrusted location.

## Scheduled integrity monitoring

The integrity scan performs database-side sums and keyset-paginated reads; it
keeps bounded samples rather than loading complete stock/payment ledgers into
Node memory. It is read-only and exits non-zero if derived totals or known
logical references drift.

Schedule it separately from backups and use a separate monitor URL:

```bash
cd /path/to/utech-repo/backend
set -a; . /etc/utech/integrity.env; set +a
./scripts/integrity-check.sh
```

`INTEGRITY_HEALTHCHECK_URL` must be an HTTPS scheduled-job ping. The wrapper
sends `/fail` on a detected integrity error and sends the normal ping only
when the scan is clean. Alert immediately on a failure ping and on missing
scheduled pings. Investigate drift against source documents and the physical
stock count; the scan never auto-corrects records.

## Deployment rollback

**Code-only release (no migration):** deploy the previous code and restart;
there is no database change to undo.

**Release with a migration:** take and verify a backup before
`npx prisma migrate deploy`. This repository has no down-migrations. To roll
back, restore the pre-deployment backup and check out the matching code. If the
new migration's data must be kept, roll forward with a corrective migration
instead of dropping data under pressure.

## Historical restore evidence

The repository previously documented a plaintext MySQL 8 drill performed on
28 Oct 2026. That historical drill predates the current mandatory encryption,
off-site checksum and monitor-ping steps; it is **not** evidence that the new
scripts have been exercised end-to-end. Re-run a complete drill on a disposable
MySQL database and staging remote after deployment, and record its date,
versions, row counts, migration status and integrity result here. Do not use a
production database for the destructive part of a drill.
