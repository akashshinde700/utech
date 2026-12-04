# UTech ERP — Frontend

React + Vite + Tailwind client for the UTech ERP. The project-wide quick start
and demo warning live in [`../README.md`](../README.md).

## Requirements and setup

Use Node.js **20.19 or newer** and npm:

```bash
cd utech-repo/frontend
npm ci
npm run dev -- --host 0.0.0.0
```

Vite serves the app on port 5173 and proxies `/api` and `/uploads` to the backend
on port 4000 (`vite.config.js`). Configure the proxy for your development
backend when using a different port. Production deployments must serve the app
behind HTTPS and route `/api` to the backend; browser-facing code uses relative
API paths.

## Checks and production build

```bash
npm run lint
npm test
npm run build
npm run test:e2e
```

The end-to-end suite creates and changes records in a temporary in-memory demo
stack. Never point it at production or important data. To target an external
disposable server, set `E2E_CONFIRM_DISPOSABLE=1` and `E2E_BASE_URL`. On local
developer machines, set `E2E_CHROME_PATH` to your system Chrome/Chromium
executable if `@sparticuz/chromium` is not compatible with your OS.

## Authentication and integrations

The client stores the versioned bearer token in local storage. A successful
password change replaces it with the new session token; other sessions are
revoked by the backend. The login screen supports self-service password
recovery only when the backend has production SMTP configured.

GST/Tally exports, reports and file access are connected to backend APIs; the
exports are review files, not automatic submissions. See
[`../docs/GST_AND_TALLY.md`](../docs/GST_AND_TALLY.md) for limits and operator
checks. For upload retention, encrypted backups and restore drills, see
[`../docs/BACKUP_AND_RESTORE.md`](../docs/BACKUP_AND_RESTORE.md).
