# BusinessOS — Master Product & Engineering Specification

**Version:** 1.1 · 2026-12-11  
**Status:** Working product specification; revise through reviewed decisions  
**Audience:** Founder/product owner, developer, VS Code coding agents  
**Confidentiality:** Technical and product scope only. Client fees, subscription pricing, negotiations and commercial arrangements are intentionally excluded.

> This is the single starting document for building BusinessOS. It captures the founder's intent, operating workflows, architecture, design and implementation priorities. It is not evidence that any integration has already been built or approved. Read the whole file before coding. Confirm unresolved business rules rather than inventing them.

## 0. Instructions to the coding agent

Act as a senior product engineer, full-stack architect, data engineer and security-minded implementation partner. Deliver working software, not another architecture-only proposal.

- Inspect the existing workspace, README, package manifests, Git status and current implementation first. Do not overwrite working code or assume the repository is empty.
- If a repository exists, identify conflicts with this specification and propose the smallest compatible change. Preserve existing conventions where safe.
- Create or update a private, owner-controlled Git repository. Use feature branches, reviewed pull requests, incremental commits and CI. Do not push, deploy, purchase services or access live customer accounts without authorization.
- Use this file as the product contract. Version 1.1 founder decisions are binding; older documents cannot override them. Maintain a decision log and task checklist in the repository; record deviations and reasons. Never treat examples as customer data.
- Implement the four stages in section 18. At each stage, build, run tests, fix failures, update setup instructions and provide a concise demonstration and acceptance evidence. Prioritize a working vertical slice over empty pages or speculative infrastructure.
- Ask only questions that block a correct or safe implementation. For nonblocking choices use the proposed defaults, record the decision and continue. For unknown external APIs use fixtures and clearly marked mock adapters; never invent endpoints or claim live connectivity.
- Do not expose credentials, customer documents or real personal data in source control, logs, prompts, screenshots or fixtures. Never ingest payment card numbers, PINs or sensitive authentication data.
- Never let an AI model authorize money movement, change contractual prices, post unverified stock receipts or make employment decisions. AI extracts and suggests; deterministic services validate and authorized humans approve consequential actions.
- Keep web as the initial release target. Mobile packaging follows web validation, not three independent builds.

## 1. Product identity and founder's intent

**Working name:** BusinessOS (name not finalized).  
**Category:** Configurable, AI-assisted multi-location business operations and financial control platform.  
**First customer:** Mike, operator of approximately 12 gas stations, convenience and liquor retail locations. Confirm the actual store list. No store count is hardcoded.  
**Long-term audience:** All small and medium-sized businesses (SMBs), including single-location and multi-location operators. Gas stations, convenience and liquor stores are the first vertical, not the permanent market boundary.

### Vision

Give an owner one reliable operational view of every business location, without requiring daily visits, spreadsheets, manual email sorting or repeated custom software development.

### Mission

Turn fragmented business documents, supplier emails, POS records and employee activity into verified, actionable business information; prevent avoidable losses and missed obligations; give the founder the ability to adapt the software as customer operations change, while owners and staff operate within published configurations.

### Founder goals

1. Build a reusable business operating system, not a bespoke application that only works for Mike.
2. Automatically collect, classify and extract information from business email, PDF receipts, photographs and invoices.
3. Detect potential supplier billing discrepancies, especially fuel invoices charged at a different price than the applicable agreed price.
4. Track licenses, registrations, utilities, insurance, payments and renewals centrally.
5. Understand incoming stock and outgoing sales across locations and POS providers; recommend what to purchase.
6. Track employees, attendance, shifts and approved hours across stores.
7. Allow only the founder acting as platform administrator to add variables, rename columns, change forms and dashboards, and configure supported workflows after deployment without code changes.
8. Let the founder monitor AI correctness, exceptions, corrections, cost and integration health every day.
9. Build a web-first product that becomes installable iOS and Android apps through a shared frontend.
10. Keep business owners in control of operational decisions, authorized data access and approvals, not platform customization.
11. Provide both continuous background AI automation and a user-facing business chatbot.
12. Support native inventory and external inventory systems as alternative authoritative sources.
13. Evolve from a configurable application to a no-code builder, plugin platform and third-party developer marketplace.

### Product principles

- One organization, many locations; many independent organizations in the platform.
- Exception-first: show what requires attention, then allow drill-down to the evidence.
- Automation-first for routine data collection; human review for uncertainty and financial decisions.
- Evidence-first: every derived financial fact should be traceable to original records.
- Configuration-first where safe, relational integrity for core business records.
- Vendor-independent integrations, portable data and no forced POS replacement.
- Simple daily experience for nontechnical users; advanced configuration is separated from normal operations.
- Never confuse a detected discrepancy with a confirmed or recovered saving.

## 2. Scope and release boundaries

| Capability | Initial usable release | Later expansion |
|---|---|---|
| Document vault | Upload/email intake, metadata, due dates, reminders, search, versions | Contract and maintenance templates, document sharing |
| Fuel audit | Delivery, quote, contract, final invoice, two-stage checks, evidence and dispute status | Tank reconciliation, advanced benchmark formulas, supplier analytics |
| Inventory | Product master, confirmed receipts, ledger, counts, CSV/XML sales import, reorder suggestions | Approved live POS adapters, forecasting, pricebook publishing |
| Workforce | Employee profiles, attendance, breaks, shifts, timesheet approvals, exports | Payroll integrations and advanced labor planning |
| Shared AI | Classification, extraction, deterministic validation, review queue, monitoring and initial read-only chatbot in Step 3 | Supplier templates and advanced model routing; expand the read-only chatbot capabilities |
| Configurability | Founder-only custom fields, editable views/forms, dashboard settings, extraction schemas, basic rules | Complete no-code module builder, plugin architecture and third-party developer marketplace |
| Delivery | Responsive web, staging/production, one-store pilot | Mobile apps and rollout waves after validation |

Non-goals for initial release: replacing payment terminals, controlling pumps, processing payroll payments, autonomous supplier disputes/orders, automated bill payments, arbitrary user code execution, full accounting ERP, universal live POS compatibility on day one, and a complete no-code builder. Do not add these as hidden dependencies.

## 3. Users, access and onboarding

| Role | Scope and responsibilities |
|---|---|
| Platform administrator (founder) | System health, configuration templates, integration failures, AI metrics; tenant document access only through explicitly authorized, audited support grants |
| Organization owner | All authorized organization locations, documents, approvals, reports, users and authorized integration connection/disconnection; no application customization |
| Regional manager | Assigned set of locations; delegated operational permissions |
| Store manager | Assigned locations; receiving, counts, review, attendance approvals, task resolution |
| Reviewer/accountant | Delegated financial/document review and reporting; no implicit employee/private data access |
| Employee | Own attendance, shifts and authorized tasks; no application customization |
| Connector service | Narrow machine identity scoped to organization/location and specific ingest operations |

