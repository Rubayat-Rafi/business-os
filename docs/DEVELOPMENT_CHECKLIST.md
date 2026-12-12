# BusinessOS Development Checklist

Updated against `BUSINESSOS_MASTER_SPEC_v1.1.md`.

## Status on 2026-12-12 (branch `redesign/simple-ui-fuel-first`)

This section is the current status. The older sections below are kept as history.

Built and tested on this branch:
- [x] Simple redesign of every screen, with plain words and side-sheet forms
- [x] Fuel flow: log a delivery with the day price, add or upload the invoice, check each grade against the delivery-day price, confirm, dispute, and record credit
- [x] Day-price list, entered by hand with the place it was read
- [x] Uploads from a file or the phone camera: PDF, JPG, PNG, WEBP, HEIC, TIFF, BMP, GIF, text and CSV, read on the server with OCR
- [x] Employee page to log a fuel delivery with a photo of the ticket, and a ticket photo button on each load in Fuel
- [x] Inventory with last received, last sold and last counted dates, counts, damage and transfers, and register CSV import
- [x] Bills & Renewals with due dates, reminders, paid, renew, and file preview
- [x] Workforce with time clock, offline punches that keep their time, shifts, timesheets and staff
- [x] Assistant panel that answers from store data and does not change records
- [x] 67 automated tests pass (`pnpm test`)

Needs the owner's accounts or decisions:
- [ ] Day-price websites: the owner names the sites, then a written plan is approved before any page is read
- [ ] Gmail: the owner approves Google access (OAuth) for the bills inbox
- [ ] AI reader: an API key, if the owner wants AI suggestions next to the local reader
- [ ] Live register link: API access from the register vendor
- [ ] Staging hosting for a one-store pilot
- [ ] Phone app packaging: Apple and Google developer accounts
- [ ] Merge this branch into `main` after the owner says development is complete

## Step 1 : GitHub, Database & Backend Foundation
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
- [x] Initialize `.git` & push to owner-controlled private GitHub repository (pushed to `origin/main` by founder)

## Step 2 : Responsive Web Application & Manual Operations
- [x] Responsive Desktop/Mobile Web App (`apps/web`), schema-driven custom field forms (`DynamicCustomFields`), founder-only Customization Studio (`FounderStudioView`), and versioned table/form/dashboard layouts (`PUT /api/v1/views/*`, `PUT /api/v1/dashboard/layout`)
- [x] Exception-first Owner Dashboard (`GET /api/v1/dashboard/overview`, KPIs, `requiresAttention` drill-downs, `storeComparison`)
- [x] Smart Document Vault & Obligations (`Obligation`, `ObligationEvent`, `Reminder` scheduler with dedupe keys, missing-date review routing, document versioning, paid/renewed cancellation)
- [x] Fuel Delivery & Two-Stage Invoice Auditor (`SupplierContract`, `PriceNotice`, `SupplierInvoice`, `DeliveryInvoiceAllocation`, `FuelReconciliation`, `DisputeEvent`, dispute packet export, no double-counting)
- [x] Workforce management (`Employee`, `AttendanceEvent` idempotency, overnight shift/break aggregation, missed-checkout flagging, audited manager corrections, timesheet approval & CSV export, employee own-record isolation)
- [x] Smart Inventory & Manual/Fixture POS Import (`PackageConversion` cases-to-eaches, physical receiving confirmation, `InventoryMovement` immutable ledger, physical counts, CSV/JSON preview & idempotent commit, dual `businessos_ledger` vs `external_authority` enforcement)

## Step 3 : Automated Gmail, AI & Integrations (Pending Step 2)
- [ ] Gmail OAuth + Pub/Sub + forwarding webhook ingestion
- [ ] Live AI extraction provider adapter + review side-by-side UI + evaluation set
- [ ] Read-only business chatbot with tenant-scoped query tools
- [ ] Live POS adapters (after vendor authorization/documentation)

## Step 4 : Staging, Pilot & Capacitor Mobile (Pending Step 3)
- [ ] Staging deployment + restore drill
- [ ] One-store live pilot sign-off & rollout waves
- [ ] Capacitor iOS & Android packaging


