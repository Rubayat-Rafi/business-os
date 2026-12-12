# BusinessOS Development Checklist

Updated against `BUSINESSOS_MASTER_SPEC_v1.1.md`.

## Step 1 — GitHub, Database & Backend Foundation
- [x] Workspace structure (`apps/{api,worker,web}`, `packages/{shared,business-rules,integrations,ui}`, `prisma`, `infra/compose`, `tests`, `docs`)
- [x] GitHub Actions CI workflow (`.github/workflows/ci.yml`)
- [x] PostgreSQL + Prisma schema with composite tenant-isolation foreign keys (`@@unique([id, organizationId])`)
- [x] SQL migration + synthetic two-tenant seed script (`prisma/seed.ts`, configurable `SEED_SYNTHETIC_STORE_COUNT`)
- [x] Authentication & RBAC (`scrypt` password hashing, HMAC-signed session tokens, DB-derived tenant & location memberships)
- [x] Founder-only customization guard (`@PlatformAdminOnly()`) enforcing v1.1 binding decision on all metadata mutations
- [x] Audited `SupportGrant` lifecycle for founder access to tenant operational documents
- [x] Metadata-driven configuration engine (`FieldDefinition`, `FieldPermission`, `ConfigurationVersion` publish & rollback, `ConfigurationRequest` queue)
- [x] Private document upload/download with SHA-256 deduplication, signed download tokens, CSV formula-injection guard
- [x] Fuel delivery `customFields` persistence slice (proves zero-SQL-migration custom fields)
- [x] Mock adapters for AI Provider, Email Ingestion, and Universal POS Connector (`packages/integrations`)
- [x] Async worker skeleton (`apps/worker`) + minimal verification web console (`apps/web`)
- [ ] Initialize `.git` & push to owner-controlled private GitHub repository (requires user local `git init` + private remote authorization; `.git` creation is restricted inside sandbox)

## Step 2 — Responsive Web Application & Manual Operations (Pending Founder Approval of Step 1)
- [ ] Full schema-driven forms, tables, saved views, and configurable dashboard widgets
- [ ] Smart Document Vault UI + obligations/reminders scheduler
- [ ] Fuel Delivery, Quote, and Invoice Auditor UI + two-stage reconciliation
- [ ] Workforce management (shifts, clock-in/out, breaks, timesheet approvals)
- [ ] Inventory receiving, ledger, counts, and CSV/XML dry-run import

## Step 3 — Automated Gmail, AI & Integrations (Pending Step 2)
- [ ] Gmail OAuth + Pub/Sub + forwarding webhook ingestion
- [ ] Live AI extraction provider adapter + review side-by-side UI + evaluation set
- [ ] Read-only business chatbot with tenant-scoped query tools
- [ ] Live POS adapters (after vendor authorization/documentation)

## Step 4 — Staging, Pilot & Capacitor Mobile (Pending Step 3)
- [ ] Staging deployment + restore drill
- [ ] One-store live pilot sign-off & rollout waves
- [ ] Capacitor iOS & Android packaging
