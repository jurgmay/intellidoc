# intellidoc-ingest

Ingest of H-POD export v6 (XML + PDF) into mailpieces and production batches.

    npm test                         # unit + adversarial GDPR tests
    npm run dry-run -- a.xml a.pdf [--check-postcodes]   # needs qpdf (+ pdftotext for --check-postcodes)

Pipeline: parse (SAX, v6 only) -> validate page ranges vs PDF -> duplicate GUID skip -> normalise address
(recipient in hash; notice line dropped) -> exclusions -> group into mailpieces (assertSingleRecipient)
-> physical (sheets, weight, thickness, format, envelope) -> route -> batch key -> batches. All-or-nothing save.

`src/fixtureReference.ts` holds ILLUSTRATIVE (TEST ONLY) reference data (weights, C4 codes, format limits). The MSSQL
repository (intellidoc.* schema) is not implemented here.

## SQL Server repository

`src/mssql/reference.ts` (`loadReferenceData`) reads settings, postal formats, stock, accounts/brands/rules and
envelope options from the `intellidoc.*` tables; `src/mssql/repository.ts` (`MssqlRepository`) saves an ingest result
in one transaction.

    const pool = new sql.ConnectionPool(connectionString); await pool.connect();
    const repo = new MssqlRepository(pool);
    const ref  = await loadReferenceData(pool);
    await ingest(xml, xmlName, pdfPath, { ref, pdf: new CliPdfInspector(), repo });

Behaviour worth knowing:
- Account config (matching flag, batching key, rules, pack sequence, brands, envelopes) is read per group from the accounts that make it up (`intellidoc.v_account_setting_source`): the account itself, its parents, or both, as the account's inheritance choice says; an account that inherits all its settings follows its parent;
  the submitting account is kept on each pack. Batches and mailpieces belong to the customer.
- Unknown paper and brand values arriving in the XML are created (paper `batch_name` defaults to the upper-cased name).
  Unknown accounts, stock codes, postal formats and postal services are errors and roll the whole job back.
- An envelope setting is linked to one postal rate row, but ingest uses the row that prices the same service and weight band **today** (so a dated price change in the postal rate editor does not orphan the setting). The mailpiece records that row.
- If a postal service name exists under several providers for the same format the save fails as ambiguous.
- Writes are row by row inside the transaction (fine for hundreds/low thousands of packs); switch to table-valued
  parameters or bulk inserts if exports grow much larger.

### Running the database tests

They run against a REAL scratch database and DROP/recreate the `intellidoc` schema, then load `db/dev/test_seed.sql`.
The database name must contain `test`, `scratch` or `tmp`; anything else is refused.

Copy `.env.test.example` to `.env.test` and put the test database's connection string in it (`INTELLIDOC_TEST_DB`), then:

    npm run test:db

`.env.test` is separate from `.env`, which holds the scratch database used by the watcher. A variable already set in your shell
wins over the file. `npm test` skips the database tests when the variable is absent, so it still runs everywhere; `npm run test:db`
stops with "`.env.test`: not found" if the file is missing, rather than skipping silently.

While fixing a failing test, `npm run test:db:fast` stops at the first failure, prints its error straight away and lists each test as it finishes. Add a file name to run only that file, e.g. `npm run test:db:fast -- test/db/historyPurge.test.ts`, and `-t "part of the test name"` to run one test.

## Folder watcher (service)

Watches a folder for `<name>.xml` + `<name>.pdf` pairs and runs the ingest into SQL Server.

    In folder                 drop pairs here (same file name, .xml and .pdf)
    Processed\processing      claimed while being ingested (put back to the In folder on restart)
    Processed files folder    ingested; <name>.result.json describes mailpieces and batches
    Processed\duplicates      every pack was already stored (nothing saved)
    Hold folder               rejected; <name>.error.txt says why. Nothing was saved. Fix and drop the pair in the In folder again.

The In, Processed files, Hold and Out folders are set on the Settings screen (IntelliDoc folders); the watcher reads them when it starts, so restart it after changing them.
`processing` and `duplicates` are made inside the Processed files folder. (Installations that still have `WATCH_DIR` in `.env` keep working: the old layout `<WATCH_DIR>\inbox`, `processed`, `failed` is used for any folder Settings leaves empty, and the watcher warns.)

Nothing is ever deleted. A pair is picked up only when both files have stopped changing for `STABLE_SECONDS`
(copy finished) and can be renamed (not held open by another program). Database outages are retried
every `RETRY_SECONDS`; problems with a file are not.