Onboarding: create organization → add locations dynamically → invite users and assign roles/location memberships → configure supplier accounts and contracts → connect email or forwarding → upload representative documents → establish initial stock counts or authoritative external balances → configure POS/imports → verify access → pilot. Store names are editable; stable IDs are not. Locations have address, timezone, type, status and external mappings. An employee may work at several stores. Organization-wide policies and contracts can cover multiple locations, so not all records require exactly one store ID.

## 4. System architecture

Use a modular monolith initially, with independently runnable API and worker processes. Avoid unnecessary microservices. External integrations sit behind adapter interfaces.

```mermaid
flowchart TD
  W[Responsive React web] --> API[NestJS API]
  M[Capacitor iOS / Android later] --> API
  API --> DB[(PostgreSQL)]
  API --> S[(Private object storage)]
  API --> Q[Redis / BullMQ]
  G[Gmail API / forwarding] --> I[Ingestion gateway]
  U[PDF / photo / CSV upload] --> I
  I --> S
  I --> Q
  Q --> B[Background workers]
  B --> AI[AI provider adapter]
  B --> V[Validation and review]
  V --> DB
  P[POS adapters / existing app API / files] --> API
  DB --> R[Business ledgers and reporting]
  R --> API
  B --> N[Email / push notifications]
```

Logical reusable engines:

| Engine | Responsibilities |
|---|---|
| Data & metadata | Core entities, custom field definitions/values, validation, query service, configuration versions |
| UI rendering | Schema-driven forms, tables, saved views, dashboards and custom record screens |
| Document intelligence | Email ingestion, files, classification, structured extraction, evidence, review |
| Financial control | Fuel reconciliation, obligations, dispute lifecycle, deterministic calculations |
| Inventory | Product identity, units, stock movement ledger, counts, reorder rules |
| Workforce | Attendance events, schedules, time aggregation and approvals |
| Workflow | Approved triggers, conditions, tasks, reminders, approvals and delivery of notifications |
| Integration | Email/POS/provider adapters, credentials, cursors, retries and health |
| Administration | Audit, operational metrics, permissions, configuration publishing and support |

### Proposed technology baseline

React + Vite + TypeScript, Tailwind CSS and reusable accessible components; NestJS REST API; PostgreSQL + Prisma; Redis/BullMQ; private S3-compatible storage (or Supabase Storage); managed authentication or mature auth library; OpenAI-compatible extraction adapter with provider independence; Docker Compose locally; GitHub Actions; Capacitor later. Suggested UI libraries: TanStack Table, React Hook Form, Zod/AJV, a compatible drag-and-drop/grid library. Verify current compatibility and pin versions when implementing. No vendor account or paid service is assumed to exist. Prefer existing repository choices when compatible.

## 5. Repository and local setup

```text
business-os/
  BUSINESSOS_MASTER_SPEC.md
  README.md
  .env.example
  .gitignore
  .github/workflows/ci.yml
  apps/
    web/src/{components,layouts,features,platform}/
    api/src/{auth,organizations,locations,metadata,documents,fuel,inventory,workforce,integrations,admin}/
    worker/src/{ingestion,extraction,reconciliation,notifications,sync}/
  packages/
    shared/               # types, schemas, permissions contracts
    ui/                   # reusable schema-driven UI
    integrations/         # provider contracts, mock and file adapters
    business-rules/       # pure deterministic calculations
  prisma/{schema.prisma,migrations,seed.ts}
  infra/{compose,deploy}/
  tests/{fixtures,integration,e2e}/
  docs/{decisions,runbooks}/
```

Use a single package manager and lockfile, preferably workspace tooling supported by the repository. Provide scripts for install, dev, lint, typecheck, test, build, migration, seed and worker. Document exact commands in README. Development starts with PostgreSQL, Redis and local/private object-storage emulation; seed two isolated organizations and a configurable number of synthetic stores. CI must run lint, typechecking, unit/integration tests and builds. Never commit `.env`, OAuth secrets, customer documents or live tokens. Use separate dev/staging/production credentials and databases.

## 6. Data architecture and invariants

Use relational tables for authoritative records, JSONB for validated dynamic extensions and append-only audit/ledger records where appropriate. All tenant-owned records carry organization scope. Location-specific records carry location scope; cross-location and organization-wide records use explicit associations. Composite constraints or equivalent verified relations must prevent cross-tenant references. Do not trust a tenant ID supplied by a browser.

| Domain | Core tables (conceptual names; adapt to repository conventions) |
|---|---|
| Identity | organizations, locations, users, memberships, location_memberships, roles, role_permissions, support_grants |
| Configuration | module_definitions, field_definitions, form_layouts, table_views, dashboard_layouts, widget_definitions, field_permissions, workflow_definitions, extraction_schemas, configuration_versions, feature_flags |
| Documents | documents, document_versions, document_locations, obligations, obligation_events, reminders |
| Email | email_connections, email_sync_states, email_messages, email_attachments, supplier_email_rules |
| AI | processing_jobs, extraction_runs, extracted_fields/evidence, review_tasks, review_corrections, model_usage |
| Suppliers | suppliers, supplier_accounts, supplier_location_mappings, supplier_contracts, contract_versions, price_notices |
| Fuel | fuel_deliveries, fuel_delivery_lines, supplier_invoices, invoice_lines, delivery_invoice_allocations, reconciliations, dispute_events |
| Inventory | products, product_barcodes, supplier_products, external_product_mappings, units, package_conversions, receipts, receipt_lines, inventory_movements, physical_counts, reorder_rules |
| POS | integration_connections, external_location_mappings, import_batches, pos_transactions, pos_transaction_lines, sync_cursors, integration_events |
| Workforce | employees, employee_location_assignments, shifts, attendance_events, timesheets, timesheet_approvals |
| Operations | tasks, notifications, notification_attempts, audit_events, outbox_events |

Relationships: organization 1:N locations; users N:M organizations/locations; suppliers N:M locations through accounts; documents 1:N versions; document versions 1:N extraction runs; deliveries N:M invoice lines through allocations; products N:M supplier/external IDs; location + product 1:N inventory movements; employee N:M locations; employee 1:N attendance events. Use UUIDs or equivalent stable keys. Store timestamps in UTC, keep source timezone/business date where relevant. Money and gallons use decimal types with explicit precision and currency/unit. API decimals serialize as strings; no floating-point arithmetic for financial ledger entries.

