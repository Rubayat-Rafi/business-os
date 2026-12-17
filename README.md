# BusinessOS

QuickBooks-inspired multi-location operations, fuel audit, and hybrid OCR bookkeeping platform.

## Core Modules & AI

- **Receipts & OCR Bookkeeping (`Receipts & OCR` tab)**: Upload PDFs, thermal receipts, or phone photos (`HEIC` supported). Runs Python Hybrid OCR (`Docling + RapidOCR` via [scripts/ocr_invoices.py](./scripts/ocr_invoices.py)), `Fast Text` (`RapidOCR`), or **ChatGPT Vision (`OpenAI`)**, saves structured line items in PostgreSQL (`OcrRecord`), and posts verified transactions to Bills & Renewals, Fuel Audit, or Inventory & Stock.
- **ChatGPT-Connected Store Assistant (`Ask about your stores`)**: Answers operational questions grounded in live tenant records (`OPENAI_API_KEY` enables natural-language answers via ChatGPT).
- **Visual Business Overview & QuickBooks Workflow**: Interactive SVG financial charts (Donut Breakdown, Store Comparison Bar Chart, Proportional Status Meter Bars) and a universal **`+ New`** workflow menu.
- **Privacy & Hygiene**: All local `.pdf` files, `train/`, `_ocr_output/`, `.venv-ocr/`, `.data/`, and `.env` secrets are excluded from Git tracking.

## Quick Start (Local Development)

```bash
pnpm install
pnpm db:generate

# Setup Python Hybrid OCR (Docling + RapidOCR)
# Windows:
pnpm ocr:setup:win
# Linux / macOS:
./scripts/setup-ocr.sh

# Run local app + API + embedded PostgreSQL
pnpm dev:preview
```
- Web App: `http://localhost:5173/` (`Quick Dev Sign-In (Owner)` button available in dev mode)
- API & Swagger: `http://localhost:3001/api/v1` (`/api/v1/docs`)
- Local OpenAI session launcher (Windows): `node scripts/start-with-openai.mjs --restart`

## Cloud Hosting & Deployment

See [docs/DEPLOYMENT_GUIDE.md](./docs/DEPLOYMENT_GUIDE.md) for single-container hosting (`Dockerfile` + `render.yaml`) and Docker Compose (`infra/deploy/compose.local.yml`).

## Verification

```bash
pnpm ocr:check
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```