### XML first, PDF later (default)

The data must not be held up by a missing PDF, so an XML is imported as soon as it has settled, even with no PDF beside it.

1. The XML is imported and the job is saved with status **Awaiting PDF** (page ranges are checked against each other; run sheets can be made).
2. When `<same name>.pdf` turns up, its page count is checked against the pack page ranges. If they agree the job becomes **Received**;
   if not it becomes **PDF Rejected**, the PDF goes to `failed/` and an e-mail is sent. The PDF is filed in `processed/` next to the XML.
3. If the PDF has not arrived after `PDF_WAIT_MINUTES` (30) an e-mail goes to the alert recipients (Settings), then a reminder every `PDF_REMINDER_MINUTES` until it arrives.
   When it arrives after an alert, a "PDF received" e-mail says so.

A PDF that arrives before its XML waits in the inbox and is handled together with the XML as before. If the alert e-mail cannot be sent
it is tried again at the next check (once a minute). While e-mail is switched off or has no server in Settings (Email settings), the alerts are only written to the log (with a warning at start-up).
Switching "Import an XML without waiting for its PDF" off in Settings restores the old behaviour (wait for both files). Existing databases need the new `intellidoc.job` columns: `initDevDb.ts --reset`.

### XML before PDF: naming the customer first

XML files take priority over PDFs so the Activity screen can show the customer name as early as possible. As soon as an XML has settled (same `STABLE_SECONDS` rule), the watcher reads the submitting accounts from it,
looks up the customer (the account that holds the settings, the same one the job will belong to) and saves the name in `intellidoc.inbox_customer` (migration 0030). When several XMLs are ready it names all of them, smallest first,
**before** it starts the data import of the first; it checks for newly arrived XMLs again between files, so a long import or PDF check does not delay naming. A lone PDF is handled after the XML files.
Naming only reads the file: if it fails (database busy) the import carries on and naming is tried again on the next pass. The Activity screen uses the saved name for a file that is waiting, being imported or failed; once the job exists it shows the job's customer as before. Names are cleared after the Activity keep-days. Run `npm run db:migrate` to add the table; without it everything else works, only the early name is missing.

### Jobs supplied as chunks

A very large PDF (a 1.4 GB, 7,000-page file ran the watcher out of memory) can be supplied as **chunks**: several XML+PDF pairs that are imported as ONE job. There is no manifest.