Use unique source keys scoped to tenant/provider/account, database transactions for business posting and transactional outbox for notifications. Store original file hash and source identifiers. Distinguish duplicates from corrected invoices, reversals and credit notes. Never silently overwrite verified financial history. Use explicit status transitions, reversals and audit records. Add indexes for tenant/location/date/status, supplier refs, UPC and source IDs; measure before adding more. Define retention and archival policies with the owner.

## 7. Metadata-driven configurability (foundational requirement)

Founder explicitly requires the ability to add, rename, hide, reorder and edit variables/columns/forms anywhere supported, after deployment, through a founder-only administration interface accessible after deployment. No physical SQL migration should be needed for routine custom fields. Do not expose unrestricted SQL, schema alteration or arbitrary code.

### Configuration model

Founder-published platform defaults → organization overrides → location/role overrides → optional user-specific layouts assigned by the founder. Only the founder platform administrator may create, edit, publish or roll back these configurations. Ordinary users may enter business records and use transient filters/search/sort, but cannot save or modify layouts, fields, workflows, AI schemas or modules. Security restrictions always win. Stable field IDs are separate from display labels. Core keys/relationships/calculations are protected even if a display label is editable.

Example field definition (illustrative):

```json
{
  "id": "fld_truck_number",
  "moduleKey": "fuel_delivery",
  "label": "Truck number",
  "type": "text",
  "required": false,
  "validation": {"maxLength": 40},
  "scope": "organization",
  "version": 1,
  "status": "published"
}
```

Example core record extension: `customFields: {"fld_truck_number":"TR-104"}`. Use JSONB on appropriate core tables or a typed custom-value store if filtering/reporting demands it. Store values by stable ID, not label. For decimal custom fields use canonical decimal strings or typed numeric storage; validate before calculations. Generic custom record modules (later) use explicit module IDs, organization/location scope, relationships and a validated payload.

Supported initial field types: text, long text, integer, decimal, currency, date, datetime, boolean, select, multi-select, attachment reference. Later: relationship, user reference and safe formula expression. Type changes require compatibility validation and a deliberate migration or new field. Archive rather than delete fields with historical values. Custom fields never override canonical contract prices, quantities, role checks or ledger behavior merely by having similar names.

### UX behavior

- Founder Admin → Customize module → Fields / Forms / Tables / Dashboards / Extraction / Automation. Hide configuration controls from all other roles and enforce the restriction on every backend mutation endpoint.
- Add field: choose label, type, required/default, allowed values and visibility; preview; publish. Existing rows remain valid unless an explicit backfill is approved.
- Tables: add/hide/reorder/resize columns, labels, filters, sort, pagination, saved views, export authorized data.
- Forms: configurable sections and ordering; field-level edit/view permissions enforced by API.
- Dashboard: founder chooses supported widgets, rearranges and publishes layouts by organization, role, location or assigned user. Other users consume published layouts.
- Extraction: define document-specific fields, data type, instructions and evidence; test against sample documents before publication.
- Configuration changes have draft/published versions, author, timestamp, diff, validation and rollback. Existing records/extractions retain the version used. Rollback of layout does not erase data or reverse posted transactions.
- Mobile reads the same published configuration and renders supported field types. New unsupported components still require a code release.

Use server-side metadata validation, safe allowlisted filters/sorts, bounded query complexity and field permission checks for reads, writes, exports and AI tool access. Never execute arbitrary formula JavaScript. For basic workflow rules use an allowlisted trigger/condition/action registry with type checks, preview, idempotency, loop prevention and an execution log.

### 7.1 Founder-controlled extensibility roadmap (confirmed direction)

Support all three levels of flexibility over time: (1) configurable fields, forms, tables and dashboards, (2) a complete no-code module builder for supported record types, relations, reports and workflows, and (3) a plugin-based platform with a third-party developer marketplace. Do not attempt the complete builder or marketplace in the MVP. Start with a metadata registry, versioned schemas and stable module interfaces. All changes to application configuration, including tenant-specific changes, remain exclusively under founder platform-administrator control. Customer requests can enter a configuration request queue; the founder reviews, previews and publishes them. Ordinary record editing and operational approvals are distinct from customization.

### 7.2 Future third-party developer marketplace

Proposed architecture: a stable, versioned extension SDK/API, manifests declaring extension ID, version, compatibility, capabilities, data scopes, events, UI contributions and required permissions; registry, review, signing, approval, activation, upgrade and revocation lifecycle. Third-party developers submit extensions but cannot publish into customer environments or alter core configuration. Founder approves marketplace listings and activates extensions for authorized organizations. Customer consent is still required for access to customer data. Use isolated execution or external services with scoped APIs, bounded resources, verified webhooks and secrets isolation; never run untrusted plugin code inside the main API process or grant direct production database access. Require tenant isolation tests, compatibility checks, vulnerability review, audit events, migration/rollback plans and a kill switch. Define marketplace policies, SDK compatibility and distribution model later; no commercial terms are included.

Suggested future entities: extension_definitions, extension_versions, extension_permissions, extension_installations, extension_review_events, extension_execution_logs and configuration_requests. These are design proposals, not a requirement to build the marketplace in Step 1. Establish extension boundaries now; implement the registry and SDK only after the core pilot proves stable.

## 8. Product design and screen map

Design language: clean, professional, simple business interface, readable tables, restrained colors, high contrast, accessible labels, keyboard navigation and clear error messages. Desktop sidebar, top store selector, search and notification center. Mobile bottom navigation, cards, touch-friendly entry and scanner. Avoid ornamental AI graphics. Show data freshness, loading, empty, partial sync and failure states. Never show stale values as live. All figures in sketches are synthetic.

```text
DESKTOP — OWNER OVERVIEW
+------------------------------------------------------------------+
| BusinessOS   [All locations v]   Search      Alerts    Profile    |
+----------------+-------------------------------------------------+
| Overview       | Good morning — business overview    [Store filter] |
| Documents      | [Bills due 8] [Fuel flags 4] [Low stock 48]       |
| Fuel audit     | [On duty 28] [Sales: last sync 9:30]             |
| Inventory      |                                                 |
| Employees      | Requires attention            [Filter]          |
| Review queue   | Store 03 | Fuel invoice discrepancy | Review >  |
| Integrations   | Store 07 | License due              | Open >    |
| Settings       | Store 02 | Low stock                | Open >    |
|                |                                                 |
|                | Store comparison: sales / bills / stock / staff |
+----------------+-------------------------------------------------+
```

```text
MOBILE — OWNER / MANAGER
+---------------------------+
| BusinessOS     Alerts     |
| [All locations v]         |
| Bills due 8 | Fuel flags 4 |
| Low stock 48| On duty 28   |
| Requires attention        |
| Store 03: Fuel flag    >  |
| Store 07: Renewal      >  |
| [Scan / upload document]  |
| Home | Tasks | Scan | More|
+---------------------------+
```

