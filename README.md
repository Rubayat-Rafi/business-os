# BusinessOS

QuickBooks-inspired multi-location operations, fuel audit, and hybrid OCR bookkeeping platform.
Authoritative specification: [BUSINESSOS_MASTER_SPEC_v1.1.md](./BUSINESSOS_MASTER_SPEC_v1.1.md).

## What Is Included

- **Receipts & OCR Bookkeeping (`Receipts & OCR` tab)**: Drop multi-page PDFs, thermal slips, or phone photos (`HEIC` supported). Runs Python Hybrid OCR (`Docling + RapidOCR` via `scripts/ocr_invoices.py`), `Fast Text` (`RapidOCR`), or **ChatGPT Vision (`OpenAI`)**, extracts editable columns & line items into PostgreSQL (`OcrRecord`), and posts verified bills/fuel/inventory straight to your books.
- **ChatGPT-Connected Assistant (`Ask about your stores`)**: Answers operational questions grounded in live store records, fuel discrepancies, due bills, inventory, workforce shifts, and pending OCR receipts (`OPENAI_API_KEY` enables ChatGPT natural-language synthesis).
- **QuickBooks-Style Visual Business Overview**: Interactive SVG Donut Breakdown, Store Comparison Bar Chart, Proportional Status Meter Bars, and one-click **`+ New`** workflow launcher.
- **Zero PDFs Committed**: `.gitignore` excludes all `.pdf` files, `.venv-ocr/`, `.data/`, `.env`, and `_ocr_output/` directories so sensitive store documents stay local.

## Quick Start (Local Windows / macOS / Linux)

### 1. Install Node & Python OCR dependencies
```bash
pnpm install
pnpm db:generate
# Optional (recommended for local Hybrid PDF & Image OCR):
# Windows:
pnpm ocr:setup:win
# Linux / macOS:
./scripts/setup-ocr.sh
```

### 2. Run Locally (Zero-Docker Embedded PostgreSQL)
```bash
pnpm dev:preview
```
- Web App: `http://localhost:5173/` (includes **Quick Dev Sign-In (Owner)** in dev mode)
- API + Swagger: `http://localhost:3001/api/v1` (`/api/v1/docs`)
- Dev seed account: `owner@starmike-synth.local` / `BusinessOS-Dev-2026!`

To run locally with OpenAI / ChatGPT API enabled on Windows:
```powershell
node scripts/start-with-openai.mjs --restart
```

## Production Hosting & Deployment

See [docs/DEPLOYMENT_GUIDE.md](./docs/DEPLOYMENT_GUIDE.md) and [docs/DEVELOPER_HANDOFF.md](./docs/DEVELOPER_HANDOFF.md):
- Single-container cloud deploy: `Dockerfile` + `render.yaml` (`SERVE_WEB=true`, automatic Prisma migrations, Python OCR, and OpenAI support).
- Multi-service Docker Compose: `infra/deploy/compose.local.yml`.

## Verification Commands
```bash
pnpm ocr:check
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```
