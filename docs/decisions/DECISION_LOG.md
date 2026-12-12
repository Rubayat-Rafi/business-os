# BusinessOS Architectural Decision Log

| Date | ID | Question / Topic | Decision | Alternatives Considered | Owner | Impacted Modules | Verification |
|---|---|---|---|---|---|---|---|
| 2026-12-11 | ADR-001 | Customization authority (v1.0 vs v1.1 conflict) | Enforce v1.1 binding rule: ONLY `platform_admin` (founder) can create, edit, publish, or roll back fields, layouts, schemas, and inventory authority mode. Tenant owners/managers submit `ConfigurationRequest` items instead. | Org-owner self-service customization (v1.0) | Founder (v1.1) | `packages/shared`, `apps/api/src/metadata`, `apps/api/src/locations` | `step1.e2e.spec.ts` asserts `403 FORBIDDEN_FOUNDER_ONLY` |
| 2026-12-11 | ADR-002 | Database engine & zero-Docker local testability | Use PostgreSQL + Prisma 6 with composite `[id, organizationId]` foreign keys for production/CI, and `@electric-sql/pglite` + `@electric-sql/pglite-socket` for zero-Docker local setup and integration tests. | SQLite for dev (rejected: lacks `JSONB`, composite schema parity), Docker-only (rejected: Docker unavailable in current environment) | Lead Agent | `prisma/`, `scripts/local-db-setup.ts`, `tests/helpers/pg-test-harness.ts` | Integration tests run against real PGlite PostgreSQL engine |
| 2026-12-11 | ADR-003 | Password hashing & token signing | Use Node built-in `crypto.scryptSync` + timing-safe HMAC-SHA256 bearer tokens verified against live DB user/membership rows on every request. | `bcrypt` native addon (avoided native build issues on Node 26), stateless JWT without DB check (rejected: slow revocation) | Lead Agent | `apps/api/src/common/crypto.ts`, `auth.guard.ts` | Verified in `step1.e2e.spec.ts` |
| 2026-12-11 | ADR-004 | Platform admin tenant document privacy | `platform_admin` is denied tenant operational document access (`403 FORBIDDEN_SUPPORT_GRANT_REQUIRED`) unless an org owner issues an audited, expiring, revocable `SupportGrant`. | Implicit global superuser read access (violates spec Section 3 & 16) | Spec v1.1 | `apps/api/src/common/auth.guard.ts`, `organizations.controller.ts` | Verified grant + revoke cycle in `step1.e2e.spec.ts` |
| 2026-12-11 | ADR-005 | Queue & Storage local abstractions | Define `QueueService` (BullMQ when `QUEUE_DRIVER=bullmq`, DB `ProcessingJob` queue locally) and `LocalPrivateStorageService` (disk outside static routes + signed tokens, S3-compatible interface for later). | Hard-requiring Redis/S3 locally | Lead Agent | `apps/api/src/queue`, `apps/api/src/storage`, `apps/worker` | Worker processes queued job in `step1.e2e.spec.ts` |
| 2026-12-11 | ADR-006 | Fixed-point decimal arithmetic | Use `BigInt` scaled decimal helpers in `@businessos/business-rules` and Prisma `Decimal(18, 4)` serialized as strings; zero IEEE-754 float math for money/gallons. | JavaScript `number` arithmetic | Spec v1.1 | `packages/business-rules`, `apps/api/src/fuel` | `business-rules.spec.ts` |