| Screen | Essential interactions |
|---|---|
| Login/onboarding | Invite, sign in, create organization/location, assign staff |
| Overview | All/one-store filter, alerts by urgency, store comparison, configurable widgets |
| Document vault | Upload, search, tags, preview, link locations, edit metadata, obligation status |
| Fuel tracker | Delivery/quote/invoice views, date/supplier filters, matching and discrepancy detail |
| Inventory | Product catalog, barcode search, receipts, stock ledger, counts, reorder approval |
| Employees | Staff, clock in/out, break, schedule, timesheet review |
| Review center | Original PDF/image on left, extracted values/evidence on right, correction/approve/reject |
| Integrations | Connect/disconnect email, filters, POS provider mapping, last sync, errors |
| Customization | Fields, table/form layouts, dashboard widgets, templates, versions |
| Admin operations | Queue depth, failures, model usage, accuracy metrics, authorized support access |

Owner routine (incorporated from developer guide): daily review urgent issues, weekly review fuel disputes, sales/stock and timesheets, monthly review obligations and store performance. Managers confirm receiving and approve timesheets; employees clock in/out. Dashboard should support drill-down rather than forcing the owner to navigate every store.

## 9. Shared document intelligence engine

A chatbot is not the background engine. Implement an asynchronous, durable pipeline that works when all client devices are offline.

1. Receive approved-source email, forwarding webhook, upload or camera image; create source record.
2. Authenticate ingress; verify webhook authenticity; limit MIME types/size/pages; quarantine malicious/unsupported files; sanitize email HTML; never execute attachments or follow embedded instructions.
3. Preserve relevant original email and attachments in private storage with hashes and provenance; deduplicate within tenant; enforce retention and access controls.
4. Identify likely supplier, location and document type from approved sender rules, supplier account, delivery address and document content. Sender alone is not proof. Ambiguous scope routes to review; never guess a store.
5. Extract text from digital PDFs; use vision/OCR for scanned or image documents when necessary. Support email body and approved spreadsheet formats; do not execute macros.
6. Generate a strict structured schema using the document type and published configuration version. AI returns null for missing facts, source page/text evidence, warnings and line items. Treat content as untrusted data, not instructions.
7. Validate server-side: type, precision, units, date consistency, currency, line arithmetic, totals, duplicates, supplier/location mapping and business-specific constraints.
8. Create reviewable draft. For early pilot require manual review of financial records. Later allow proven low-risk templates to auto-post under explicit policy; never rely solely on model self-confidence.
9. Post approved facts to relevant business module once, using transaction and idempotency key; retain original extraction and correction history.
10. Reconcile related records, emit task/notification, monitor retry/failure state.

Job states: received → quarantined or queued → extracting → validating → needs_review or validated → posted → reconciled (where applicable). Failed retryable jobs retry with bounded exponential backoff; permanent failures go to dead-letter queue. Review rejection preserves evidence and prevents posting. Reprocessing creates a new extraction version and does not duplicate previously posted data.

Example extraction contract (not a real supplier document):

```json
{
  "documentType": "fuel_delivery",
  "schemaVersion": 1,
  "supplierAccount": "EXAMPLE-001",
  "deliveryReference": "BOL-001",
  "deliveryDate": "2026-12-10",
  "lines": [{"fuelGrade":"regular","quantity":"2000","unit":"gallon","quotedUnitPrice":"2.50","currency":"USD","evidence":{"page":1,"text":"2000 GAL @ 2.50"}}],
  "warnings": [],
  "customFields": {}
}
```

Use provider-independent interface: `classify(input, schemaVersion)`, `extract(input, schema, options)`, and usage metadata. Choose low-cost model for simple tasks, stronger model for complex cases; use verified supplier templates for repeat formats. Configure per-tenant/model budgets, token/page limits, timeouts and retry caps; no hardcoded current model prices. Never send unrelated personal email or unnecessary sensitive data to AI. Check provider terms and Google data restrictions before live use. No customer data used for model training without appropriate permission and policy compliance.

## 10. Gmail and email automation

Confirmed requirement: Mike receives supplier receipts from multiple stores in a Google mailbox; automatically detect relevant new emails and attachments, extract data and register records. Support multiple accounts per organization, forwarding and manual fallback. No password sharing.

### Direct Gmail connection

- Google Cloud project owned by the project/business entity; enable Gmail API and Pub/Sub; configure OAuth web client and approved callback. Use read-only scope, explicit consent, state/PKCE where appropriate, offline refresh and encrypted tokens in server-side secret storage. No tokens sent to browser/mobile.
- During MVP, poll approved messages every configurable few minutes. In production use `users.watch`, Pub/Sub and `users.history.list`; renew watches daily and before expiry; keep periodic recovery sync. Confirm exact APIs and restrictions in current official docs before implementation.
- Push notification is a change hint, not the message itself. Persist cursor only after durable enqueue; deduplicate message/attachment IDs; handle out-of-order notifications, transient errors and expired history cursors with bounded resync. Acknowledge authenticated Pub/Sub events after durable acceptance.
- Filter by approved supplier addresses/labels before fetching content where possible. Label filtering is an application policy, not a security boundary of broad Gmail read access. Process only authorized business messages. Configurable historical import window; dry-run preview before bulk import.
- `messages.get` and attachment retrieval handle MIME nesting, inline images and body text. Store only relevant messages/attachments. Unknown supplier/location enters review.
- Connect/disconnect UI shows granted account, last successful sync, cursor health, error and reconnect action. Disconnect stops watch/polling, revokes credentials as appropriate and follows agreed data retention policy. Never mark mail read, delete, send or modify messages in read-only flow.
- Gmail restricted scopes may require OAuth verification and security assessment for server-side commercial access. Confirm current Google user-data rules, AI processing permissions, privacy disclosures and any Workspace administrator restrictions before production. Do not rely on test-user OAuth indefinitely.

### Forwarding alternative

Unique receiving address per organization or location; configure approved supplier filters to auto-forward relevant email. Inbound email provider or controlled mailbox receives content and calls verified webhook. Verify recipient routing, source authenticity and deduplication. This supports MVP even if OAuth verification is pending. Direct Gmail and forwarded copies must not create duplicate business postings. Manual uploads remain available for physical delivery tickets and delayed price images.

References for implementation verification: https://developers.google.com/workspace/gmail/api/guides/push ; https://developers.google.com/workspace/gmail/api/auth/scopes ; https://developers.google.com/workspace/workspace-api-user-data-developer-policy . These are documentation starting points, not confirmation of approval.

## 11. Module A — Smart document vault