* Each chunk is an ordinary pair with the same file-name stem (`<name>.xml` + `<name>.pdf`). A chunk holds at most **500 packs**; page numbers in its packs refer to its own PDF. Each chunk gets a GUID worked out from its packs, so a chunk sent twice is recognised.
* **Every complete pair waits.** When a pair has finished copying, the watcher finds its customer (the account that holds the settings, from the packs' owner accounts) and moves the pair into `<Processed files folder>\collecting\<customer>`. A **5-minute wait** starts. Each further pair for the same customer that arrives restarts it. When 5 minutes pass with nothing new, the chunks are imported as one job, in the order they arrived. A customer with a single pair gets an ordinary job (after the wait).
* The wait is `CHUNK_WINDOW_MINUTES` (default 5). The Activity screen lists each waiting job with a countdown. If the watcher restarts, the chunks in the collecting folder and their waits carry on (the folder is the record).
* **Any bad chunk fails the whole job** (nothing saved; the error names the chunk). So does a chunk imported before, a chunk that holds the same packs as another, a pack that appears twice, and a chunk with more than 500 packs. All the chunk files are filed together in the Hold folder with `<first chunk>.error.txt` and `<first chunk>.chunks.json` (the list); **Retry** on the Activity screen puts them all back in the In folder.
* The job is named after its first chunk's file name. After import everything behaves as for any job: packs are sorted by job page order (arrival order, then page), batches may span chunks and are not limited in size, sequence numbers run across the whole job, and the print files are made as usual.
* Making the print files opens one chunk PDF at a time (about 512 MB of chunk PDFs at most are kept in memory), so memory use depends on the chunk size and the segment size, not on the whole job.
* **Two different jobs for the same customer that arrive within 5 minutes of each other become one job**, and every job is held for at least 5 minutes before it is imported. A lone XML (XML first, below) is not held: it is imported at once, so switch **XML first** off while a customer sends chunks, or each chunk's XML will be imported as a job of its own.

### Settings (environment variables)

Only what the program needs before it can read the database is in `.env`. Everything else is on the web app's **Settings** screen: the folders (In, Out, Hold, Processed files, and the Bluecrest Input folder for MRDF files), the Ghostscript program, *Check postcodes against the PDF*, the mail server, and the DocuWare service user. The old `WATCH_DIR`, `COMPOSE_OUT_DIR`, `MRDF_OUT_DIR`, `GS_PATH`, `CHECK_POSTCODES`, `DOCUWARE_USERNAME` and `DOCUWARE_PASSWORD` are read only for a setting that is still empty on the screen (the watcher warns), so remove them once the screen has the values.

| Variable | Meaning |
|---|---|
| `INTELLIDOC_DB` | SQL Server connection string (required) |
| `POLL_SECONDS` / `STABLE_SECONDS` / `RETRY_SECONDS` | 5 / 10 / 60 |
| `PDF_ENGINE` | `auto` (qpdf if installed, else built-in pdf-lib), `qpdf`, `pdflib` |
| `LOG_FILE` | also append the log to this file |
| `CHUNK_WINDOW_MINUTES` | how long a customer's job waits for another chunk (5) |
| `XML_FIRST` / `PDF_WAIT_MINUTES` / `PDF_REMINDER_MINUTES` | only a fallback now: these are set on the web app's **Settings** screen (stored in `intellidoc.settings`) and re-read every minute. The `.env` values are used only until the first successful read |
| `INTELLIDOC_SECRET_KEY` | the passphrase the Settings passwords were encrypted with (the same as in the API's `.env`). The watcher needs it to read the saved SMTP and DocuWare passwords. The mail server, from address, password and the *Send e-mail* switch are on the Settings screen (Email settings), not here; the old `SMTP_*` and `ALERT_TO` lines are no longer read (the watcher warns if `SMTP_HOST` is still there) |

Flags: `--dry-run` (read and validate against the database, save nothing, leave files in the inbox) and
`--once` (handle what is in the inbox, then exit).

### Trying it on a scratch database (Windows PowerShell, in the `ingest` folder)

    $env:INTELLIDOC_DB = "Server=HOST,1433;Database=intellidoc_dev;User Id=USER;Password=PASSWORD;Encrypt=true;TrustServerCertificate=true"
    npm run db:init            # intellidoc schema + TEST reference data; the DB name must contain test, scratch, tmp or dev
    npm run watch -- --dry-run # first look: validates and logs what it WOULD do
    npm run watch              # real run; first set the folders on the Settings screen (IntelliDoc folders), then copy an xml+pdf pair into the In folder

Alternatively copy `.env.example` to `.env`, edit it, and use `npm run db:init:env` / `npm run watch:env` (Node 20.6+).

To wipe the scratch database and rebuild it from the current schema (deletes everything in it): `npm run db:reset` (reads `.env`).

`npm run db:rebuild:real C:\intellidoc-import` is the same but leaves out the test data (the accounts `FEXCO_CUSTOMER` and `NATIONAL_GRID_PSR`, their brands, test stock, and the test postal provider), so Customers lists only what is in your export. The DB tests are not affected: they always load the test data themselves.

To do the whole job (reset, import the FileMaker export, assign stock codes): `npm run db:rebuild C:\intellidoc-import` (add `--start=N` to choose the first stock code; the folder holds the four `.mer` files). It stops at the first step that fails. Stock codes are handed out in a fixed order starting at 10001, so the same export gives the same codes, but a changed export can shift them: do not use this once codes have been printed on anything.

**Keeping your Settings across a rebuild.** A rebuild resets every setting to the schema's `DEFAULT`. To keep yours: set them on the Settings page, then run `npm run settings:export` (it writes `db/local_settings.sql`, which is not in git). From then on `db:rebuild` applies that file as its last step (`npm run settings:apply` applies it on its own). Run `settings:export` again whenever you want the file to follow a change; add `-- --print` to see the SQL instead of writing it. The file is one `UPDATE intellidoc.settings` you can edit by hand: delete a line to keep the schema default for that setting. If a later schema change removes a column named in the file, the apply step names it and you delete that line. The file also ends with `ALTER SEQUENCE intellidoc.batch_code_seq RESTART WITH <n>`, the next batch code at the time of the export, so a rebuilt database numbers its batches from there. To start at a different number, edit `<n>` (or set the next batch code on the Settings page and export again). Change history (the change log) is not kept.
Stop with Ctrl+C: the current file is finished first.

`db:init` loads **test** reference data (placeholder stock weights, accounts `FEXCO`, `NATIONAL_GRID_PSR`). Real
accounts, stock, postal rates and envelopes must be loaded before real use; a file from an unknown account lands in `failed/`.

## Reference-data import (FileMaker exports)

Loads accounts, brands, address-match / pack-sequence rules, notification emails, the postal catalogue, stock and
customer envelope mappings from four FileMaker **Merge (.mer)** exports (UTF-8, field names in the header row):
`customers.mer`, `brands.mer`, `stock_items.mer`, `envelopes.mer` in one folder.

```
npm run import:ref -- C:\intellidoc-import             # dry run: summary + import-warnings.txt, nothing written
npm run import:ref:env -- C:\intellidoc-import --apply # load into INTELLIDOC_DB (one transaction, safe to re-run)
```

Rules baked in (confirmed with the business):
- Envelope rows not referenced by any account's `envelopesJSON` are stale and are not imported.
- `isEnvelope` is derived from stock type (`Outer Envelope`); the flag in the export is wrong for booklets, postcards, certificates.
- Stock codes must be unique. When a code is used twice, the active item keeps it and the other is imported with no code (warning).
  Codes starting `WH` are warehouse-managed (`is_stock_managed`); other codes are provisional.
- Stock-control quantities are never imported. `hpodAccount*` credentials are never read.
- Rows are matched on the FileMaker id (`legacy_id`), so the import can be re-run as the exports are corrected.
- `.mer` / `.csv` exports contain customer data: keep them out of the repo (ignored by `.gitignore`).

### Stock codes
Every stock item must end up with a unique code. After an import, items without one (blank, or the extra item of a duplicated code) are listed and numbered with:
```
npx tsx --env-file=.env src/import/assignCodes.ts            # list what would be assigned
npx tsx --env-file=.env src/import/assignCodes.ts --apply    # assign unique 5-digit codes (from 10001; --start=N to change)
```
Existing codes are never changed, and re-running the import keeps codes already assigned.
Decisions applied by the import: stock with no owner and no WH code is dropped; envelopes whose stock is not in the export are dropped.

### How the envelope is chosen
1. Content weight = sheets x A4 sheet weight (5.625 g for 90gsm) + inserts. The envelope is NOT added yet.
2. Formats are tried smallest first: Letter (1-100 g, max 5 mm, max 16 sheets), Large Letter (101-750 g), Small Parcel (to 2,000 g), Medium Parcel.
   For each, the account's envelopes for the brand / reference / delivery band are tried from the lowest "up to" weight band; the pack weight
   including THAT envelope's own weight (C5 8 g, C4 17 g) must fit the band and the format limits. The first fit wins, so a short letter asked for in a C4
   is posted in a C5, and the postal service is kept.
3. If nothing configured fits, the customer's own selection is used and a warning is recorded.
4. Brand: the `Brand` passthrough (from the letter template) wins, then the bracketed brand in the envelope text. Reference: text after `ref: ` up to the end or ` (`
   (a configured reference that itself contains brackets takes precedence).
5. Machine enclosing: C5, at most 12 sheets, in a batch of MORE than 25 mailpieces. Everything else is hand enclosed. The limits live in `intellidoc.settings`.

For an existing database the machine limit must be changed by hand:  `UPDATE intellidoc.settings SET machine_enclosing_max_sheets = 12;`

### Trial run of a real XML/PDF pair (no database)
Runs the full ingest of one pair against the real configuration in the FileMaker exports (same four .mer files as the import) and prints the batches,
the issues, and a comparison with the delivery band the customer system wrote in the XML:
```
npx tsx src/import/trial.ts C:\imports C:\samples\file.xml C:\samples\file.pdf
```

## Run sheets

One A4 run sheet per batch, plus one merged PDF per job (FileMaker: "Create Run Sheets" + "Merge Run Sheets").

- **Batch code**: one global running number, from the SQL sequence `intellidoc.batch_code_seq`. To continue from FileMaker's current value:
  `ALTER SEQUENCE intellidoc.batch_code_seq RESTART WITH <next number>;` The file name on the sheet is `<batch code>.pdf`.
- **Real job** (after it has been ingested): `npx tsx --env-file=.env src/runsheet/cli.ts <jobId> <outDir> [logo.png]`
  writes `<batchCode>.pdf` for each batch and `job-<jobId>.pdf` (all sheets merged).
- **Trial, no database**: add `--runsheets <outDir> [logo.png]` to the trial command. Batch codes are temporary (1, 2, 3...).
- Layout: Job details, Production details, Fulfilment details, and a DataMatrix of the batch code. The wording of "Print method" follows FileMaker.
  Helvetica stands in for Poppins until the font files are supplied.
- Not yet: large-print flag, batch comments, the separate insert page, spoil run sheets, e-mail and archive.

An existing database needs the new sequence/column: re-run `initDevDb.ts --reset` and the reference import (a scratch DB has no jobs worth keeping).

## Production summary

`src/productionSummary/` makes the production summary: the batches to be mailed on a mailing date, by customer and brand, as a PDF laid out like the FileMaker report (`IntelliDoc_Production_Summary_10-12-26.pdf`). What it shows and how it is scheduled are in `docs/production-summary.md`.

- **The watcher** makes it by itself, once a day, when Settings (Production summary) says so: *Make the production summary automatically*, the time (UK), the days of the week and whether bank holidays are skipped. It saves the PDF in the production summary folder and/or e-mails it to the recipients; each date is recorded in `production_summary_file` so it is never made twice.
- **By hand:** the Reports page (Production summary) shows it for any date and downloads the PDF.

## Postal dockets

`src/dockets/` makes the mailing summaries and international dockets (Excel) for a posting date from the batches docketed that day, and e-mails one message for each postal provider and service. What they contain, the zone and weight band rules and the schedule are in `docs/docketing.md`.

- **The watcher** does it once on each working day when Settings (Postal docketing) says so: *Make the postal dockets automatically* and the hour. It needs the postal dockets folder and, for the e-mail, the docket recipients and the mail server in Settings (Email settings).
- **By hand:** `npm run dockets -- --date 2026-12-04` (today, UK time, without `--date`) makes the files in the postal dockets folder; add `--email` to send them; `--folder <path>` saves somewhere else. `dockets:env` reads the `.env` file. Nothing about the batches changes, so it can be repeated; the files are replaced.
- **Data files (plan 3.4):** `src/dockets/datafile.ts` writes a CSV for each batch of a signed for, tracked or recorded service into the folder for its kind (Settings, Postal docketing) and records it in `docket_file`. The API makes them as batches are docketed; `npm run dockets` makes the data files of the day again after the dockets.
- The tests are `test/dockets.test.ts`, `test/dockets.make.test.ts` and `test/dockets.datafile.test.ts` (no database needed) and `test/db/dockets.test.ts` (scratch database).

## Pending job numbers

A customer can be given next month's job number in advance (Customers > Details > Pending job number). On the customer's rollover day (the 1st by default, 1 to 28, set on the same tab) it replaces the job number and the pending field is cleared; each move is written to the customer's History. `src/mssql/jobNumbers.ts` does the move. The watcher runs it every minute, and `runsheets` runs it before it reads a job number, so a run sheet made on the 1st already has the new number. It is safe to run repeatedly.

This added three columns to `intellidoc.account` (`pending_mis_job_number`, `pending_job_number_from`, `job_number_rollover_day`) and removed `is_nhs` and `is_create_separate_batches`: reset the scratch database (`npm run db:reset`, or `npm run db:rebuild <folder>`).

## Settings inheritance

Five groups of settings each have their own choice on the account: `envelopes_mode`, `brands_mode`, `matching_mode` (address matching on or off, batching key, matching rules), `sequence_mode` (pack sequence key and rules) and `emails_mode`. A group is the account's own rows (`OWN`), its parent's effective rows (`INHERIT`) or the parent's plus its own (`EXTEND`). `intellidoc.v_account_setting_source` resolves them (nearest source first; `intellidoc.v_account_envelope_source` is its envelope part). The loader reads the effective lists; where a nearer source has an entry with the same key (envelopes: brand name, delivery band, postal rate and reference; brands: name; sequence: value) it uses the nearer one. The single values (address matching, batching key, pack sequence key) come from the nearest source: the parent's under `INHERIT`, the account's own otherwise. The schema changed, so reset the scratch database (`npm run db:rebuild <folder>`).

## Invoicing account and batching boundary

Jobs, batches and mailpieces belong to the **root** of the account tree. Every account has an invoicing account (itself or an ancestor; the account that holds the settings when not set) and the invoicing account is part of the batch key, so mail for two invoicing accounts never shares a batch. The run sheet prints the invoicing account's name and job number. Packs from different sub-accounts are not merged into one envelope (the match key includes the sub-account and the invoicing account). Reset the scratch database after pulling this change (`npm run db:rebuild <folder>`).

## Account tree

Accounts form one tree through `parent_account_id`; `grouping_account_id` is gone. An account either holds its own settings (`inherits_settings = 0`, a customer) or reads them from its parent (`inherits_settings = 1`). The FileMaker import maps its two links like this: an account with a grouping customer inherits its settings, its parent is its parent (or the grouping customer when it has none), and where the two differ the parent wins (the import prints a warning). A loop in the parent links is cut with a warning. The schema changed, so reset the scratch database (`npm run db:rebuild <folder>`). See `docs/account-structure.md` for the full plan.

## Mailpiece snapshot

Each mailpiece records, as at production, its sub-account (id, code, name and path from the top of the tree), invoicing account (code and name), brand name and outer envelope stock code (`submitting_account_*`, `invoicing_account_*`, `brand_name`, `outer_stock_code` on `intellidoc.mailpiece`). They are written at ingest and never updated, so renaming or restructuring accounts later does not change past reports. The schema changed, so reset the scratch database (`npm run db:rebuild <folder>`).

## Batch event log

Every batch gets a `Created` row in `intellidoc.batch_event` when it is made. `MssqlRepository.recordBatchEvent(batchId, 'Printed' | 'Enclosed' | 'Docketed' | 'Cancelled', { by, note, at })` adds a later event and sets `batch.current_status` to it in one transaction; `batchEvents(batchId)` reads them oldest first. Nothing is ever updated or deleted, and a cancelled batch takes no more events.

## Costing models

`intellidoc.costing_model` (named price list, per customer, between two dates) with its rates, envelope prices and postage adjustments. `findCostingModel(pool, accountId, day)` (src/mssql/costing.ts) returns the model in force for an account, following the account's `costing_mode` (OWN or INHERIT). `priceMailpiece(model, input)` (src/costing) returns the price line by line. The charges themselves come from the database (`charge` and `charge_group`, maintained in Settings, on the Costing tab): each has a `basis` (what is counted) and an `applies_when` condition, so a charge added there is priced without a code change. A new basis or condition does need one (`src/costing/types.ts` and `calculate.ts`, plus the CHECK constraints on `charge`). See "Price at production" below for when it is used.

## Page colour analysis

Each PDF page is classed as blank, mono or colour (`src/pdfInk.ts`) and the counts are stored per pack in `colour_pages`, `mono_pages` and `blank_pages`. Colour means any marking with colour in it (unequal RGB values, or any cyan, magenta or yellow ink); black and greys are mono; white is not ink; blank means no marks at all. See docs/account-structure.md for the full rules. No schema change; run `npm run test:db` to check the stored counts.

## Price at production

When a job is Received, `priceJob` (`src/mssql/pricing.ts`) prices each mailpiece from the customer's costing model and stores the totals and the lines on the mailpiece. A mailpiece with no model that day, or with unknown page colours, stays unpriced. Paper and the extra-sheet enclosing charges use the mailpiece's own sheet count (each pack is printed on whole sheets, as the composer lays it out), not half the pages; mail priced earlier keeps its price until "Price mail again". The blank page the composer adds after an odd pack is billed as a blank page, and the small batch limit is the `small_batch_limit` setting (default 20). `settings` gained a column, so run `npm run settings:export`, `npm run db:rebuild <folder>` and `npm run test:db`. See docs/account-structure.md.

## Production gate

`recordBatchEvent` refuses `Printed`, `Enclosed` and `Docketed` while the job is `Awaiting PDF` or `PDF Rejected` (a `ProductionGateError`; `Cancelled` is always allowed), and database triggers refuse the same for any other writer. `intellidoc.v_batch_production` shows each batch's job status, `hold_reason` and `can_print`. Rebuild the scratch DB after pulling this (`npm run db:rebuild <folder>`).

## Costing model import

`npm run import:ref -- <folder> [--apply]` also loads price lists from customers.mer (`id_costingModel`, `costingModelJSON`) as switched-off drafts with no dates; accounts sharing their parent's list use the parent's prices; accounts that already have a price list are skipped. The dry run lists what has no home (laminated sheet, geo). The schema changed (a draft has no first day): `npm run db:rebuild <folder>`, then `npm run test:db`. See docs/account-structure.md.
