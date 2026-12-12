# BusinessOS — Step 1 Complete Build, Setup & Verification Instructions

**Date:** 2026-12-12  
**Authoritative Spec:** `BUSINESSOS_MASTER_SPEC_v1.1.md` (Version 1.1)  
**Scope Completed:** Step 1 — GitHub & CI foundation, PostgreSQL + Prisma database architecture, authentication, multi-tenant & location isolation, founder-only metadata configuration engine, private file storage, background worker skeleton, shared contracts/mock adapters, and verification web console.

---

## 1. Summary of What Was Built

### Monorepo Structure
```text
business-os/
  BUSINESSOS_MASTER_SPEC.md
  BUSINESSOS_MASTER_SPEC_v1.1.md
  BUSINESSOS_STEP1_COMPLETE_INSTRUCTIONS.md   # This document
  README.md
  package.json
  pnpm-workspace.yaml
  tsconfig.base.json
  eslint.config.mjs
  vitest.config.ts
  .env.example
  .gitignore
  .github/workflows/ci.yml
  apps/
    api/          # NestJS REST API (/api/v1, Swagger/OpenAPI at /api/v1/docs)
    worker/       # Independently runnable background worker process (apps/worker/src/main.ts)
    web/          # Minimal React + Vite Step 1 verification console (port 5173)
  packages/
    shared/       # Roles, enums, RBAC permission matrix, Zod metadata schemas, extension boundaries
    business-rules/ # BigInt fixed-point decimal math, fuel variance formula, custom field validator
    integrations/ # AI, Email Ingestion, and Universal POS contracts + clearly marked Mock adapters
    ui/           # Schema-driven field input descriptor mapper
  prisma/
    schema.prisma
    migrations/
      migration_lock.toml
      20261211000000_init/migration.sql
    seed.ts
  infra/compose/
    docker-compose.yml
  scripts/
    local-db-setup.ts
  tests/
    fixtures/
      fuel-delivery-sample.json
      pos-sales-sample.json
    helpers/
      pg-test-harness.ts
    integration/
      step1.e2e.spec.ts
  docs/
    DEVELOPMENT_CHECKLIST.md
    decisions/DECISION_LOG.md
    runbooks/LOCAL_SETUP.md
```

### Binding v1.1 Rules Enforced
1. **Founder-Only Customization (`platform_admin`)**: Only users with `isPlatformAdmin = true` can call `POST /api/v1/fields`, `PATCH /api/v1/fields/:id`, `POST /api/v1/config/:moduleKey/publish`, `POST /api/v1/config/:versionId/rollback`, `PATCH /api/v1/config-requests/:id`, or change `Location.inventoryAuthorityMode`. Organization owners, regional managers, and store managers receive `403 FORBIDDEN_FOUNDER_ONLY` if they attempt configuration mutations directly via API, and can instead submit requests via `POST /api/v1/config-requests`.
2. **Strict Multi-Tenant & Location Isolation**:
   - All tenant-owned tables carry `organizationId` and composite unique keys (`@@unique([id, organizationId])`) with composite foreign keys preventing cross-tenant references at the SQL level.
   - `AuthAndRbacGuard` (`apps/api/src/common/auth.guard.ts`) verifies live DB `User`, `Membership`, and `LocationMembership` records on every request rather than trusting client-supplied tenant IDs.
3. **Audited Founder Support Access**: A `platform_admin` without explicit tenant membership cannot access tenant operational documents or deliveries (`403 FORBIDDEN_SUPPORT_GRANT_REQUIRED`) unless an `org_owner` issues an audited, time-bounded `SupportGrant` (`POST /api/v1/support-grants`), which can also be revoked (`POST /api/v1/support-grants/:id/revoke`).
4. **Dual Inventory Modes**: Every `Location` carries `inventoryAuthorityMode` (`businessos_ledger` | `external_authority`).
5. **Private Storage & Safe Exports**: Uploaded files are hashed (SHA-256), deduplicated per tenant, stored privately outside public static routes, and served only via short-lived HMAC-signed download tokens (`/api/v1/documents/:id/download?token=...`). CSV exports sanitize leading `=`, `+`, `-`, `@`, `\t`, `\r` cells against formula injection and respect field-level `canExport` permissions.
6. **Mock External Integrations Only**: `MockAiProviderAdapter`, `MockEmailIngestionAdapter`, and `MockPosAdapter` implement provider-independent interfaces and explicitly report `isMock: true` until authorized customer/vendor credentials exist.

---

## 2. Prerequisites & Local Environment Setup

- **Node.js**: `>= 20.0.0` (verified on Node `v26.13.1`)
- **pnpm**: `12.23.0` (On Windows PowerShell where `.ps1` execution is restricted, use **`pnpm.cmd`** instead of `pnpm`)
- **Optional**: Docker Desktop (if using `infra/compose/docker-compose.yml` instead of the built-in zero-Docker PGlite server)

