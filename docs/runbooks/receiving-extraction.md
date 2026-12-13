# Receipt extraction and gallons received

Implemented on 13 December 2026.

Run `pnpm build`, apply `pnpm db:migrate` against the chosen database and restart the API and web app. The API consumes its durable packet upload queue. The separate worker ignores those jobs. Originals are saved before queue processing and remain in private storage. Interrupted processing becomes a visible failure after 30 minutes. A user can explicitly re-upload to retry. Successful duplicate files open the existing review before another provider request.

Local extraction is the default. Set DOCUMENT_EXTRACTION_PROVIDER=aws_textract and AWS_REGION with the standard AWS SDK credentials to enable the optional expense reader. Each upload must select cloud processing. DOCUMENT_EXTRACTION_MAX_PAGES defaults to 40. DOCUMENT_EXTRACTION_DAILY_PAGE_LIMIT defaults to 500 per organization and UTC day. Reservations include failed attempts. Each page can have one SDK retry for transient errors, so AWS billing can exceed the reserved page count. Use AWS account spending controls as well.

The SDK renders and sends one page per request. It preserves the page reference in field and row evidence. Results suggest invoice groups and merge continuation pages. Reviewers can replace the grouping before any sibling review has been approved. Grouping changes discard unsaved or previous corrections for that packet. The source preview opens at the group’s first original page. Local extraction tracks every page and exposes unreadable pages. Neither OCR confidence nor JSON formatting proves a value correct.

Inbox supports editable fields, invoice rows, credits and inventory product mapping. Confirm ship-to, supplier units, dates and totals before approving. Receiving store selection is required. The original printed description and corrected inventory SKU mapping serve different purposes. Editable invoice rows preserve purchase evidence. Existing inventory posting still requires product SKU and case quantity mappings. Pack and flavor details require human confirmation.

Gallons received is the default Fuel tab. It shows supplier quantities and independent observations separately, with product and supplier filtering and CSV export. The existing period and store filters apply. Each delivery can record gross and net BOL quantities, before/after tank readings and sales, or a direct measurement. A reviewer must confirm compatible measurement basis and all tank movements. Unknown quantities stay empty. The API records corrections in the audit log.

Volume calculations use exact decimal arithmetic. Positive billed-minus-received differences mean fewer gallons received. Negative differences remain visible. Tank receipt equals after minus before plus sales. Account for other transfers or overlapping drops before confirming. Do not use this simple tank method for intervals with unresolved movements. There is no automatic temperature conversion. Automatic matching requires the same confirmed store, supplier, ticket and product. Ambiguous records remain for manual linking. Quantities never determine identity.

Daily price forms accept pasted notifications and preserve six decimals, including separate ethanol-free products. The form requires review before saving. Its date represents the selected business day. Contractual loading/order time, within-day notice revisions, account-specific applicability and a notice's end date must be verified manually. Live email import, ATG/Veeder-Root and Passport connections need the manager's actual export formats and account configuration.

The migration widens fuel rate columns from DECIMAL(18,4) to DECIMAL(18,6). Other money and quantity columns retain their existing precision. Historical values retain their saved precision. Receipt observations use the existing FuelDelivery customFields JSON storage, with validated API inputs and audit history. No historical supplier quantity is relabeled as an independent physical receipt.

Private scans and local review outputs stay under ignored train/ and .data/ directories. No customer receipts belong in source control.

Verification includes unit tests for grouping, signed credits, nullable measurements and volume calculations, plus integration tests for explicit store selection, queued processing, supplier identity, six-decimal rates and existing approvals. Cloud accuracy, provider billing and hardware integrations require a configured account and permissioned sample evaluation.