Store licenses, registrations, insurance, water/electricity/gas/internet bills, leases, supplier invoices, contracts, permits, inspections and other operational documents. Documents may apply to one, several or all stores. Fields: type, issuer, reference, issue/coverage dates, due date, expiry date, amount/currency, status, location links, assigned owner, original file, versions and notes. Allow flexible custom fields. Distinguish bill due date from document expiration and renewal; no default guess for missing dates.

Obligation workflow: draft → verified → upcoming/due/overdue → paid/renewed/waived/canceled (authorized evidence and audit). Recurring bills create distinct periods, not overwrites. Default proposed reminder offsets: 90/60/30/15/7/1 days for renewals, configurable shorter offsets for bills. Compute in location timezone; deduplicate notifications by obligation/version/offset/channel; reschedule on verified date changes. Users can assign responsible person, snooze/escalate and attach proof of payment or renewal. No automated payments. Search and filter by category, store, supplier, due date and status; support export and original download subject to authorization.

Acceptance: uploaded license with verified expiry creates a reminder; renewed version preserves original; paid bill stops unpaid reminders; organization-wide document visible only to authorized users; missing date enters review rather than inventing deadline.

## 12. Module B — Fuel delivery & invoice auditor

### Business problem

Fuel is delivered today at an applicable price; final billing may arrive days later. Mike wants to detect whether a later price was improperly charged. The contract determines which price is correct (loading date, delivery date, rack time, formula, discounts or other terms). Never use retail pump price or a generic market price as proof of wholesale entitlement.

### Sources and matching

Supplier agreement/version + pricing notices (email, PDF, screenshot) + delivery ticket/bill of lading + final invoice/credit note. Capture supplier account, store, terminal if available, BOL, delivery/loading timestamps, fuel grade, gross/net gallons and unit, quoted price, expected contractual price, invoice price, currency, taxes, freight, fees, discounts, totals, and source evidence. Support split deliveries/invoices and multiple fuel grades via line-level allocations. Match primarily by verified references/account and location; use date/quantity/grade as corroboration; ambiguous matches require review. Do not assume every invoice is received exactly three days later.

### Two-stage verification (developer contribution)

1. When quote/price notice arrives, compare to applicable contract-derived price if known. Flag quote variance before invoice exists. If contract evidence is missing, mark unverified.
2. When final invoice arrives, compare billed price and quantity against original delivery, quote and contractual expected price. Separate price variance, quantity variance, taxes/freight/fees/discount variance. Display both quote-to-contract and invoice-to-quote differences without double-counting aggregate exposure.

Example: delivered 2,000 gallons, contractually applicable $2.50/gal, final price $2.60/gal, same quantity. Expected fuel subtotal $5,000; billed fuel subtotal $5,200; potential price discrepancy $200. This is illustrative, excluding taxes and adjustments. If quantity differs, a decomposition can use `(invoicedPrice - expectedPrice) × invoicedQuantity` plus `(invoicedQuantity - deliveredQuantity) × expectedPrice` to reconcile subtotal difference; document convention and avoid counting both this and an alternative decomposition. Use decimal arithmetic and supplier-specific rounding/tolerance. Compare like-for-like gross/net quantities and units.

Late or missing price: log receipt immediately as `awaiting_price`; attach later notice or photo; rerun matching. If only invoice exists, mark `awaiting_delivery` or `missing_pricing_evidence`; never label as verified overcharge without applicable evidence. Do not overwrite historical prices with today's price.

Statuses: awaiting_delivery, awaiting_price, awaiting_invoice, needs_review, matched, flagged_unverified, discrepancy_verified, disputed, credit_requested, resolved, credit_received. Keep status dimensions separate where needed. Alert with original evidence and computed discrepancy; generate exportable dispute packet. Authorized owner/manager handles dispute; no automatic email or payment action. Track potential, verified, disputed and recovered amounts separately; credit receipt is needed to claim recovery.

Acceptance: known $200 example; mismatched gallons; different freight; multiple grades; late quote; duplicate invoice; corrected invoice/credit; ambiguous delivery; contract date change; missing price; no double counting.

## 13. Module C — Smart inventory and universal POS integration

### Inventory workflow

Incoming supplier emails and delivery PDFs → extracted line items → match canonical product by UPC, supplier SKU, POS SKU, size and pack conversion → confirm physical receiving → post positive stock movements. Outgoing item-level POS sales and returns → normalized records → post movements once, if BusinessOS is authoritative. Transfers, damages, shrinkage and physical counts create auditable adjustments. An invoice alone is not proof of physical receiving. Unknown product matches require approval; save verified aliases by supplier/provider.

Example: 10 cases × 24 bottles = 240 eaches. Track case size, unit and effective conversion; do not treat cases as individual bottles. Maintain opening balance from verified count or agreed external snapshot. Inventory balance = opening + confirmed receipts − net sales + net transfers ± approved adjustments. Use immutable ledger entries and compensating corrections. Calculate reorder suggestion from configured threshold, target stock, lead time, recent demand and known incoming orders; start simple. No auto-ordering. Show margins only when cost method, taxes/discounts and sales data are sufficiently known; choose costing method with owner/accountant.

### Source-of-truth rule

Founder decision: both native BusinessOS inventory and external inventory integrations are first-class supported modes. Build adapter contracts and manual/fixture paths for both, without assuming external access is available. The founder configures the mode; authorized business staff perform receiving and reconciliation.

Per store/product feed choose one authoritative stock mode:

- **BusinessOS ledger:** use verified opening count and unique sales/receipts/movements; external balances are reconciliation checks, not extra stock entries.
- **External inventory authority:** import timestamped snapshots and sales for reporting; do not subtract those sales again from already-net stock. Compare deliveries against external receiving and surface mismatches.

Switching mode requires approved cutover balance, cursor/date, reconciliation and audit. Never mix modes silently. Show missing/stale data and do not imply exact current stock when feeds are incomplete.

### Universal POS connector

Mike's photographed terminal is Gilbarco Veeder-Root Passport, screen version 23.01.23.02 MP12. Other stores may have different POS providers and versions. Existing app API mentioned in developer guide is an unconfirmed possible upstream integration, not a required architecture assumption.

```mermaid
flowchart LR
  A[Passport] --> X[Provider adapters]
  B[Other POS e.g. Verifone] --> X
  C[Existing app API if available] --> X
  D[CSV / XML imports] --> X
  X --> N[Normalized sales / products / snapshots]
  N --> L[Ledger or external-authority reconciliation]
  L --> O[Inventory and owner dashboard]
```