## Step 3 : AI Automation, Email Ingestion, Review Center, Rules & Grounded Chatbot (Completed & Verified)
- [x] Prisma schema & migration `20261212010000_step3_automation` (`EmailConnection`, `EmailMessage`, `EmailAttachment`, `SupplierEmailRule`, `ExtractionRun`, `ReviewTask`, `ReviewCorrection`, `ModelUsage`, `RuleExecutionLog`, `EvaluationSample`)
- [x] Email forwarding webhook (`POST /api/v1/integrations/email/forwarding-webhook`) with HMAC signature verification, HTML sanitization, sender allowlist, SHA-256 document deduplication matching manual uploads
- [x] Gmail OAuth mock connect/disconnect/cursor-recovery sync (`POST /api/v1/integrations/gmail/*`)
- [x] Grounded AI adapter (`MockAiProviderAdapter` + `OpenAiCompatibleAiAdapter`) with prompt-injection warnings and `WorkerEngine` transaction creating `ModelUsage`, `ExtractionRun`, and `ReviewTask`
- [x] Human-in-the-Loop Review Center (`GET/PATCH/POST /api/v1/review/tasks*`) enforcing atomic single-posting on approval and blocking posting while keeping evidence on rejection
- [x] Founder-only Metadata Workflow Rules (`POST /api/v1/workflows`, `POST /api/v1/workflows/:id/evaluate`) with allowlisted triggers/actions, idempotency logs, and recursion loop prevention
- [x] Read-only tenant-scoped AI Chatbot (`POST /api/v1/chatbot/query`) refusing mutations and denying cross-tenant probes with `403 FORBIDDEN_TENANT_SCOPE`
- [x] Founder AI Ops metrics & golden evaluation suite (`GET /api/v1/admin/ai-metrics`, `POST /api/v1/admin/evaluations/run`)

## Step 4 : Mobile Capacitor Abstraction, Packaging, Deployment IaC & DR Drill (Completed & Verified)
- [x] Web + Capacitor device layer (`apps/web/capacitor.config.ts`, `apps/web/src/platform/device.ts`) with offline-first attendance punch queue & metadata read cache
- [x] Step 3 & Step 4 Web UI views (`ReviewCenterView.tsx`, `AiOpsWorkflowView.tsx`, `ChatbotDrawer.tsx`) wired into `apps/web/src/App.tsx`
- [x] POS CSV & XML import parser (`parsePosCsvOrXml` in `packages/integrations/src/pos-connector.ts`)
- [x] Production container Dockerfiles & Nginx SPA/API proxy (`infra/deploy/Dockerfile.{api,worker,web}`, `infra/deploy/nginx.conf`)
- [x] Staging/production deployment runbook, pilot store rollout plan, backup/restore runbook, and executable `scripts/backup-restore-drill.ts`
- [x] End-to-end verification in `tests/integration/step3_4.e2e.spec.ts`


## Redesign Release : Production UI, Deep-Linking, Full Operational CRUD & DR Verification
- [x] Record URLs (`?tab=...&store=...&record=...&from=...&to=...`) & Today deep-links with back navigation preserving filters
- [x] Inline document previews (`GET /api/v1/documents/:id/download-url` `?inline=1` + `SourcePreviewPanel`) & desktop side-by-side Inbox (`ReviewCenterView`) with labeled scalar extraction editing and diff log
- [x] Complete Bills & Renewals (`VaultView`: `PATCH /api/v1/obligations/:id` with optimistic concurrency & deduplicated reminders, `POST /api/v1/obligations/:id/renew`, owner assignment, search, CSV export) and Fuel Audit (`FuelView`: supplier/contract/invoice editing via `PATCH /api/v1/fuel/invoices/:id`, reconciliation, dispute packet export)
- [x] Complete Inventory & Workforce (`InventoryView`: authority source badges, POS CSV preview/commit, `GET /api/v1/inventory/movements`, `GET /api/v1/inventory/imports`, atomic `POST /api/v1/inventory/adjustments`; `ScheduleView` + `WorkforceView`: shift publish/edit/cancel, attendance punch fix queue, pay-period generate/approve/CSV export)
- [x] Complete Founder Studio (`FounderStudioView`) visual editors for fields/role permissions, form sections, table columns/sort, Today dashboard widgets, role/store preview, publish/rollback, and configuration request resolution, rendered across modules via `MetadataRenderer` & `IntegrationsView`
- [x] `STORAGE_DRIVER=local|s3_compatible` SigV4 storage abstraction & full 31-table + file SHA-256 + reconciled totals DR drill (`scripts/backup-restore-drill.ts`, verified in `tests/integration/step3_4.e2e.spec.ts`)