### Step A — Copy Environment File
From `C:\Users\Rezoan Hoque\OneDrive - University of New Orleans\Business MRH\business-os`:
```powershell
Copy-Item .env.example .env
```
Never commit `.env` to Git. Keep `AUTH_TOKEN_SECRET` and `STORAGE_SIGNING_SECRET` at least 32 characters long.

### Step B — Install Dependencies & Generate Prisma Client
```powershell
pnpm.cmd install
pnpm.cmd db:generate
```

---

## 3. Running Locally (Choose Option A or Option B)

### Option A: Zero-Docker Local Mode (Embedded PostgreSQL via PGlite)
Use this when Docker/PostgreSQL are not installed locally.

1. **Terminal 1 — Start embedded PostgreSQL, apply SQL migrations, and run synthetic seed**:
   ```powershell
   pnpm.cmd local:setup
   ```
   Leave Terminal 1 running. It exposes a local PostgreSQL TCP socket at `postgresql://postgres:postgres@127.0.0.1:5432/postgres?schema=public&sslmode=disable` persisted in `.data/pglite-db`.

   *Update `.env` `DATABASE_URL` to match if using Option A:*
   ```env
   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres?schema=public&sslmode=disable&connection_limit=5
   ```

2. **Terminal 2 — Start the NestJS API**:
   ```powershell
   pnpm.cmd dev:api
   ```
   - API base URL: `http://localhost:3001/api/v1`
   - Health check: `http://localhost:3001/api/v1/health`
   - OpenAPI / Swagger UI: `http://localhost:3001/api/v1/docs`
   - OpenAPI JSON: `http://localhost:3001/api/v1/docs-json`

3. **Terminal 3 — Start the Background Worker**:
   ```powershell
   pnpm.cmd dev:worker
   ```
   (Or run a single batch and exit: `pnpm.cmd --filter @businessos/worker exec tsx src/main.ts --once`)

4. **Terminal 4 — Start the Minimal Verification Web Console**:
   ```powershell
   pnpm.cmd dev:web
   ```
   Open `http://localhost:5173`.

### Option B: Docker Compose Mode (PostgreSQL 16, Redis 7, MinIO)
Use this when Docker Desktop is installed:
```powershell
docker compose -f infra/compose/docker-compose.yml up -d
pnpm.cmd db:migrate
pnpm.cmd db:seed
pnpm.cmd dev
```

---

## 4. Synthetic Seed Accounts & Testing Credentials

All seed accounts are synthetic fixtures (`prisma/seed.ts`) with default dev password:
`BusinessOS-Dev-2026!`

| Email | Role / Scope | Organization | Purpose |
|---|---|---|---|
| `founder@businessos.local` | `isPlatformAdmin: true` (no implicit tenant membership) | Platform-wide | Create/edit/publish/rollback custom fields, review `ConfigurationRequest`s, access tenant docs only with `SupportGrant` |
| `owner@summit-synth.local` | `org_owner` (all Summit stores) | Summit Fuel & Retail Group | Manage Summit stores, upload docs, issue/revoke `SupportGrant`s, create `FuelDelivery` records |
| `manager@summit-synth.local` | `store_manager` (`SUM-01` and `SUM-02` only) | Summit Fuel & Retail Group | Tests location-scoped isolation (denied access to `SUM-03`, `SUM-04`) |
| `accountant@summit-synth.local` | `reviewer_accountant` | Summit Fuel & Retail Group | Read-only financial/document review & CSV export |
| `employee@summit-synth.local` | `employee` (`SUM-01` only) | Summit Fuel & Retail Group | Restricted view; field permissions hide restricted fields |
| `owner@harbor-synth.local` | `org_owner` (`HRB-01`, `HRB-02`) | Harbor Convenience Partners | Second isolated tenant (shares identical `SYNTH-BOL-1001` reference without cross-tenant leak) |
| `manager@harbor-synth.local` | `store_manager` (`HRB-01`) | Harbor Convenience Partners | Harbor location-scoped manager |

*Configurable store count*: Set `SEED_SYNTHETIC_STORE_COUNT=12` (or any number) before running `pnpm.cmd db:seed` or `pnpm.cmd local:setup`.

---

## 5. How to Verify Every Step 1 Capability via PowerShell

With the API running (`http://localhost:3001/api/v1`):

### 1. Check Health
```powershell
Invoke-RestMethod http://localhost:3001/api/v1/health
```

### 2. Sign In as Founder and Summit Owner
```powershell
$founderLogin = Invoke-RestMethod -Method Post http://localhost:3001/api/v1/auth/login `
  -ContentType "application/json" `
  -Body '{"email":"founder@businessos.local","password":"BusinessOS-Dev-2026!"}'
$founderToken = $founderLogin.accessToken

$summitLogin = Invoke-RestMethod -Method Post http://localhost:3001/api/v1/auth/login `
  -ContentType "application/json" `
  -Body '{"email":"owner@summit-synth.local","password":"BusinessOS-Dev-2026!"}'
$summitToken = $summitLogin.accessToken
$summitOrgId = $summitLogin.activeOrganizationId
```