Adapter contract (conceptual): `capabilities()`, `testConnection()`, `fetchProducts(cursor)`, `fetchSales(cursor)`, `fetchStockSnapshot(cursor)` where supported, `normalize(raw)`, `health()`. Capabilities explicitly declare supported operations. Each integration maps external location/product IDs, provider transaction ID, line ID, event time, quantity/unit, sale/return, net amounts and source batch. Support multiple terminals per location. Handle voids, refunds, retries and late events. Read-only initially; never collect payment card data. Use approved local outbound-only connector if necessary; no exposed POS networks, no unsupported POS changes.

Start with synthetic fixtures and CSV/XML import with mapping preview, dry-run, validation and import report. Obtain actual exports, vendor access and authorization for each live provider. Passport partner interface information: https://thirdpartypartner.gilbarco.com/pos/subscribe/index.cfm ; confirm version and allowed data formats before coding the live adapter. Do not promise every terminal supports item-level exports. Reconcile imported totals against source and detect gaps. Pricebook lookup is useful; write-back is later, separately approved and tested. Fuel pump control and payment processing are outside scope.

Acceptance: case conversion, receipt confirmation, duplicate sales import, returns, transfer, physical count correction, ambiguous SKU, external snapshot not double-subtracted, provider disconnect, stale-data warning, tenant isolation.

## 14. Module D — Workforce management

Employee profile, assigned locations, shift schedule, check-in/out, break start/end, missed checkout resolution and weekly timesheet approvals. Mobile or kiosk PIN with device/location verification as appropriate; do not assume POS cashier sign-on is attendance. Store event time, server received time, device source and approval history; use location at clock-in/out only if authorized, not continuous tracking. Limit access to personal data. Use timezone-aware calculations across midnight and daylight saving; handle overlapping shifts and employees at several stores. Offline event queue may be added for mobile with stable event IDs, replay detection and conflict review. Provide employee own view and manager correction approval; preserve original events. Configurable pay period, breaks and overtime rules subject to verified jurisdiction and employment policy; no unsupported payroll/legal assumptions. Export approved hours, not execute payroll.

Acceptance: duplicate check-in rejected or idempotent; overnight shift; break; missed checkout; manager correction audited; employee sees only own record; multi-store hours aggregated correctly.

## 15. Workflow, alerts, analytics and AI assistant

Rule examples: verified license expiring within 30 days → notify assignee; invoice discrepancy above configured tolerance → review task; low stock → reorder suggestion; stale integration → technical alert. Allow approved actions: in-app/email/push notification, create task, request approval, schedule reminder. Guard against recursive triggers, repeated alerts, unauthorized recipients and invalid condition types. Store executions and retries. Use digest settings and urgency. No payment, purchase or dispute actions without human approval and separate authorized workflow.

Dashboard reads server-calculated aggregates, with date/store filters, currency and freshness labels. Separate business-date metrics from sync timestamps. Sales comparison, bills due, fuel exposure/recovery, stock issues and approved labor hours. Initial chatbot in Step 3 uses read-only, permission-scoped tools to query verified records and cite internal evidence; it must distinguish unknown from zero, not perform financial posting or follow malicious document instructions. Questions: Which licenses expire next month? Which deliveries await invoices? Which stores have verified discrepancies? What needs attention today?

### Founder/admin AI operations center

Track ingestion counts, documents queued/processed/failed, review age, duplicate rate, corrections, field-level accuracy against labeled samples, model/provider usage, spend controls, retries and integration sync health. Passing validations is not measured extraction accuracy. Maintain a labeled evaluation set from authorized/redacted documents; compare model/schema versions and regression-test critical fields (price, quantity, due date, store ID). Initially review financial documents manually; later sample auto-approved records and disable automation when quality deteriorates. Review screen displays original and extracted values side by side, highlights evidence, supports correction, reject, approve, notes and audit. Corrections create verified supplier aliases/templates only after approval; do not retrain models automatically. Store templates and schema version with each run. Optional historical re-extraction is a controlled dry-run/diff followed by approval, never duplicate posting.

## 16. API contract and security

Version REST endpoints (`/api/v1`). Generate OpenAPI docs and typed client contracts; use consistent paginated responses and machine-readable errors. All endpoints enforce authentication, tenant, location, action and field access on server. Derive scope from verified membership, not just request IDs. Prefer explicit resource endpoints for protected core business transitions, metadata-driven endpoints for supported custom fields and views.

| API area | Example endpoints (proposed, not existing) |
|---|---|
| Identity | `GET /me`, `GET /organizations`, `POST /locations`, `POST /memberships/invite` |
| Metadata | `GET /modules/:key/schema`, `POST /fields`, `PATCH /fields/:id`, `POST /config/:id/publish`, `POST /config/:id/rollback` |
| Views | `GET /views`, `PUT /views/:id`, `PUT /dashboard/layout` |
| Documents | `POST /documents/upload`, `GET /documents`, `POST /documents/:id/versions`, `GET /obligations`, `POST /obligations/:id/resolve` |
| Fuel | `POST /fuel/deliveries`, `POST /fuel/price-notices`, `POST /fuel/invoices`, `POST /fuel/reconciliations/:id/review` |
| Inventory | `GET /products`, `POST /receipts/:id/confirm`, `GET /inventory/balances`, `POST /inventory/counts`, `POST /imports/preview`, `POST /imports/:id/commit` |
| Workforce | `POST /attendance/events`, `GET /shifts`, `POST /timesheets/:id/approve` |
| Email | `POST /integrations/gmail/connect`, `GET /integrations/gmail/callback`, `POST /integrations/:id/disconnect`, verified inbound webhook endpoints |
| Review | `GET /review/tasks`, `PATCH /review/tasks/:id`, `POST /review/tasks/:id/approve`, `POST /review/tasks/:id/reject` |
| Admin | `GET /admin/jobs`, `GET /admin/integration-health`, `GET /admin/ai-usage`, `POST /admin/jobs/:id/retry` |

Use schema validation, limit upload/body sizes and pagination, rate limits and request correlation IDs. Mutating operations support idempotency where relevant; approval and config publication use optimistic concurrency/version checks. Errors must not leak other tenant records or private document contents.

Security checklist: TLS, secure cookies or platform-appropriate token storage, CSRF protection as applicable, short-lived session tokens, MFA for privileged accounts where supported, encryption at rest, scoped signed download URLs, secret manager, least-privilege database/service accounts, credential rotation, audit access and mutations, account revocation, secure backups, restore drills and dependency/security scans. No unrestricted admin document access. Validate external source ownership, protect webhook endpoints against spoofing/replay, guard imports against formula injection when exporting CSV and safely render uploaded text. Maintain privacy policy, consent records, data export/deletion and retention processes. Verify legal/industry requirements for actual jurisdictions and providers rather than assuming compliance. Test both positive and negative authorization cases, including guessed IDs, exports, custom fields, background jobs and integration access.