| 2026-12-12 | ADR-007 | Composite FK referential actions in PostgreSQL | Use `onDelete: NoAction` instead of `SetNull` on optional composite foreign keys that share required `organizationId` (e.g., `[locationId, organizationId]`) so PostgreSQL never attempts to nullify `organizationId`. | `onDelete: SetNull` (triggers Prisma warning and SQL runtime risk on NOT NULL `organizationId`) | Lead Agent | `prisma/schema.prisma`, `prisma/migrations/20261212000000_step2_modules` | `prisma validate` + Step 2 integration suite |
| 2026-12-12 | ADR-008 | Two-stage fuel variance decomposition without double-counting | Compute Stage 1 `quoteVarianceAmount` separately from Stage 2 contract-baseline `priceVarianceAmount` and `quantityVarianceAmount`; never sum Stage 1 + Stage 2 into `verifiedDiscrepancyAmount`. | Summing quote variance + invoice variance (rejected: double counts exposure) | Spec v1.1 | `packages/business-rules/src/fuel.ts`, `apps/api/src/fuel/fuel-audit.controller.ts` | `business-rules.spec.ts` + `step2.e2e.spec.ts` |
| 2026-12-12 | ADR-009 | Dual inventory authority isolation | Locations configured as `external_authority` report `ExternalStockSnapshot` directly and skip ledger subtraction during POS sales import commits, preventing double-subtraction. | Single ledger model for all stores (violates v1.1 founder decision) | Founder (v1.1) | `apps/api/src/inventory/inventory.controller.ts` | `step2.e2e.spec.ts` |
- **ADR-010 (Human-in-the-Loop Review Center Posting Boundary)**: AI workers write `ExtractionRun` and `ReviewTask` (`pending_review`) rather than mutating financial tables directly. Approvals claim `pending_review -> approved` conditionally in a transaction so repeated clicks cannot double-post `FuelDelivery` or `Document` records.
- **ADR-011 (Email Forwarding Webhook Security & Parity Deduplication)**: Public forwarding webhook verifies HMAC-SHA256 signatures, strips HTML `<script>`/`<style>`/event handlers, checks tenant `allowedSenders`, and deduplicates attachments via tenant `(organizationId, sha256Hash)` identical to manual uploads.
- **ADR-012 (Read-Only Grounded Chatbot & Founder-Only Workflow Rules)**: Chatbot rejects mutation requests and cross-tenant targets (`403 FORBIDDEN_TENANT_SCOPE`), cites exact internal record IDs, and logs `ModelUsage`. Workflow rule authoring enforces `@PlatformAdminOnly()` with allowlisted triggers/actions and `(organizationId, idempotencyKey)` execution logs.
- **ADR-013 (Offline-First Attendance Queue & Automated DR Drill)**: `apps/web/src/platform/device.ts` buffers offline attendance punches cleanly with idempotent `clientEventId` replay; `scripts/backup-restore-drill.ts` verifies checksummed logical backups into a clean isolated PostgreSQL instance.

## Redesign branch `redesign/simple-ui-fuel-first` (2026-12-12)

### ADR-014 Plain screens

Every screen uses store words (Today, Inbox, Fuel, Bills & Renewals, Inventory, Workforce, Connections) and hides internal codes and enum names. Forms open in a side sheet. One blue accent and the Inter font. No dashes, check marks or emoji in screen text.

### ADR-015 Fuel check against the delivery-day price

Each invoice line is compared with the price per gallon on the delivery date. The price comes from the delivery entry or from the day-price list. A check that a person has reviewed is never overwritten by a later recheck. Day prices from websites wait until the owner names the sites and approves a written plan.

### ADR-016 Receipts as photos

Uploads take PDF, JPG, PNG, WEBP, HEIC and HEIF, TIFF, BMP, GIF, text and CSV, from a file picker or the phone camera. An iPhone HEIC photo is turned into a JPEG on the server before it is read and stored. Every other file is stored exactly as uploaded. The phone's rotation tag is applied before OCR. Files are read on the server. An AI model is used only when the admin sets a key, and a person checks every value before it is saved.

### ADR-017 Employees log fuel deliveries

New permission `fuel:delivery:log` for owners, regional managers, store managers and employees. An employee can attach a ticket photo and log a delivery at an assigned store only. Employees cannot see invoices, checks or the fuel board. Values read from the ticket photo fill empty boxes only and never replace typed values.

### ADR-018 Offline punches keep their time

A punch saved on a device without signal is sent later with the time the button was pressed. The server accepts an employee-sent time up to 72 hours old and not in the future. Older punches need a manager correction. A punch the server refuses is removed from the device and reported, so it does not retry forever. The 72-hour window is a default the owner can change.

### ADR-019 Timesheet scope

A store manager sees timesheets only for staff assigned to the stores they can open. Before this change the list returned every timesheet in the company.

### ADR-020 Honest connection status

The Connections page reports the AI setting the document reader really uses. Registers and Gmail show "Practice data" until live access is set up.

### ADR-021 Unsaved custom-field inputs removed

The extra-field inputs on the Bills & Renewals file list and on the manual stock delivery form were shown but never saved. They are removed. Columns the admin publishes still show in the tables. Saving custom values on documents needs an API change first.