### 3. Verify Tenant Owner Cannot Modify Configuration (v1.1 Binding Rule)
```powershell
# Expected: HTTP 403 FORBIDDEN_FOUNDER_ONLY
Invoke-RestMethod -Method Post http://localhost:3001/api/v1/fields `
  -Headers @{ Authorization = "Bearer $summitToken" } `
  -ContentType "application/json" `
  -Body "{`"stableFieldKey`":`"fld_blocked`",`"moduleKey`":`"fuel_delivery`",`"scopeType`":`"organization`",`"organizationId`":`"$summitOrgId`",`"label`":`"Blocked`",`"fieldType`":`"text`"}"
```

### 4. Founder Creates, Publishes, Renames, Archives, and Rolls Back a Custom Field (Zero SQL Migration)
```powershell
# Create draft field
$field = Invoke-RestMethod -Method Post http://localhost:3001/api/v1/fields `
  -Headers @{ Authorization = "Bearer $founderToken" } `
  -ContentType "application/json" `
  -Body "{`"stableFieldKey`":`"fld_carrier_seal`",`"moduleKey`":`"fuel_delivery`",`"scopeType`":`"organization`",`"organizationId`":`"$summitOrgId`",`"label`":`"Carrier seal`",`"fieldType`":`"text`"}"

# Publish config version
$pub = Invoke-RestMethod -Method Post http://localhost:3001/api/v1/config/fuel_delivery/publish `
  -Headers @{ Authorization = "Bearer $founderToken" } `
  -ContentType "application/json" `
  -Body "{`"organizationId`":`"$summitOrgId`"}"

# Inspect Summit effective schema
Invoke-RestMethod "http://localhost:3001/api/v1/modules/fuel_delivery/schema" `
  -Headers @{ Authorization = "Bearer $summitToken" }
```

### 5. Create a Dynamic Store Location
```powershell
Invoke-RestMethod -Method Post http://localhost:3001/api/v1/locations `
  -Headers @{ Authorization = "Bearer $summitToken" } `
  -ContentType "application/json" `
  -Body '{"code":"SUM-05","name":"Summit Station #5","timezone":"America/Chicago"}'
```

---

## 6. Automated Build, Lint, Typecheck & Test Commands

Run from the `business-os` directory:
```powershell
pnpm.cmd build       # Compiles all 7 workspace packages/apps (packages/* + apps/*)
pnpm.cmd lint        # Runs ESLint across all 7 workspace packages/apps
pnpm.cmd typecheck   # Runs tsc --noEmit across all 7 workspace packages/apps
pnpm.cmd test        # Runs Vitest unit tests + full PostgreSQL/NestJS integration suite
```

### Observed Verification Results (After Final Edits)
- `pnpm.cmd build`: **Passed** (exit code 0, all 7 projects built including `apps/web` Vite bundle).
- `pnpm.cmd lint`: **Passed** (exit code 0 across all 7 projects).
- `pnpm.cmd typecheck`: **Passed** (exit code 0 across all 7 projects).
- `pnpm.cmd test`: **Passed** — **4 test files, 15/15 tests passed**:
  - `packages/shared/src/permissions.spec.ts` (1/1)
  - `packages/business-rules/src/business-rules.spec.ts` (4/4)
  - `packages/integrations/src/integrations.spec.ts` (3/3)
  - `tests/integration/step1.e2e.spec.ts` (7/7 against live in-process PGlite PostgreSQL)

---

## 7. Initializing Git & Pushing to Your Private GitHub Repository

`.git` initialization inside the automated sandbox returned `Permission denied` due to workspace `.git` restrictions, so run these commands locally in PowerShell once you are ready to push to your private GitHub repository:

```powershell
cd "C:\Users\Rezoan Hoque\OneDrive - University of New Orleans\Business MRH\business-os"
git init -b main
git add .
git status   # Verify .env and .data/ are ignored and no secrets are staged
git commit -m "feat(step-1): initial BusinessOS foundation, auth, tenant isolation, metadata engine"
```
Then create a **private** repository on GitHub (`business-os`), connect the remote, and push:
```powershell
git remote add origin https://github.com/<your-owner>/business-os.git
git push -u origin main
```
CI will automatically run `.github/workflows/ci.yml` (`prisma generate`, `prisma migrate deploy`, `prisma db seed`, `lint`, `typecheck`, `test`, `build`) against PostgreSQL 16 on GitHub Actions.

---

## 8. Ongoing Tracker, Decision Log & Next Steps

- **Task Checklist**: Maintain in `docs/DEVELOPMENT_CHECKLIST.md`
- **Architectural Decision Log**: Maintain in `docs/decisions/DECISION_LOG.md`
- **Local Setup Runbook**: `docs/runbooks/LOCAL_SETUP.md`
- **Next Stage (Step 2 — after founder approval of Step 1)**:
  - Build full responsive React web UI with schema-driven forms, tables, saved views, and configurable dashboard widgets
  - Build manual Smart Document Vault + obligation reminders, Fuel Delivery/Quote/Invoice Auditor, Workforce Attendance/Timesheets, and Inventory/CSV-XML Import flows
  - Keep all external adapters mocked until customer authorization and vendor API documentation are collected.
