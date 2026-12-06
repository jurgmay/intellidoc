# Go-live checklist: setting up the live database and server

For a fresh start: the live database begins empty, with the FileMaker reference data (customers, brands, stock, envelopes, price lists) loaded once, and no job history from FileMaker. Do the steps in order and tick them off. Commands are run in `ingest` unless it says otherwise. `INTELLIDOC_DB` is a connection string; use the **owner** account for steps 2 to 6 and the **application login** from step 7 onwards.

Why the order matters: `db:init`, `db:reset` and `db:rebuild` accept only a database whose name contains test, scratch, tmp or dev, so they cannot be used on the live database at all. The live database is built with `db:migrate` and the reference import, which can be repeated; once it is marked live (step 6) the destructive tools refuse it even if someone changes the name.

## Rehearse first (recommended)
Do steps 1 to 5 once against a second database whose name contains `tmp` (e.g. `intellidoc-rehearsal-tmp`), so it can be rebuilt with `npm run db:rebuild:real <folder>` as often as you like. In it, with the watcher pointed at a test folder, drop in sample XML and PDF files for a few customers and check: the job is imported, batches and run sheets are made, the print files and mail barcodes look right, the docket is made, and DocuWare archiving works for a customer that has it on. Compare the output with what FileMaker made for the same file. Then build the live database from the start with the real name. Nothing from the rehearsal is carried across.

## Before you start
- [ ] A Windows server with the In, Processed, Hold and Out folders, and the Bluecrest Input folder, (UNC paths if they are on another machine), Node 22 and Ghostscript installed (`docs/deployment.md`, step 1).
- [ ] The SQL Server instance is chosen (2016 Standard works; migrations and the history purge are written for it) and mixed-mode authentication is on (the application login uses SQL authentication).
- [ ] The latest `main` is cloned and `npm install` has been run in `api`, `ingest`, `web` and `deploy`; `npm run build` in `web`.
- [ ] A fresh export of the four FileMaker files (`customers.mer`, `brands.mer`, `stock_items.mer`, `envelopes.mer`) is in one folder, e.g. `C:\intellidoc-import`. Export again at cutover if customers have changed since.
- [ ] Your development Settings are exported (`npm run settings:export`, which writes `db/local_settings.sql`). It is a record of what to enter in step 5, not something that can be applied to the live database.

## 1. Create the empty database
- [ ] Find the collation of the database you tested in: `SELECT DATABASEPROPERTYEX(N'<dev database>', 'Collation');` (yours is `Latin1_General_CI_AS`, which is a good choice: case-insensitive, so searches and customer names ignore case, and it is the usual UK default). Also check the live server's own collation: `SELECT SERVERPROPERTY('Collation');`. If it differs, that is fine for IntelliDoc, but tell me before building, because temporary tables use the server's collation and I would want to test a mismatch.
- [ ] Run `db/ops/create_database.sql` as an administrator:
  `sqlcmd -S HOST -i db\ops\create_database.sql -v DB_NAME="intellidoc" COLLATION="<that collation>"`
- [ ] The result shows recovery model FULL and the compatibility level for your SQL Server version.

## 2. Build the schema
- [ ] Set `INTELLIDOC_DB` to the owner account and the new database, then `npm run db:migrate -- --dry-run` (lists every script), then `npm run db:migrate`.
- [ ] `npm run db:migrate -- --status` shows every script applied.
- [ ] Take the first full backup now (`db/ops/backup.sql`, `KIND=FULL`; `docs/backup-and-restore.md`). Log backups only work after this.

## 3. Load the FileMaker reference data
- [ ] Dry run: `npm run import:ref -- C:\intellidoc-import`. Read the summary and `import-warnings.txt` in that folder; fix what matters in FileMaker and export again, or note the rest.
- [ ] Load: `npm run import:ref -- C:\intellidoc-import --apply` (one transaction; safe to re-run, rows are matched on the FileMaker id).
- [ ] Give every stock item a unique code: `npx tsx src/import/assignCodes.ts` (lists what would change), then add `--apply`. Existing codes are never changed. Do this before anything is printed with a code on it.
- [ ] Price lists arrive as switched-off drafts. In **Customers > Costing**, check each one and switch on the ones in use, with their first day.

