# BusinessOS Local Setup Runbook

## Prerequisites
- Node.js >= 20 (tested on Node 26)
- `pnpm` >= 10 (on Windows PowerShell with restricted script execution, use `pnpm.cmd`)
- Optional: Docker Desktop (for `infra/compose/docker-compose.yml`)

## 1. Environment Variables
Copy `.env.example` to `.env` before running locally. Never commit `.env`.

## 2. Database Setup Without Docker (PGlite Embedded PostgreSQL)
```powershell
pnpm.cmd install
pnpm.cmd db:generate
pnpm.cmd local:setup
```
`local:setup` starts a PostgreSQL wire-protocol server on `127.0.0.1:5432` backed by `.data/pglite-db`, tracks and applies pending SQL migrations, and runs `prisma/seed.ts`.

## 3. Running Services
For the embedded setup, set this in each API and worker terminal before starting the service. Docker uses the credentials in `.env.example`.

```powershell
$env:DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/postgres?schema=public&sslmode=disable'
```

In separate terminals:
```powershell
pnpm.cmd dev:api
pnpm.cmd dev:worker
pnpm.cmd dev:web
```
API OpenAPI documentation is available at `http://localhost:3001/api/v1/docs`.

## 4. Initializing Git & Pushing to Private GitHub
If `.git` has not yet been initialized:
```powershell
git init -b main
git add .
git commit -m "feat(step-1): BusinessOS foundation, auth, tenant isolation, metadata engine"
```
Create a private repository on GitHub and push only after reviewing `.gitignore` and verifying no secrets are tracked.

## Production account bootstrap

After applying migrations to the intended database, set `BOOTSTRAP_FOUNDER_EMAIL` and `BOOTSTRAP_FOUNDER_PASSWORD` through the process environment, then run `pnpm.cmd db:bootstrap`. The first password must contain at least 16 characters. Repeat runs preserve the existing founder password. The command initializes the core module registry and creates no store transactions.

## Local container deployment

`infra/deploy/compose.local.yml` provisions PostgreSQL 16, persistent database and document volumes, migrations, the API, database-polling worker, and web app at `http://localhost:8080`. Install and start Docker Desktop before running it. Set `POSTGRES_PASSWORD`, `AUTH_TOKEN_SECRET`, `STORAGE_SIGNING_SECRET`, and `EMAIL_WEBHOOK_SECRET` in the process environment. Use a URL-safe generated database password because it is interpolated into the connection URI.

```powershell
docker compose -f infra/deploy/compose.local.yml up --build -d
```

The local container configuration uses the mock AI provider. Configure a real provider only after supplying the authorized account and confirming extraction quality. Persist database and document volumes through container upgrades. The complete backup restore exercise remains pending.

For isolated setup verification, set `LOCAL_PG_DATA_DIR` to a new temporary directory and `LOCAL_PG_PORT` to an unused port, then run `pnpm.cmd local:setup --once`. Running it again verifies migration history and repeatable seeding.
