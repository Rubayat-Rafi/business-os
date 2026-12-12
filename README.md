# BusinessOS

Configurable, AI-assisted multi-location business operations and financial control platform.
Authoritative specification: [BUSINESSOS_MASTER_SPEC_v1.1.md](./BUSINESSOS_MASTER_SPEC_v1.1.md).

## Current Status — Step 1 Foundation

- **Monorepo**: `pnpm` workspaces (`apps/api`, `apps/worker`, `apps/web`, `packages/shared`, `packages/business-rules`, `packages/integrations`, `packages/ui`)
- **Database**: PostgreSQL + Prisma (`prisma/schema.prisma`, SQL migrations, synthetic two-tenant seed)
- **Authentication & Multi-Tenant Isolation**: HMAC-signed bearer tokens, scrypt password hashing, DB-verified tenant & location memberships, audited time-bounded `SupportGrant` for founder access to tenant documents
- **Metadata Engine (Founder-Only per v1.1)**: Custom field definitions (`fld_*`), hierarchical resolution (`platform -> organization -> location -> role`), draft/publish/rollback versioning (`ConfigurationVersion`), field-level permissions (`canView`, `canEdit`, `canExport`, `canAiAccess`), and `ConfigurationRequest` queue
- **Private Storage & Worker**: Local private object storage with SHA-256 deduplication, HMAC-signed download URLs, and async `WorkerEngine` using mock AI/Email/POS adapters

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
- Tenant 1 (`Summit Fuel & Retail Group`): `owner@summit-synth.local`, `manager@summit-synth.local` (stores 1–2 only), `accountant@summit-synth.local`, `employee@summit-synth.local`
- Tenant 2 (`Harbor Convenience Partners`): `owner@harbor-synth.local`, `manager@harbor-synth.local`
