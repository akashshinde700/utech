# UTech ERP repository

This repository hosts the U-Tech Automation Industries manufacturing ERP. The
application lives in [`utech-repo/`](./utech-repo/); CI workflows are at the
repository root because GitHub only loads workflows from `.github/workflows`.

## Start here

- [Application overview and setup](./utech-repo/README.md)
- [Backend API and database setup](./utech-repo/backend/README.md)
- [Frontend setup and build](./utech-repo/frontend/README.md)
- [Hinglish beginner guide](./utech-repo/BEGINNER_GUIDE_HINGLISH.md)
- [Backup, restore and integrity monitoring](./utech-repo/docs/BACKUP_AND_RESTORE.md)
- [GST exports and Tally integration](./utech-repo/docs/GST_AND_TALLY.md)
- [Actual-screen training video pipeline (Brag + OmniVoice)](./tools/video/README.md)

The stack is Node.js (see each `package.json` engine; currently Node **20.19+**),
Express, Prisma, MySQL, React and Vite. For a temporary demo or the full
production-preparation checklist, use the application README rather than
running `prisma migrate dev` against an existing database.

## CI

`.github/workflows/ci.yml` runs backend and frontend lint/tests, frontend build,
MySQL migrations/schema-drift checks, real-MySQL transaction/concurrency
checks, integrity validation, and browser E2E tests. The in-memory Prisma test
adapter is intentionally not treated as evidence of MySQL isolation or
constraints; review the MySQL job for database-backed behavior.

## Safety notes

- Never commit environment files, database credentials, signing keys or age
  private identities. Production startup rejects unsafe JWT configuration.
- The full seed contains demo accounts/data; review the seed safety notes before
  running it against a production database.
- Exports are review files, not automatic GST/Tally submissions. Use the
  linked integration guide for limits and reconciliation requirements.
