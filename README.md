# BusinessOS

Multi-location bookkeeping, fuel price & volume audit, inventory, workforce, and hybrid OCR operations platform.

## Core Modules

- **Business Overview (`overview`)**: Multi-store executive dashboard with quick-action tiles, segmented progress meters, SVG donut & grouped store comparison charts, period filters, and an actionable priority feed.
- **Receipts & OCR Bookkeeping (`ocr`)**: Upload PDFs, thermal receipts, or phone photos (including `HEIC`). Supports **Smart Tables** (`Docling + RapidOCR` via [scripts/ocr_invoices.py](./scripts/ocr_invoices.py)), **Fast Text** (`RapidOCR`), and **ChatGPT Vision** (`OpenAI`), saves structured line items in PostgreSQL (`OcrRecord`), and posts verified records into Bills & Renewals, Fuel Audit, or Inventory & Stock.
- **Fuel Audit (`fuel`)**: Track fuel deliveries, day prices, vendor invoices, gallon/BOL/tank-rise differences (`Gallons received`), overcharge checks, disputes, and recovered credits—plus a simplified delivery logging view for store staff.
- **Bills & Renewals (`vault`)**: Manage licenses, utility bills, insurance, and permits across stores with due-date tracking, reminders, renewal history, document folders, and CSV export.
- **Inventory & Stock (`inventory`)**: Monitor per-store stock balances, confirm incoming deliveries (`ReceivingView`), record physical counts and store transfers/adjustments, and preview/commit register POS CSV imports.
- **Document Inbox (`review`)**: Side-by-side original file preview and editable extraction fields, with PDF page-boundary regrouping and role-based approval into target ledgers.
- **Workforce & Shifts (`workforce`)**: Time clock (`clock_in`, `break_start`, `break_end`, `clock_out`) with offline punch queueing, shift scheduling, missed-punch corrections, timesheet generation/approval, and payroll CSV export.
- **Connections (`integrations`)**: Manage register adapters, practice-mode Gmail invoice forwarding, AI reader status, and user configuration requests.
- **Customize & Rules/AI (`founder`, `aiops`)**: Platform-admin studio for custom fields, role permissions, form sections, table columns, dashboard tiles, version rollback, AI metrics, and automated workflow rules.
- **Store Assistant (`Ask about your stores`)**: Read-only chat drawer grounded in live tenant records with quick file upload; supports natural-language Q&A when `OPENAI_API_KEY` is configured.

## UI Highlights

- **Light & Dark Themes**: Persistent `data-theme` toggle (`bos-theme` in `localStorage`) across login and workspace views.
- **Responsive Design**: Desktop sidebar, sticky glassmorphic topbar, slide-over detail sheets, universal **`+ New`** workflow launcher, and mobile bottom navigation.
- **Loading Skeletons**: Theme-aware shimmer table and list skeletons (`TableSkeleton`, `ListSkeleton`) across all dynamic data tables and queues.

## Repository Structure

```text
apps/
  api/        NestJS REST API & Swagger docs (/api/v1)
  web/        React + Vite + TypeScript frontend
  worker/     Background worker for OCR, intake, and scheduled jobs
packages/
  business-rules/   Domain calculation & audit rules
  integrations/     External & mock provider adapters
  shared/           Shared TypeScript types & schemas
  ui/               Shared UI field descriptors
prisma/             PostgreSQL schema, migrations, and seed data
scripts/            Local DB setup, embedded preview runner, and Python OCR scripts
infra/              Docker Compose and service Dockerfiles
```

## Prerequisites

- **Node.js** `>= 20.0.0` and **pnpm** (`packageManager: pnpm@12.23.0`)
- **Python 3** (optional, for local `Docling + RapidOCR` PDF/image extraction)
- **PostgreSQL / Redis** (optional for local dev—`pnpm dev:preview` runs an embedded PGlite database and in-process queue fallback)

## Quick Start (Local Development)

1. **Install dependencies and generate Prisma client**
   ```bash
   pnpm install
   pnpm db:generate
   ```

2. **Configure environment**
   ```bash
   cp .env.example .env
   ```
   Set `OPENAI_API_KEY` in `.env` if you want to enable **ChatGPT Vision OCR** and **ChatGPT Store Assistant** features.

3. **Set up Python Hybrid OCR (optional, recommended for local PDF/photo OCR)**
   - **Windows (PowerShell):**
     ```powershell
     pnpm ocr:setup:win
     ```
   - **Linux / macOS:**
     ```bash
     ./scripts/setup-ocr.sh
     ```
   Verify the OCR environment:
   ```bash
   pnpm ocr:check
   ```

4. **Start the full local stack (Embedded PostgreSQL + API + Worker + Web)**
   ```bash
   pnpm dev:preview
   ```
   - **Web App:** `http://localhost:5173/` (`Quick Dev Sign-In (Owner)` is available in dev mode)
   - **API & Swagger Docs:** `http://localhost:3001/api/v1` and `http://localhost:3001/api/v1/docs`
   - **Windows OpenAI session launcher:** `node scripts/start-with-openai.mjs --restart`

### Running with External PostgreSQL / Docker

If using Docker infrastructure from [infra/compose/docker-compose.yml](./infra/compose/docker-compose.yml):

```bash
pnpm local:setup
pnpm db:migrate
pnpm db:seed
pnpm dev
```

## Scripts & Verification

```bash
pnpm typecheck          # Typecheck all workspace packages and apps
pnpm lint               # Lint all workspace packages and apps
pnpm test               # Run all Vitest unit & integration suites
pnpm test:unit          # Run package unit tests
pnpm test:integration   # Run integration tests
pnpm build              # Build all packages and apps in workspace order
pnpm ocr:check          # Verify Python OCR toolchain
```

Web-only checks:

```bash
pnpm --filter @businessos/web typecheck
pnpm --filter @businessos/web lint
pnpm --filter @businessos/web build
```

## Hosting & Deployment

See [docs/DEPLOYMENT_GUIDE.md](./docs/DEPLOYMENT_GUIDE.md) for single-container hosting ([Dockerfile](./Dockerfile) + [render.yaml](./render.yaml)) and local production-style Docker Compose ([infra/deploy/compose.local.yml](./infra/deploy/compose.local.yml)).

## Privacy & Git Hygiene

Local `.env` files, uploaded `.pdf` documents, `.data/`, `train/`, `_ocr_output/`, and `.venv-ocr/` are excluded from Git tracking via `.gitignore`.
