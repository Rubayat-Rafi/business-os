# BusinessOS

Configurable, AI-assisted multi-location business operations and financial control platform.
Authoritative specification: [BUSINESSOS_MASTER_SPEC_v1.1.md](./BUSINESSOS_MASTER_SPEC_v1.1.md).

## Current Status

Branch `redesign/simple-ui-fuel-first` holds the simple redesign and the fuel flow. `main` keeps the earlier version until the owner says development is complete.
See [docs/DEVELOPMENT_CHECKLIST.md](./docs/DEVELOPMENT_CHECKLIST.md) for what is built and what still needs the owner's accounts.
See [docs/DEVELOPER_HANDOFF.md](./docs/DEVELOPER_HANDOFF.md) for setup commands, receipt plans, screenshots and local verification scripts. All PDFs stay local and are excluded from Git.

The code is a `pnpm` monorepo with `apps/api`, `apps/worker`, `apps/web` and the shared packages under `packages/`.
Data lives in PostgreSQL through Prisma (`prisma/schema.prisma`, SQL migrations, synthetic seed).
Sign-in uses HMAC-signed bearer tokens and scrypt password hashes, and every request checks the company and store memberships.
Files are kept in private storage with SHA-256 deduplication and signed download links.
PDFs, scans and phone photos (HEIC included) are read on the server with OCR, and every value waits in Inbox for a person to check.
Each fuel invoice line is checked against the price per gallon on the delivery date.

### See it on this computer
```bash
pnpm install
pnpm dev:preview
```
This starts an embedded database, the API on port 3001 and the web app on port 5173, with synthetic data.

## Quick Start

### Option A: Zero-Docker Local Setup (Embedded PostgreSQL via PGlite)
```bash
pnpm install
pnpm db:generate
# Terminal 1: starts embedded PostgreSQL on 127.0.0.1:5432, runs migrations & seeds
pnpm local:setup
# Terminal 2:
pnpm dev:api
# Terminal 3:
pnpm dev:worker
# Terminal 4:
pnpm dev:web
```

### Option B: Docker Compose (PostgreSQL 16, Redis 7, MinIO)
```bash
cp .env.example .env
docker compose -f infra/compose/docker-compose.yml up -d
pnpm install
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm dev
```

## Verification Commands
```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Synthetic Seed Accounts (Local Dev / Test Fixtures Only)
Default password for all synthetic seed accounts: `BusinessOS-Dev-2026!`
- Founder Platform Admin: `founder@businessos.local`
- Tenant 1 (`Star Mike Enterprises`, synthetic stores): `owner@starmike-synth.local`, `manager@starmike-synth.local` (stores 1 and 2 only), `accountant@starmike-synth.local`, `employee@starmike-synth.local` (store 1, can log fuel deliveries and clock in)
- Tenant 2 (`Harbor Convenience Partners (Synthetic)`): `owner@harbor-synth.local`, `manager@harbor-synth.local`