## 4. Check what came across
- [ ] Customers, accounts, brands, stock and envelopes look right on screen (spot-check a few customers you know well against FileMaker).
- [ ] Postal providers, services and prices, papers and insert sizes are present. They come from the FileMaker import, so anything missing means it is missing from the export: fix it in FileMaker and re-run the import, or add it on the Postal and Settings screens.
- [ ] `npm run db:backup-status` runs (it says "not live" for now).

## 5. Settings
- [ ] Start the API once with the owner login (or use step 7's login) and sign in as an administrator, then enter **Settings** by hand, using `db/local_settings.sql` as the list: the **IntelliDoc folders** (In, Out, Hold, Processed files; full paths, UNC if on another machine, and each must already exist or be creatable by the service account; each has a **Browse…** button that lists the folders on the IntelliDoc server, and a network share such as `\\\\server\\share` is typed into its Folder box because a server's list of shares cannot be read), the Bluecrest Input folder (MRDF files), *Ghostscript program* if it is not on the PATH, *Check postcodes against the PDF*, mail, DocuWare (including the service user), docket recipients and times, run sheet options. The watcher and the API read the folders when they start, so restart them after changing a folder.
- [ ] Check **Data retention**: history of changes 7 years, recipient addresses 18 months, names and postcodes 36 months (or your decision). The watcher starts purging a few minutes after it starts, so set these before step 9.
- [ ] Saved passwords (network, mail, DocuWare) need `INTELLIDOC_SECRET_KEY` set first (step 8).

## 6. Protect it
- [ ] `npm run db:mark-live`, then `npm run db:mark-live -- --status` says it is marked live. From here the rebuild tools and the DB tests refuse it. There is no command to remove the mark.

## 7. The application login
- [ ] As an administrator, run `db/security/create_login.sql` **in the live database** (`-d <database>`, or select it in SSMS first; without it the script runs in `master`, where the role does not exist):
  `sqlcmd -S HOST -d <database> -E -b -i db\security\create_login.sql -v DB_NAME="<database>" LOGIN_NAME="intellidoc_app_login" LOGIN_PASSWORD="<long random password>"`
  The login must not be `db_owner`. Check it: sign in as it, `SELECT COUNT(*) FROM intellidoc.account;` works and `DROP TABLE` is refused.
- [ ] Put that login in `INTELLIDOC_DB` in both `api/.env` and `ingest/.env`. Keep the owner account for `db:migrate` only.

