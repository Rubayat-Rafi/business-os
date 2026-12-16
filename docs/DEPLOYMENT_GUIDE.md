# BusinessOS Deployment & Hosting Guide

BusinessOS is ready for both local development (`pnpm dev:preview`) and single-click cloud hosting (Render, Railway, Fly.io, DigitalOcean App Platform, or Docker Compose).

---

## 1. Folder Organization (Python OCR + App + ChatGPT API)

All source code, OCR tools, database migrations, and deployment configs live cleanly inside this repository (zero store PDFs or local scan outputs are committed to Git):

- `scripts/ocr_invoices.py` — Hybrid Python OCR & page checker (`Docling` full-page tables + `RapidOCR` thermal strips + `PyMuPDF` scan detection), supporting batch CLI, `--single-file`, `--serve` (persistent stdio JSON worker), and `--check` (environment check).
- `requirements-ocr.txt` & `requirements-ocr-fast.txt` — Full local hybrid stack (`Docling + RapidOCR`) and lightweight cloud container stack (`RapidOCR + PyMuPDF`).
- `scripts/setup-ocr.ps1` / `scripts/setup-ocr.sh` — One-command `.venv-ocr` Python environment setup + healthcheck.
- `packages/integrations/src/document-reader/`
  - `python-ocr.ts` — Node.js <-> Python worker bridge
  - `ocr-tables.ts` — Markdown/table/column extraction into line items
  - `openai-reader.ts` — ChatGPT / OpenAI Responses API integration for both structured receipt/PDF reading (`readWithOpenAI`) and record-grounded assistant answers (`askOpenAIWithContext`)
- `apps/api/src/ocr-records/` — REST API & background queue (`OcrRecordsController`) connecting PostgreSQL `OcrRecord` storage with Local OCR (`hybrid`, `rapidocr`) and ChatGPT AI Vision (`openai`).
- `apps/api/src/chatbot/` — Read-only Store Operations Assistant (`ChatbotController`) grounded in live tenant records and enhanced by ChatGPT when `OPENAI_API_KEY` is configured.
- `apps/web/` — QuickBooks-style React UI (`OcrScannerView.tsx`, `DashboardView.tsx`, `Charts.tsx`, `FuelView.tsx`, `VaultView.tsx`).
- `Dockerfile` & `render.yaml` — Single-container full-stack production image (Web + API + Prisma migrations + Python OCR + OpenAI integration).

---

## 2. Enabling ChatGPT / OpenAI API

Set these environment variables on your host or local `.env` (never commit `.env` or API keys):

```env
OPENAI_API_KEY=sk-proj-...
DOCUMENT_EXTRACTION_PROVIDER=openai
DOCUMENT_EXTRACTION_MODEL=gpt-5.4-mini
OPENAI_CHAT_MODEL=gpt-5.4-mini
```

When `OPENAI_API_KEY` is present:
- **Receipts & OCR -> OCR Engine -> `ChatGPT AI`** uses OpenAI Responses Vision + Structured Outputs (with automatic fallback to Python OCR if unavailable).
- **Store Assistant ("Ask about your stores")** answers questions conversationally grounded strictly in your live BusinessOS PostgreSQL records.

For local Windows interactive testing with an OpenAI key:
```powershell
node scripts/start-with-openai.mjs --restart
```

---

## 3. Hosting on Render (Recommended Quick Open URL)

1. Push this branch to GitHub (`origin`). All store PDFs and `_ocr_output/` stay ignored automatically.
2. In Render, choose **New -> Blueprint** and select this GitHub repo (`render.yaml` is already configured).
3. Enter your `OPENAI_API_KEY` when prompted (optional — Python Fast OCR still works even without an OpenAI key).
4. Render builds the root `Dockerfile`, provisions PostgreSQL, runs Prisma migrations (`prisma migrate deploy`), serves the Web UI and `/api/v1` from one open HTTPS URL, and monitors `/api/v1/health`.
5. Initialize your production Founder admin once via Render Shell:
   ```bash
   BOOTSTRAP_FOUNDER_EMAIL="admin@yourdomain.com" BOOTSTRAP_FOUNDER_PASSWORD="YourStrongPassword16+" pnpm db:bootstrap
   ```
   *(Or for a synthetic demo deployment, run `pnpm db:seed` once.)*

---

## 4. Hosting with Docker Compose (Any VPS / Server)

```bash
cp .env.example .env
# Set POSTGRES_PASSWORD, AUTH_TOKEN_SECRET, STORAGE_SIGNING_SECRET, EMAIL_WEBHOOK_SECRET, and OPENAI_API_KEY
docker compose -f infra/deploy/compose.local.yml up -d --build
```
The full web app starts on port `8080` (`nginx.conf` proxies `/api/` to the API container).
