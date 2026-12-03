# UTech ERP — Backend

Express + Prisma + MySQL API for U-Tech Automation Industries ERP. The canonical
repository setup guide is [`../README.md`](../README.md); this page contains the
backend-specific steps and links to API/integration procedures.

## Requirements

- Node.js **20.19 or newer** (see `package.json`)
- MySQL 8.x for persistent development/production use
- npm

## Local setup

```bash
cd utech-repo/backend
cp .env.example .env
# Edit DATABASE_URL and set a unique, strong JWT_SECRET for non-demo use.
npm ci
npx prisma generate
npx prisma migrate deploy
```

To use the full sample dataset locally, first read `prisma/seed.js`, then run
`npm run prisma:seed`. It includes the publicly known local demo credentials
(`admin@utech.local` / `Admin@123`) and sample records; never expose that account
or run the full seed against production. For a production configuration-only
seed, provision `SEED_CONFIG_ONLY=1` and follow the deployment runbook. The
in-memory database adapter is blocked in production.

Run the API with `npm run dev` (port 4000 by default). For temporary browser
demo mode, follow the documented instructions in the parent README instead of
pointing the application at a valuable database.

## Useful commands

```bash
npm run lint
npm test                       # unit/API tests use the fake Prisma adapter
npm run db:check-integrity     # read-only; requires DATABASE_URL
npx prisma migrate status
```

The in-memory test adapter does not model MySQL constraints or isolation. The
real-MySQL transaction/concurrency test is `tests/integration/mysql-transactions.js`;
run it only against a disposable, migrated database:

```bash
DATABASE_URL='mysql://test-user:test-password@127.0.0.1:3306/utech_ci' \
  node tests/integration/mysql-transactions.js
```

## Authentication and recovery

- `POST /api/auth/login` issues a versioned JWT.
- `POST /api/auth/otp/request` issues one-time codes for login or password
  recovery. In production, SMTP must be configured; codes are HMACed in the
  database and never written to the plaintext email outbox.
- `POST /api/auth/password/reset` completes recovery in one transaction with
  OTP consumption, password update, session revocation and required audit.
- `POST /api/auth/change-password` requires the current password and returns a
  fresh token for the current device; all older sessions are revoked.

## Integrations and recovery

- [GST and Tally](../docs/GST_AND_TALLY.md): bounded exports, ledger setup,
  DNS-pinned private Tally sync and manual reconciliation.
- [Backups, restores and integrity monitoring](../docs/BACKUP_AND_RESTORE.md):
  encrypted/off-site backups, key handling and scheduled alerts. Do not run the
  destructive restore commands against production for a drill.
