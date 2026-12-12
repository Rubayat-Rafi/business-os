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
`local:setup` starts a PostgreSQL wire-protocol server on `127.0.0.1:5432` backed by `.data/pglite-db`, applies SQL migrations, and runs `prisma/seed.ts`.

## 3. Running Services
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