## 8. Configure and install the services
- [ ] The **same** `INTELLIDOC_SECRET_KEY` goes in both `.env` files (the watcher needs it to read the saved SMTP password). The mail server is not in the `.env`: it is on the Settings screen (Email settings), with the *Send e-mail* master switch; use its test button once saved.
- [ ] `api/.env` and `ingest/.env`: `INTELLIDOC_DB`, `INTELLIDOC_SECRET_KEY` (16+ characters; keep a copy apart from the database backups; the same in both files) and, in `api/.env`, the Entra values (`docs/auth.md`: `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `AUTH_PUBLIC_URL`, `SESSION_SECRET`). Leave `AUTH_MODE` out: it is for development only.
- [ ] Entra: the app registration has the app roles `User` and `Admin`, and the right people are assigned (`docs/auth.md`).
- [ ] https in front of the API (IIS or nginx) forwarding to `127.0.0.1:3001`.
**Needs IT** (the person who administers Entra, DNS and the servers). Ask for these together; the steps are in `docs/auth.md`:
- [ ] The web address people will type (https, with a certificate), and IIS or nginx forwarding it to `127.0.0.1:3001`. The site and `/api` share the one address, and the address is needed before the Entra registration can be finished.
- [ ] The Entra app registration called `IntelliDoc`: redirect URIs `https://<address>/api/auth/callback` and `https://<address>/signed-out`, a client secret (note its expiry date in a calendar), the app roles `User` and `Admin`, *Assignment required* set to Yes, and people or groups assigned (you as `Admin`). IT sends back the tenant ID, the client ID and the secret by a secure route, never by ordinary e-mail.
- [ ] A log-on account for the two Windows services that can read and write the IntelliDoc folders on `\\workflow-1` (the parallel-run folders as well) and read the program folder.
- [ ] A backup folder or share the SQL Server service account can write to, and confirmation that the mail relay accepts mail from the server.

- [ ] `api/.env` and `ingest/.env`: `INTELLIDOC_DB`, `INTELLIDOC_SECRET_KEY` (16+ characters; keep a copy apart from the database backups), `WATCH_DIR`, `COMPOSE_OUT_DIR`, `MRDF_OUT_DIR`, `GS_PATH`, the mail server, and the Entra values (`docs/auth.md`: `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `AUTH_PUBLIC_URL`, `SESSION_SECRET`). Leave `AUTH_MODE` out: it is for development only.
- [ ] The Entra values from IT are in `api/.env`, and the API starts. Sign in as yourself and check you have the `Admin` role.
- [ ] In `deploy`: `node service.mjs print`, then `npm run install-services` (`docs/deployment.md`). If the folders are on another machine, set the service log-on account.

## 9. Backups and monitoring
- [ ] Schedule the nightly full and the 15 to 30 minute log backups (`docs/backup-and-restore.md`), with copies off the server.
- [ ] Schedule `npm run db:backup-status` and alert on a non-zero exit.
- [ ] Restore the first full backup to a copy with `db/ops/restore_test.sql` and check the counts. A backup not yet restored is not known to work.

## 10. Check the live system
- [ ] Sign in as a standard user and as an administrator and check each sees what it should (`docs/auth.md`).
- [ ] **Activity** shows the watcher running with nothing wrong, and the API log in `deploy\services\daemon` has no errors.
- [ ] Do not push test files through the live database: it cannot be reset once marked live, and test jobs would stay in the records. Do that in the rehearsal (below).

## Parallel running (FileMaker and IntelliDoc side by side)
Switch (the workflow software) routes a copy of each XML and PDF to IntelliDoc's input folder; FileMaker keeps its own. IntelliDoc's output goes to its own set of folders, and nothing from it is mailed. Until cutover, in **Settings**:
- [ ] Folders: IntelliDoc's own input, output, hold, print-files, processed and signed-for folders (for example under `\\workflow-1\workflow-1\IntelliDoc-Parallel\`), not the ones FileMaker uses.
- [ ] Dockets: `dockets_folder` is a new folder, not the real `HYBRID MAIL` one. Automatic dockets stay off.
- [ ] Bluecrest: the `bluecrest_*` settings point at a test folder or are empty, so no duplicate enclosing files reach the real machine.
- [ ] DocuWare: `docuware_enabled` is off (otherwise every parallel batch is archived into the real cabinet a second time).
- [ ] HPOD: no live username or password entered.
- [ ] E-mail: `email_enabled` off, no recipients.
- [ ] Next batch code 82776 to begin with. The Settings screen refuses a next batch code lower than one already used, so do not park IntelliDoc in a high range.
- [ ] Check the Switch hand-off: both the XML and its PDF are copied, a file only appears once it has been fully written, and the file names are the ones FileMaker sees.
- [ ] Compare IntelliDoc's output with FileMaker's for the same files (page counts, barcodes and marks, batches, envelopes, prices, dockets).

## Cutover
- [ ] Switch the Settings above to the live values: the real folders, dockets, Bluecrest, DocuWare, HPOD (with its credentials) and e-mail.
- [ ] Set the next batch code to FileMaker's next number at that moment (or higher). The screen tells you the lowest allowed number if IntelliDoc has gone ahead.
- [ ] Agree a time after which no new files go to FileMaker. Finish or abandon anything in progress there.
- [ ] Re-export and re-run steps 3 and 4 if customers, stock or prices changed since the first load (the import is safe to repeat).
- [ ] Point the customer systems' XML and PDF drop at the In folder (Settings, IntelliDoc folders), process the first live file with someone watching **Activity**, and check the output before releasing it.
- [ ] Stop Switch copying to FileMaker, make IntelliDoc's input folder the only destination, process the first live file with someone watching **Activity**, and check the output before releasing it.
- [ ] Keep FileMaker read-only for lookups for as long as you need the old history.

## After cutover
- [ ] When FileMaker is retired and nobody will import from it again, remove the FileMaker ids (`docs/legacy-id-removal.md`; save the id mapping first).
- [ ] The monthly restore test, and `db:backup-status` checks, continue.

## Things to know
- Settings cannot be applied from `local_settings.sql` to the live database: that tool is for scratch databases only, so it is entered on the Settings screen.
- The reference import loads reference data only. It does not bring any FileMaker jobs, batches or mailpieces; the live database starts with none.
- The retention purges run on the live data from the first day. They only remove rows past the periods in step 5, so a new database loses nothing for 18 months.