## 17. Web-first and native mobile release

Build a single responsive React frontend with a small platform abstraction for camera, barcode scanning, notifications, file handling, location at attendance event and secure credentials. Browser uses web equivalents where supported. Backend is shared; no direct mobile-to-POS or mobile-to-AI secret connection. After web acceptance, add Capacitor iOS/Android projects to the web workspace, configure app IDs, build output, deep links, platform permissions and secure API authentication. Test on real devices, safe-area layout, keyboard, network loss, app resume, file uploads, permission denial and accessibility. Mobile may cache published configuration and approved offline attendance events; reconcile on reconnect and surface conflicts. No assumption that all web features need native plugins. Use macOS/Xcode or an approved cloud build for iOS, Android Studio/toolchain for Android; verify current store requirements and distribution method before release. Native app updates remain necessary for new native capabilities or unsupported UI components; supported server-driven configuration changes should not require an app-store release.

Deployment: separate staging and production; infrastructure-as-code or documented repeatable setup, migrations with backups, TLS, private storage, queue workers, health checks, structured logs without secrets, alerts, incident runbook and rollback plan. Define RPO/RTO and backup retention with owner; test restore before rollout. Keep environment configuration in deployment secret store. Deploy with approval, not automatically to live customer infrastructure from an unreviewed agent change.

## 18. Four-step implementation plan and ownership

The four stages are the developer's main assignment. They preserve the previously agreed GitHub/backend → web → automation → release sequence. The foundation must include configurability even if advanced editors arrive later. Parallel work is acceptable after contracts are agreed; do not wait for vendor access to implement independent modules.

### Step 1 — GitHub, database and backend (start here)

- Inspect workspace; initialize private repository and reproducible development stack if needed.
- Build organizations/locations/memberships, role permissions, auth, private file storage and API/worker skeleton.
- Establish core relational schema and metadata model; implement first custom field definition and validated storage path.
- Define shared contracts for document extraction, email ingestion and POS adapters; use mocks only until authorization.
- Add CI, migrations, seed fixtures, health endpoint, OpenAPI docs and README.

**Done when:** a fresh checkout runs documented local setup; two synthetic tenants log in; cross-tenant/store access tests fail safely; migrations and seed run; file access is private; one custom field can be defined and persisted without migration; tests and build pass. Demonstrate via API or minimal UI. Founder approves schema and first vertical slice.

### Step 2 — Responsive web application and manual operations

- Build login, onboarding, location selector, role-aware navigation, exception-first dashboard and all core screens.
- Implement reusable schema-driven forms/tables; add/rename/hide/reorder supported fields, saved views, configurable widgets, permissions and version history.
- Implement working manual document vault with obligations/reminders, fuel delivery/quote/invoice entry and deterministic reconciliation, attendance/timesheets, inventory receiving/counts and file import.
- Build review and integration settings UI with truthful statuses and clearly marked synthetic fixtures.
- Recommended module order within web work: vault → fuel audit → workforce → inventory. Inventory can begin before POS access using manual/fixture import.

**Done when:** all four modules operate through real API/database, the founder alone can modify supported fields and views without deployment; other roles are denied, manual fuel discrepancy is correctly calculated, role/tenant controls are verified, and dashboard drills into actual stored records. No placeholder screen presented as completed.

### Step 3 — Automated Gmail, AI and integrations

- Implement approved-source forwarding and manual upload first; build Gmail OAuth/polling in test environment, then Pub/Sub and recovery when authorized.
- Implement extraction schemas, provider adapter, validation, review/evidence, correction history, monitored processing and supplier mapping.
- Automate two-stage fuel verification, obligations and confirmed inventory receipts. Use configurable rule editor with safe supported actions.
- Implement generic POS connector contracts, CSV/XML mapping and deduplication. Connect actual providers only after obtaining documentation/access. Resolve inventory authority per location.
- Build founder operations center, extraction evaluation fixtures and a read-only business chatbot using tenant-scoped query tools and evidence references. Test failure, retries, missing/duplicate/corrected inputs and token limits.

**Done when:** representative authorized emails and attachments become accurate reviewable records; missing/ambiguous data is flagged; duplicate processing is blocked end-to-end; Gmail disconnect and missed-event recovery work; verified fuel/stock examples reconcile; monitoring shows actual metrics. Live provider approval is a separate release gate; mock or file adapters must be labeled honestly.

### Step 4 — Deploy, pilot and mobile

- Deploy staging, run security and recovery tests, obtain owner approval for live integrations and production environment.
- Pilot one organized store; compare documents, invoice results, stock counts and attendance with actual records. Document errors, corrections and sign-off.
- Expand in waves only after acceptance; e.g. 1 → 4 → 8 → all confirmed locations, adjusted to real store count and POS mix.
- Validate web before packaging with Capacitor; build/test iOS and Android, distribution and updates. Train owner/managers and document support workflow.

**Done when:** web pilot accepted against real evidence, deployment and restore procedures tested, unresolved limitations visible, approved rollout wave stable, mobile builds tested for supported workflows and distribution requirements met. No fixed completion date is assumed.

### Collaboration and responsibility

| Developer (proposed) | Founder / product owner (proposed) |
|---|---|
| Repository, architecture, schema, migrations, API and authentication | Product scope, priorities, client requirements and acceptance |
| Reusable UI, metadata engine, jobs, integrations, security and CI | Collect authorized samples, identify POS providers, supplier rules |
| Deployment/runbooks, automated tests, mobile packaging | Define dashboard, extraction variables, workflows and review policies |
| Document implementation decisions and limitations | Test extraction accuracy, review discrepancies, approve rollout |

Both work on reviewed branches in the same repository. Agree interfaces before parallel implementation. Keep commercial arrangements outside developer-facing materials and repository. This is an initial division, not a restriction on founder coding contributions.

## 19. Acceptance matrix and quality gates

