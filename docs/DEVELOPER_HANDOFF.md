BusinessOS developer handoff, 13 December 2026

The receipt extraction and fuel review implementation is on branch `redesign/simple-ui-fuel-first`. The owner requested the plans, price notifications and local review artifacts in GitHub for development. All PDFs are excluded from the current checkout and stay on the source computer.

| Repository location | Purpose |
|---|---|
| [Receiving runbook](runbooks/receiving-extraction.md) | Current behavior, configuration, database migration and remaining integration work |
| [Original extraction plan](../train/Review/Extraction-plan.md) | Findings from 149 PDF pages and the implementation sequence |
| [Interactive receiving review](../train/Review/Receiving-review.html) | Manually checked sample comparisons, source links, calculator and CSV exports |
| [Shop 1 store information](<../train/Shop 1 2950 Belle Chasse Hwy Gretna invoices/info of stores.txt>) | Store context is tracked. Eleven source PDFs containing 145 pages stay local |
| [Other supplier and price samples](<../train/latest price check>) | Two tracked price notices with separate supplier and store scopes. The four-page JK PDF stays local |
| [Fuel screenshot](screenshots/deployed-fuel.png) | Deployed local table with a labeled synthetic 200-gallon example |
| [Inbox screenshot](screenshots/deployed-inbox.png) | Local receipt review and upload controls |
| [Verification record](VERIFICATION.md) | Recorded build and test results |
| [Local example script](../scripts/create-local-walkthrough.mjs) | Creates labeled synthetic examples in the running local preview |
| [Local verification script](../scripts/verify-local.mjs) | Checks web/API health and fuel-rate database precision |
| [Python Hybrid OCR script](../scripts/ocr_invoices.py) | Docling + RapidOCR extractor, page checker (`--check`), stdio worker (`--serve`) |
| [Python OCR requirements](../requirements-ocr.txt) | Full & lightweight (`requirements-ocr-fast.txt`) Python OCR dependencies + setup scripts |
| [Production Deployment Guide](DEPLOYMENT_GUIDE.md) | Docker, Render blueprint (`render.yaml`), and `OPENAI_API_KEY` hosting guide |

Clone the repository and switch to the branch before following these commands. Use the Node version requirement in package.json and the pinned pnpm package-manager version. The project was verified locally on Windows with Node 26.13.1 and pnpm 12.23.0.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:generate
pnpm.cmd ocr:setup:win
pnpm.cmd build
pnpm.cmd dev:preview
```

The preview starts the embedded local database, applies tracked migrations and starts the API and web app. Its existing data directories are named businessos-pglite-starmike-v2 and businessos-preview-storage under the operating system temporary directory. It seeds synthetic accounts only when the database has no organization. A fresh checkout recreates this environment from source and migrations.

Open [BusinessOS locally](http://localhost:5173/?tab=fuel). The API is on port 3001 and the embedded database on port 5433. The development owner account is `owner@starmike-synth.local` with the synthetic seed password `BusinessOS-Dev-2026!`. This password comes from the existing development seed. It is not a production credential.

While the preview is running, use a separate terminal for the optional example and verification commands.

```powershell
node scripts/create-local-walkthrough.mjs
node scripts/verify-local.mjs
```

The example script uses the local API and seeds a clearly labeled synthetic supplier, a 200-gallon invoice, a 100-gallon measurement and a receipt draft. It leaves the receipt in Inbox for review. It does not import the actual store invoices into the app. Open Fuel and Inbox after the commands finish.

For a conventional PostgreSQL deployment, configure DATABASE_URL and the environment variables documented in .env.example, then run `pnpm.cmd db:migrate` before starting the services. The precision migration is in prisma/migrations/202612130001_receiving_precision. Back up an existing database before applying migrations.

Run the following checks from the repository root.

```powershell
pnpm.cmd typecheck
pnpm.cmd lint
pnpm.cmd test
pnpm.cmd build
```

OpenAI is the only paid upload reader. Enable it with the server environment variable `OPENAI_API_KEY` and select **Read with OpenAI** for each batch. The Windows preview launcher `node scripts/start-with-openai.mjs --restart` prompts for a key for one session. See [receiving setup](runbooks/receiving-extraction.md) for limits, local fallback and review. Live accuracy and billing require evaluation with authorized samples.

The actual JK invoice packet is for a different address from Shop 1. The supplied price notices also have different supplier, store and date scopes. Keep those scopes distinct during testing. The interactive HTML contains manually checked draft comparisons. Physical delivery quantities still need the manager's measurement-basis and sales confirmation.

Live supplier email, tank-monitor and POS connections require account configuration and representative exports. Contract pricing time, notice expiry, split-delivery allocations and automatic temperature conversion still need further work. The current interface supports reviewed daily rates and manual measurement entry.

All app source, migrations, scripts needed for setup, tests, dependency manifests, non-PDF samples and development plans are tracked. All PDFs are ignored. Links from the interactive HTML to source PDFs work on the source computer or after those PDFs are supplied separately. Git exclusions cover downloaded dependencies, generated builds, credentials, local databases, backups, browser profiles, caches and temporary implementation scripts. These files are recreated locally or contain machine/session state. No developer needs a copy of the browser profile or an authenticated local database to build this app.

