# BusinessOS | Shop 1 receiving and fuel plan

**Decision record · 12 December 2026 · Private working copy**

Open [Receiving review](Receiving-review.html) in a browser. The tables are local transcriptions and examples. CSV exports contain draft data. Keep the folder structure intact for the source links. The report does not update BusinessOS.

## Decision

Buy document recognition for hard scans after testing it on approved examples. Keep the original files, simple text readers, validation, corrections, store matching and gallon calculations in BusinessOS. Start with **Amazon Textract AnalyzeExpense** for scanned merchandise invoices and receipts. Keep the service behind a provider interface. Do not train a model or sign a long contract on this evidence. The app and database can remain local. A cloud reader still sends selected document content outside the store.

| Route | Use | Decision criterion |
|---|---|---|
| Existing PDF reader, local rules and Tesseract | Good digital PDFs, pasted messages, offline fallback | Keep when all required fields have page evidence and arithmetic checks pass. Route uncertain results to review. |
| [AWS expense extraction](https://docs.aws.amazon.com/textract/latest/dg/invoices-receipts.html) | Merchandise headers and line items including quantity and unit price | First paid test. Measure corrected minutes per invoice and page coverage. No accuracy assumptions. |
| Vision model with [structured output](https://developers.openai.com/api/docs/guides/structured-outputs) | Compare on difficult slips, handwriting and mixed layouts | Add only if it reduces corrections at acceptable cost. Require nullable fields and source references. A valid output shape can contain wrong numbers. |
| Custom OCR or model training | Repeated unresolved layouts | Revisit only after collecting a representative, permissioned set of corrected documents and measuring the remaining manual cost. |

[AWS’s Oregon pricing example](https://aws.amazon.com/textract/pricing/) uses $0.01 per AnalyzeExpense page in the first million. At that rate, 131 merchandise pages cost about **$1.31** per pass. Even 149 pages cost $1.49. A monthly 1,000 pages costs $10 for one pass before retries, cloud storage, other services and staff time. Those estimates exclude vision model use. Compare cost per **approved invoice**, including corrections. No paid service was tested here.

## What the local test found

The sample contains 12 PDFs (149 pages) and three text files. All PDFs include a text layer, some severely corrupted. There are ten merchandise packets (131 pages), 14 pages of loading tickets and tank slips, and a four-page JK PDF. There were no standalone phone photos to test. Get real JPEG/HEIC examples before claiming photo support is reliable.

Ran the current source functions `readDocument` and `findFields` directly, once per original file. This measures the local reader before any optional AI, user correction or posting. All 12 returned `pdf_text` without reader warnings.

| Input | Current output | Check against source |
|---|---|---|
| JK Petroleum | One result, invoice “Customer”, total 2.55 | Four invoices, five product lines, $94,758.11 payable in aggregate. Page 1 alone is #476902 for $21,658.14. Ship-to 9850 LA 23. |
| NOLA Tobacco combined | Total 1 for the packet | Pages 1–3 form #55988. 27 items $2,000.21, fee $5.00, credit −$7.96, due $1,997.25. Preserve the sign and review wrapped descriptions. |
| Frito Lay | Fuel invoice, 80 rows | Merchandise. Page 2 continues page 1. A packet can hold many invoices. |
| Southern Glazer / Wines Unlimited | License | Require invoice-specific evidence and check the document boundaries. |
| Shop 1 fuel packet | One delivery with unreadable BOL reference | Five candidate drops and nine product rows. Page 1 contains two tank readings. Pages 3–4 and 6–7 are in reverse time order. |
| Two price notices | Other / fuel delivery | Two different suppliers and scopes. Neither establishes a Shop 1 rate for these earlier drops. |

## Build sequence

### 1. Make intake reliable before adding an API key

- In `apps/api/src/intake/intake.controller.ts`, require a confirmed store or an unassigned intake queue. The current fallback can choose the first permitted location. Validate the ship-to and customer account against approved store aliases. A mismatch must block assignment even when a folder suggests a store. Respect organization and store permissions throughout.
- Keep immutable originals and a content hash. Acknowledge uploads immediately with processing progress. Queue work by document version and page. Display every page, including unreadable, skipped and failed pages. Allow retry, rotate, crop, combine and split. Retain the original page index and region when two receipts share a page.
- In `packages/integrations/src/document-reader/read-document.ts`, replace the whole-file 25-letter test with per-page quality checks. Evaluate required labels, numeric plausibility, broken words, row consistency and totals. The current fallback OCR reads at most three pages. Process bounded batches until every page is accounted for.
- Split on changes of invoice number, account, supplier and page numbering. Join continuations even when they contain only totals or credits. Allow reviewers to correct boundaries. Never silently drop line 81 as the current `find-fields.ts` cap can do. Paginate within an invoice.
- Build a regression set from reviewed examples. The derived review files and non-PDF notices in train/ are tracked for the developer handoff. All source PDFs stay local and are ignored. Keep runtime records out of logs. Use synthetic equivalents in CI.

**Exit test** — 149 of 149 pages accounted for. JK produces four drafts. NOLA pages 1–3 stay together. No assignment of 9850 LA 23 or Independence records to Gretna.

### 2. Make it easy to edit, then test the managed reader

1. In Inbox, choose the store, drag a packet or take a picture, then review proposed document groups. Present the scan beside editable fields. Selecting a number highlights the original region. Offer keyboard navigation, add/remove rows, undo and a visible totals check. Reuse `ReviewCenterView` and `SourcePreviewPanel`.
2. Store vendor, ship-to, invoice number as text, date, due date, subtotal, tax, discounts, fees, deposits, credits and total. Item rows need printed description, SKU/UPC as text, quantity, case/each unit, pack size, rate, extension and optional internal product. Keep ambiguous flavors and units unresolved. A delivery surcharge or “fuel charge” on merchandise never creates a fuel drop.
3. Extract evidence per field including page, region, original text, method, confidence if available, and correction history. Block posting on missing required values, duplicate candidates or unexplained totals. Compare all extended amounts with totals to the cent after supplier rounding. Show credits separately. Require a person to approve before payables or inventory change.
4. Add a document extraction adapter in `packages/integrations`. Current intake supplies at most 12,000 characters of text to the optional extractor when text exists. Buying a key alone leaves image reading and page splitting unresolved.
5. With the owner’s approval for third-party processing, try selected rendered pages through the [single-page route](https://docs.aws.amazon.com/textract/latest/dg/limits-document.html) within size limits. Reassemble results using local page IDs. [Asynchronous expense processing](https://docs.aws.amazon.com/textract/latest/dg/API_StartExpenseAnalysis.html) requires S3. Use it only with approved private storage, restricted access and a deletion schedule. Allow local-only processing, retry limits, duplicate suppression, a spending cap and manual fallback.
6. Compare the same examples locally and through the approved provider. Include different vendors, poor scans, one credit, a long packet, small receipts and held-out new photos. Track exact invoice ID, total, grade and gallon accuracy, correct row counts, missed credits, wrong stores, review time and cost. Use a proposed target of halving median correction time, zero silent page loss and zero cross-store matches in testing. Keep manual review for every posting.

### 3. Add the fuel differences table to the existing Fuel screen

Show all differences in the table. **No urgent alerts, automatic tolerance, or hidden small discrepancies.** Filter by store, supplier, date, grade and evidence status. Expand a row to see the source documents and calculations. Export the filtered rows. Use a dash with the reason for unknown values. Keep overages visible and never offset one product against another.

| Delivery | Product | Billed gal | BOL gross / net | Receipt evidence | Received gal | Billed − received | Gap % | Price check |
|---|---|---:|---|---|---:|---:|---:|---|
| Dec 7, Shop 1 | Regular | — | 7,725 / 7,674 | Tank rise 7,590, sales unverified | — | — | — | Missing applicable rate |
| Illustration | Regular | 200 | — | Confirmed measurement | 190 | +10 | +5% | Pending |
| Illustration | Regular | 200 | — | Confirmed measurement | 100 | +100 | +50% | Pending |

**Evidence options** — permit invoice only, BOL only, automatic tank gauge delivery report, paired inventory slips plus metered sales, independently measured ticket, or documented manual reading. Make the source and its status visible. A supplier’s “Delivered” column is still a supplier assertion. When only billing and loading records exist, show their difference separately and leave physical receipt unknown.

- Match by tenant, confirmed store, supplier or approved trading relationship, BOL/ticket ID, product, delivery window and allocation. Resolve ambiguous matches manually. In `apps/api/src/fuel/fuel-flow.service.ts`, remove closest gallons as an automatic match in `findDeliveryFor`. It can hide the discrepancy being investigated. Support partial drops, multiple compartments and split invoices. Never count both blended product and its components.
- Preserve BOL gross, BOL net at the printed reference temperature, invoiced basis and monitored basis separately. Check whether a tank report already accounts for dispensing. Do not add sales twice. Confirm that all sales and readings use compatible bases and clocks. Where needed map blended POS sales to the source tanks.
- For paired readings, estimated receipt = after − before + metered sales + other outflows − other inflows over the same interval. Use actual gallons, with an explicit zero when none sold. Hold unknown sales or overlapping movements for review. Use a direct verified receipt when available.
- Compute signed gap = billed − comparable received. Gap % = 100 × gap / billed for positive billed quantities. Positive means less received, negative means more. Show billed versus allocated BOL and BOL versus tank separately. Handle returns as credits. Never call a provisional gap a confirmed loss.
- In `packages/business-rules/src/fuel-prices.ts`, calculate volume even without a rate. The existing no-price path returns zero differences. Keep missing values null. Show price variance independently even if it offsets a volume gap. Show estimated value only with a confirmed comparable rate and label the basis.

### 4. Handle midnight notices and database changes

- Accept paste, text file and manual entry immediately in the design. Add approved email import later. Store received time, effective start/end, local timezone, supplier, account, store scope, terminal, product code, octane, ethanol content, freight, tax, fees and source. Keep revisions. Confirm whether the supplier contract uses order, loading or delivery time. Use America/Chicago for the Louisiana store view and confirm the notice timezone. Never choose a rate just because it resembles the invoice.
- JK’s Dec 12 notice has two premium entries. Preserve $2.6791 and non-ethanol $3.8829 separately. The current grade normalizer merges both. Confirm which components JK includes. The Independence quote has five decimals including freight and tax. Compare base with base or delivered price with delivered price.
- Extend `prisma/schema.prisma` additively. Reuse DocumentVersion, ExtractionRun and ReviewTask with page/region evidence and document groups. Link individual drafts to source ranges. Add tank observations with timestamp, tank, grade, method, basis, quantity, evidence and reviewer. Keep BOL quantities on FuelDeliveryLine distinct from physical receipts. Allow unknown quantities. Record per-drop allocations and separate volume and pricing results on FuelReconciliation.
- Extend PriceNotice with product identity, scope, validity and components. Widen unit rate columns and fixed-point parsers from four to at least six decimal places throughout invoice, quote and calculation paths. Preserve source precision. Do not reconstruct lost decimal places or label historical ticket quantities as verified receipts. Deduplicate imports by tenant and file hash, check invoice duplicates by supplier, account and invoice identifier, and preserve corrections as revisions.
- Back up locally, test migrations on a copy, compare historical totals, and enable the new reader per store. Keep existing reviews accessible. Verify retry idempotence, role boundaries, no cross-store leakage, no outbound calls in local-only mode and no automatic financial posting.

### 5. Confirm with the manager during one complete delivery

Collect one matching Shop 1 invoice, its BOL, price notice, tank delivery report or before/after slips, and the POS gallons sold for that exact interval. Confirm the tank monitor model, gross/net setting, whether it adjusts for sales, grade mapping, any split loads and who can approve corrections. Verify one delivery manually against the table before rolling out to other stores. Obtain a sample export from Passport or the actual POS at this site. Keep manual entry available if an export is unavailable.