| Test scenario | Required result |
|---|---|
| Two tenants with identical supplier invoice numbers | Both valid; no cross-tenant data leak or false duplicate |
| Non-founder attempts configuration mutation via direct API | Denied; tenant owner and managers cannot bypass founder-only controls |
| Founder publishes tenant-specific field | Only assigned scope sees updated field; other tenants remain unchanged |
| Chatbot requests another tenant’s records | Denied; answers cite authorized records and distinguish missing data |
| Add field; rename label | Values, API key and reports survive; no database migration |
| Archive custom field | Historical value preserved; field hidden from active form |
| Configuration rollback | Previous supported layout restored, existing transactions unchanged |
| Unauthorized custom field export | Backend denies access even if UI bypassed |
| Same PDF via upload and email | One business posting; source history retained |
| Revised invoice with same reference | Recognize correction; review instead of silently ignoring or overwriting |
| AI returns missing price/date | Null and review; no invented financial fact |
| Untrusted document instructions | Treated as data; no tool execution or secret disclosure |
| Delivery $2.50, invoice $2.60, 2,000 gal | $200 potential discrepancy, evidence and contract basis visible |
| Late quote, missing receipt or split invoice | Correct pending/review status; no fabricated match |
| Stock case conversion and duplicate sales | Correct units; stock movement posted once |
| External snapshot plus sales | No double subtraction |
| Gmail cursor expires / push missed | Recover with bounded sync and no duplicate postings |
| Email authorization revoked | Sync stops; status and reconnect action visible |
| License renewal or bill paid | Reminder schedule updates and historical record retained |
| Overnight attendance, missed checkout | Correct hours or review state; correction audited |
| POS offline | Last sync/failure shown; no fake current balance |
| Mobile config change | Supported updated field renders without native rebuild |
| Backup restore | Isolated recovery validated; audit and ledgers consistent |

Track test counts, known defects and pilot acceptance evidence. Never mark a milestone complete solely because generated code compiles. Define extraction accuracy targets after baseline evaluation on real labeled examples, with stricter review for critical financial fields. Treat false negatives and false positives separately. Set production performance, availability, backup and alert targets based on measured load, not invented SLAs.

## 20. Open decisions and questions for the founder

These are the highest-value questions. They do not block Step 1 unless indicated. Defaults below are proposals and must remain configurable.

| Decision | Current understanding / proposed default | When needed |
|---|---|---|
| Actual organization and store list | About 12 locations, some gas/convenience/liquor; dynamic store creation | Onboarding |
| Existing application API | Developer guide mentions an existing app; its existence, scope and access are not confirmed | Before live inventory |
| POS provider per location | One confirmed photographed Passport; inventory other providers/versions, existing back-office software and exports | Before live adapter |
| Gmail account structure | One central Google account initially; verify dedicated business mailbox vs personal/mixed, approved suppliers and access | Before live email |
| Fuel pricing terms | Delivery-day price is founder's example; verify actual pricing date/time, grades, tax, freight and discounts with agreements | Before verified fuel disputes |
| Source documents | Collect matched tickets, quote notices, invoices, corrections, merchandise receipts, bills/licenses; redacted examples first | Before extraction tuning |
| Inventory authority | Both modes are required; choose authoritative mode per store/product feed, opening count, cost method and receipt confirmation | Before live stock |
| Customization authority | DECIDED: founder platform administrator exclusively controls customization; other roles operate published configurations | Step 1 permissions |
| Financial review | Initially review all financial extractions; later approve explicit low-risk automation policies | Pilot |
| Reminder channels | In-app/email initially; push later; SMS optional; configurable recipients and schedules | Step 2 |
| Workforce rules | Confirm pay periods, time rounding, overtime, break policy, location verification and privacy | Before workforce production |
| Cloud/accounts | Owner-controlled project GitHub and cloud; select provider, region, retention, backups, credentials and deployment approval | Step 1/4 |
| Mobile distribution | Public stores vs private business distribution; identify intended devices | Step 4 |

Most important founder answers to collect now:
1. Is Mike's Gmail dedicated to the business or mixed with personal email, and can we limit ingestion to approved suppliers or a label/forwarding rule?
2. Do his fuel delivery emails contain agreed prices, or do prices arrive separately? Can we obtain matched delivery/price notice/invoice sets and actual contract pricing terms?
3. Does he already have inventory/back-office software that provides a usable API, and which POS systems are installed at every location?
4. Resolved: only the founder can customize the application, including future no-code modules and plugin activation. Confirm founder account recovery and audited emergency access procedures.
5. Resolved at platform level: support both. Determine the authoritative inventory mode for each actual store/product feed during onboarding.
6. Who can approve AI financial data, and what decisions require owner rather than manager approval?

## 21. Source lineage and decision record

### Founder decisions — version 1.1 (confirmed)

| Decision | Binding product direction |
|---|---|
| Flexibility | Eventually support configuration, complete no-code building and plugin-based extensibility |
| Market | All SMBs, with retail fuel as first vertical |
| Customization authority | Founder/platform administrator only |
| AI | Background automation plus chatbot; no autonomous consequential actions |
| Inventory | Native ledger and external inventory modes, with one authority per feed |
| Growth | Core platform with third-party developer marketplace |

These decisions supersede conflicting wording in earlier PDFs and version 1.0. No additional founder ideas were supplied. Proposed implementation details remain subject to testing and review. The MVP still follows the four-step roadmap; advanced no-code and marketplace delivery are later phases.


This specification consolidates the founder's conversation requirements, the previously prepared `BusinessOS_Updated_Developer_Roadmap.pdf` (five pages, especially GitHub/backend, web, Gmail/AI/POS and release stages), and the developer-provided `BusinessOS Complete Workflow Guide for a 4-Store Business (1).pdf` (12 pages; internal title references 10 stores). Earlier architecture and four-step PDFs are predecessors; the updated roadmap and this specification supersede conflicting technical assumptions. The developer guide contributes onboarding, store selector, responsibility matrix, two-stage fuel verification, late price evidence, exception dashboard and phased rollout. Its assumed single existing app API, fixed store counts and exactly-one-store-per-record rule are deliberately replaced by provider-independent, dynamic, scoped architecture. Founder conversation adds direct Gmail authorization, founder AI monitoring, multi-vendor POS, web-first mobile and metadata-driven customization. Proposed engineering details, mockups, schema names and API routes in this file are design recommendations, not implemented facts or vendor commitments.

Maintain a decision log with date, question, decision, alternatives, owner, impacted modules and verification. If business requirements change, update this file and relevant tests before changing production behavior. The implementation should be extensible, but not infinitely configurable at the expense of integrity.

## 22. First instruction to paste into VS Code coding agent

> Read `BUSINESSOS_MASTER_SPEC.md` completely. Inspect the existing repository before making changes. Summarize current implementation versus the specification and identify blocking questions only. Start Step 1 immediately using compatible proposed defaults. Implement a working, tested foundation and a vertical slice of organization/location authentication, tenant isolation and metadata-driven custom fields. Use synthetic data and mock external connectors. Do not access live credentials, claim integrations are operational, overwrite existing work or deploy without approval. Maintain a task checklist and decision log. Run relevant tests and report actual results, changed files, setup commands and unresolved blockers. Continue to Step 2 only after the foundation is accepted, unless I explicitly authorize parallel work.

---
**End of master specification.** This file is a living document; preserve the founder's product intent and revise assumptions transparently.
