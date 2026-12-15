# Database changes

The database is changed only by numbered scripts in `db/migrations`, applied in order by the migration runner. Which scripts a database has had is recorded in `intellidoc.schema_version` (version, name, a checksum of the script, when and by whom).

- `0001_baseline.sql` is the whole schema as it stood when migrations began. It is never edited.
- A change is a **new** script, `0002_what_it_does.sql`, `0003_...`: four digits, an underscore, lower case words. Numbers have no gaps and are never reused. Batches are separated by a line holding only `GO`. Each script runs in a transaction together with its version row, so one that fails leaves the database as it was.
- An applied script is **never edited**. The runner refuses a database whose recorded checksum no longer matches the file. Put the correction in a new script.
- `intellidoc_core_schema.sql` is the current schema in one readable file. Make the same change there as in the new script. `npm run test:db` (ingest) builds one database from the migrations and one from this file and fails if they differ in tables, columns, defaults, checks, keys, indexes, views or sequences.

## Commands (in `ingest`)

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Applies every script not yet recorded. Uses `INTELLIDOC_DB` from the environment. |
| `npm run db:migrate -- --dry-run` | Lists what would be applied. |
| `npm run db:migrate -- --status` | Lists each script as applied or pending. |
| `npm run db:migrate -- --adopt N` | Records scripts 1 to N as applied without running them, for a database built before migrations existed (or from `intellidoc_core_schema.sql` alone). |
| `npm run db:migrate:env` | The same as `db:migrate`, reading `INTELLIDOC_DB` from `ingest/.env`. |

`db:init`, `db:reset` and `db:rebuild` (scratch databases only) build the database through the migrations too, so every rebuild exercises the same route a live database takes.

## On a live database

For setting up a new live database from scratch, follow `docs/go-live-checklist.md` (it starts with `db/ops/create_database.sql`).


1. Take a backup (and try the migration on a restored copy first).
2. Stop the services.
3. Run `npm run db:migrate` with `INTELLIDOC_DB` set to an account that may change the schema (an owner), not the application's own login.
4. Start the services.

## Protecting a live database

- **Mark it live.** `npm run db:mark-live` (in `ingest`, run against the live database) sets a database-level flag, `intellidoc_live`. A marked database is refused by `db:reset`, `db:rebuild`, `db:init`, the test seed and the database tests, whatever its name. `npm run db:mark-live -- --status` shows the flag. There is deliberately no command to remove it; a DBA runs `EXEC sp_dropextendedproperty @name = N'intellidoc_live';`.
- **The application's own login.** Migration `0002_app_role.sql` creates the role `intellidoc_app`: read and write data, run procedures, and restart the batch code sequence (Settings does this), but no changes to tables, views or the `schema_version` record. Create the login with `db/security/create_login.sql` (SQLCMD variables `LOGIN_NAME`, `LOGIN_PASSWORD`, `DB_NAME`) and use it in the services' `INTELLIDOC_DB`. Use an owner-level account only for `db:migrate`.
- **Backups.** `db/ops/backup.sql` (full or log backup, compressed, checksummed, verified) and `db/ops/restore_test.sql` (restore into a copy, `DBCC CHECKDB`, row counts). `npm run db:backup-status` reads the backup history and exits 1 if a live database has no recent full or log backup, or is not in the FULL recovery model. The schedule and procedure are in `docs/backup-and-restore.md`.
- **Development data.** `db/dev/test_seed.sql` is the test data. It refuses to run on a database marked live. `db/dev/clear_jobs.sql` removes every job and its batches, mailpieces, packs and files from a development database (customers, brands, envelopes and other reference data stay); it also refuses a live database. Stop the watcher first and run it as one batch.

## Indexes
Every foreign key column has an index that starts with it (migration `0003_fk_indexes.sql`, named `ix_<table>_<column>`); `npm run test:db` fails if a new foreign key is added without one. Building them locks the table, so on a large live database apply a migration like this with the services stopped.

## Who changed what
Migration `0004_audit_columns_row_version.sql` adds to the tables people edit (account, brand, stock_item, account_envelope, costing_model, postal_rate, paper, envelope_size, insert_size) `created_at`, `created_by`, `updated_at`, `updated_by` and a `row_version`. `job` has `created_at`, and the costing model's rate, envelope and postage rows have `created_at` and `created_by` (they are replaced as a set, and the model row carries the version).

`updated_at` and `updated_by` are set by an `AFTER UPDATE` trigger on each table, so a change made directly in SQL is recorded too. The API names the signed-in user for each transaction (`sp_set_session_context 'actor'`, in `api/src/db/transaction.ts`); anything done without it is attributed to the SQL login. A statement that updates one of these tables with an `OUTPUT` clause must say `OUTPUT ... INTO`, because SQL Server refuses a plain `OUTPUT` on a table with an update trigger. Rows that existed before the migration have `created_by` empty.

### Two people editing the same record
`row_version` is how the API notices that someone else saved first. Every read of a customer, account, brand, envelope setting, insert, costing model, price (postal rate), paper or insert size includes a `rowVersion` (`0x` and 16 hex digits). The screen sends it back with its save. The API locks the row, compares, and answers **409 "Someone else has changed this since you opened it"** if it has moved on; a save with no version, or a malformed one, is refused with 422. The screen then closes the form (or, for a costing model, reloads it) and shows that message, so the person can see the other change and make theirs again.

Things that also move a row's version, and so can cause a conflict nobody typed: the import's job-number rollover on an account, and a change made directly in SQL. Costing rate, envelope and postage lines have `created_*` only and no version of their own: they are saved together with their costing model, which is the row that is checked.

## Checks, lookups and search indexes (migrations 0005 to 0007)
- **0005, never-null columns and range checks (plan 1.4).** Every nullable column was read against the import and the screens: nearly all are genuinely optional (an unpriced rate, a recipient with no first name, a batch not yet numbered). Only `job.pack_count` and `job.page_count` became `NOT NULL`. Prices, weights, sizes, counts and page ranges got `CHECK` constraints that match what the API already enforces. Costing adjustments, and the amounts on a mailpiece's price lines, may still be negative. The migration checks existing rows and stops, naming the constraint, if one breaks it.
- **0006, the charge list (plan 1.5).** The other status and type lists (job, batch and activity states, enclosing routes, inheritance modes, colour mode) are decided by the application's logic and stay as `CHECK` constraints. The list of charges is used by costing and the reports, so it is now the `intellidoc.charge` table that `costing_model_rate` and `mailpiece_price_line` point at. Since migration 0037 charges are added in Settings, on the Costing tab, not in a migration; the standard ones are also listed in `ingest/src/costing/types.ts` (`BUILT_IN_CHARGES`), and a database test fails if they differ.
- **0007, search indexes (plan 1.6).** `mailpiece (batch_id)`, and `pack (mailpiece_id)` now carries `release_date`. "Contains" matching on name and address (`LIKE '%text%'`) cannot use an ordinary index and is left as it is: the search narrows by customer, batch, date, GUID or reference first. Full-text search was tried (migration 0026) and dropped because it cannot match inside a word; a bare "contains" search stays LIKE, and a trigram index is the option if it ever gets too slow. Migration 0026's `address_line.address_line_id` column stays, unused.

## People and history (migrations 0008 and 0009)

**People.** `intellidoc.app_user` has one row per person who has signed in, keyed by their Entra object id (so a change of e-mail address does not create a second person). The API updates it at most every 10 minutes per person, and straight away if their name, address or roles change. A failure to record never stops a request. Roles stay in Entra; the row only keeps what Entra said last time. `audit_log`, `settings_audit` and `batch_event` keep their e-mail text and also have `app_user_id`, filled in by a trigger when the row is written. Text that matches nobody (`system`, someone who has never signed in) leaves it empty. The `created_by`/`updated_by` columns from 1.2 are still plain text and are not linked.

**History.** These tables keep every old version of a row, whoever or whatever changed it: `account`, `stock_item`, `account_envelope`, `costing_model`, `costing_model_rate`, `costing_model_envelope`, `costing_model_postage`, `postal_rate`, `settings`. SQL Server fills `<table>_history`. Ask for the past with `FOR SYSTEM_TIME`:

```sql
SELECT * FROM intellidoc.postal_rate FOR SYSTEM_TIME AS OF '2026-03-01' WHERE postal_service_id = 4;   -- as it was on that day (UTC)
SELECT * FROM intellidoc.account FOR SYSTEM_TIME ALL WHERE account_id = 12 ORDER BY sys_start;         -- every version
```

- Updating a row also fires the audit-column trigger (`updated_at`, `updated_by`), which updates it a second time in the same transaction. SQL Server then keeps an extra history row with an empty period (`sys_start = sys_end`). It never matches `FOR SYSTEM_TIME AS OF`; when listing every version, add `WHERE sys_end > sys_start`. The extra rows are small, but they roughly double history growth for tables with that trigger.
- `sys_start` and `sys_end` are hidden: `SELECT *` and inserts are unchanged.
- History is kept 7 years on SQL Server 2017 or later (database compatibility 140+). On 2016 there is no such setting, so `intellidoc.purge_old_history` (migration 0023, corrected in 0025) does it: the watcher runs it once a day, and `npm run db:purge-history -- --preview` (in `ingest`) says what would go. For a table with something to remove it switches versioning off, deletes the rows older than the retention period and switches it on again in one transaction, and writes one line to `audit_log`. The 7 years is a placeholder until the business decides (plan 2.3).
- `TRUNCATE` is refused on these tables. `db:rebuild` and the test set-up switch versioning off before dropping.
- Rarely, two changes to the same row at the same instant can fail with error 13535; the second can simply be tried again.
- Rowversion columns in the history tables are stored as binary(8) by SQL Server; they are not used for concurrency there.

## Retention settings and removing the FileMaker ids (migration 0011, plan 2.3 and 2.4)

**Retention.** Settings has a "Data retention" group with three numbers: the history of changes 7 years (1 to 50), recipient addresses 18 months and recipient names and postcodes 36 months (1 to 600 months each; migration 0024 changed the last two from a whole number of years):
- *Keep the history of changes for* changes the retention period of the nine history tables when it is saved (`intellidoc.apply_history_retention`, which runs as the schema owner because the services cannot alter tables). It needs SQL Server 2017 or later and database compatibility level 140 or higher; on anything older the number is saved and nothing is removed automatically.
- *Keep recipient addresses for* drives the purge described under migration 0012 below (plan 2.3). Customers can override it (on the customer's Details tab, in months).
- *Keep recipient names and postcodes for* drives the second purge, described under migration 0024 below. It is a company setting only.

**FileMaker ids.** The four `legacy_id` columns stay until the cut-over is signed off. The plan, the checklist and a ready (but not applied) script are in `docs/legacy-id-removal.md` and `db/planned/`.

## Removing recipient address lines (migration 0012, plan 2.3)

Recipient addresses are kept for a set time after the job's export date, then the lines below the name are removed. The name (line 1), the postcode and everything about the mailpiece and pack stay, so reports and invoices do not change. The period is 18 months to start with (Settings, Data retention, "Keep recipient addresses for") and a customer can have its own on its Details tab; empty means the company setting.

- **When an address is due:** every mailpiece and pack that uses it is past its period. An address shared by several mailpieces (the same person sending again, or two customers' mail to the same address) is kept until the newest of them has passed its period.
- **How:** `intellidoc.purge_recipient_data` does one batch. The watcher runs it once a day (and five minutes after it starts) until nothing is due, and writes a line to `audit_log` for each batch. Each purged address row gets a random hash and `purged_at`, so later mail to the same address makes a new row.
- **By hand:** `npm run db:purge-recipients -- --preview` in `ingest` says how many addresses and lines would go and changes nothing; without `--preview` it does the removal. Lines that have been removed cannot be brought back (except from a backup), so look at the preview before shortening a period.
- **Not covered here:** print files and the XML and PDF a job came from are outside the database; the workflow software removes them (about 3 months). The packs' best-effort first name and surname and the `match_key` hashes are kept.
- An address no mailpiece or pack uses counts as due.

## Removing names and postcodes (migration 0024, plan 2.3)

After the address lines have gone (18 months), the name and postcode go too, once the job's export date is more than *Keep recipient names and postcodes for* ago (36 months to start with, Settings, Data retention). Line 1 of the address (the name) is emptied, the postcode is emptied, and the best-effort first name and surname on the letters (packs) are cleared. The country, the mailpieces and the packs, with their counts, weights, prices and the account, brand and envelope snapshots, stay, so reports, invoicing and dockets do not change. The `match_key` hashes on the packs are kept.

- **When an address is due:** its lines have already been removed, and every mailpiece and pack that uses it is past the company's identity period. A customer's own address period does not change this one, but because the lines go first, a customer whose own period is longer than the company's keeps the whole address until that period has passed.
- **How:** `intellidoc.purge_identity_data` does one batch; the watcher runs it once a day straight after the address-line purge, and writes a line to `audit_log` for each batch. `intellidoc.address.identity_purged_at` says when.
- **By hand:** `npm run db:purge-identity -- --preview` in `ingest` says how many addresses would be cleared and changes nothing; without `--preview` it does the removal. Names that have been removed cannot be brought back (except from a backup).
- Periods shorter than the address-line period make no sense (the name would go before the lines); the screen does not stop it, but nothing is removed in the wrong order, because the name is only cleared for an address whose lines have already gone.

## Docketing groundwork (migration 0013, plan 3.1)

- **Docketed replaces Despatched.** `batch.current_status` and `batch_event.event_type` use `Docketed` as the last step; rows that said Despatched are renamed and the production gate (no printing, enclosing or docketing before the job's PDF has arrived) works as before.
- **`batch.mailing_date`** is the day the batch is posted. `intellidoc.mailing_date(exported_at, same_day)` gives the export day in UK time for a same-day service, otherwise `intellidoc.next_working_day` of it. The import fills it in when it makes a batch; the migration fills it in for batches that exist, from their job's export date.
- **`intellidoc.bank_holiday`** holds the days that are skipped besides weekends. England and Wales for 2026, 2027 and 2028 are in it as a starting point (check them against your carriers' collection days); keep it up to date on the Settings page, Bank holidays. Changing it does not change the mailing date of batches already made.
- **`intellidoc.docket_file`** has a row for each file docketing makes (mailing summary, international docket, signed for, tracked or recorded data) with its posting date and, where it applies, the provider, service or batch. The mailing summaries and international dockets are recorded in it (3.3); the data files will be (3.4).
- **`settings.dockets_recipients`** is who the docket e-mails go to (the first is the To, the others Cc).

## Docket schedule (migration 0014, plan 3.3)

- **`settings.dockets_automatic`** (off to start with) switches on the watcher making the postal dockets by itself on each working day; **`settings.dockets_send_hour`** (0 to 23, 17 to start with, checked) is the UK clock hour from which it does. See `docs/docketing.md`.

## Docket data folders (migration 0015, plan 3.4)

- **`settings.dockets_tracked_folder`** and **`settings.dockets_recorded_folder`** (empty to start with) are where the tracked and recorded data files are kept, beside the existing `dockets_signed_for_folder`. Each data file goes in the folder for its kind; the files are listed in `docket_file` as `SignedForData`, `TrackedData` and `RecordedData`. See `docs/docketing.md`.

## Production summary (migration 0031)

- **`settings.production_summary_*`** hold the schedule of the production summary report: `_automatic` (off to start with), `_time` (UK time as `HH:MM`, `06:00` to start with, checked), `_days` (a comma list of `Mon` to `Sun`, Monday to Friday to start with), `_skip_bank_holidays` (on to start with; the days are those in `intellidoc.bank_holiday`), `_folder` and `_recipients` (the first address is the To, the rest Cc; either may be empty).
- **`intellidoc.production_summary_file`** has one row for each mailing date the watcher has made the report for (the file name, if it was saved, the counts, and when it was e-mailed), so a restart never makes it twice. See `docs/production-summary.md`.

## Production days (migration 0032)

- **`settings.production_days`** (was `production_summary_days`; Monday to Friday to start with) and **`settings.production_days_skip_bank_holidays`** (was `production_summary_skip_bank_holidays`; on to start with) say which days work is done on. A day is a production day when it is one of the days and, if the second is on, not in `intellidoc.bank_holiday`. Existing values were kept.
- **`intellidoc.is_production_day(date)`** applies them. **`intellidoc.next_working_day`** is now the next production day, and **`intellidoc.mailing_date`** moves a same-day service made on a non-production day to the next production day (it used to stay on the day it was made). Batches that already have a mailing date keep it.
- Used by: the batch mailing date, the production summary schedule and the automatic postal dockets (see `docs/production-summary.md` and `docs/docketing.md`).

## Priority work (migration 0033)

- **`intellidoc.priority_work`** has a row for each job (by its file stem, lower case) that someone gave "Do next" on the Activity screen, with when it was asked. The watcher takes the files of these first, and the print file maker makes their print files first, in the order asked. The row is removed when the job's print files have been made, and the watcher clears any left for more than 14 days. Without the table (an older database) everything runs in the usual order.

## Jobs supplied as chunks (migration 0034)

- **`intellidoc.job_chunk`** has a row for each chunk of a job that was supplied as several XML+PDF pairs: its number in the job, its GUID (worked out from its packs) (unique across all jobs, so a re-sent chunk is refused), the base name and PDF file name, pack and page counts, and `page_offset` (the pages of the chunks before it, which gives the job-wide page order).
- **`intellidoc.job_collecting`** has a row for each customer's job the watcher is holding while it waits for more chunks (chunks received, when the last arrived, when the wait ends). The watcher keeps it in step with its collecting folder; the Activity screen shows the countdown from it.
- **`intellidoc.pack.chunk_id`** (null for an ordinary job) says which chunk a pack came from. A pack's `start_page` / `end_page` are always pages of that chunk's own PDF.

## Start now for a job waiting for chunks (migration 0035)

- **`intellidoc.collecting_start`** has a row for each job (by its `collect_key`) that a person pressed Start now on. The watcher imports that job at its next pass instead of waiting for the wait to end, then removes the row. Chunks still in the inbox are not part of it.
- **`intellidoc.job_collecting.pdf_bytes`** is the total size of the PDFs of the chunks received so far, for the PDF size column of the Activity screen.

## Schema gaps fixed (migration 0036)

- `npm run test:db` found two gaps. `mailpiece.postal_service_id` (migration 0029) had a foreign key but no index, so migration 0036 adds `ix_mailpiece_postal_service` (a plain, offline build: apply it with the services stopped). And `intellidoc.inbox_customer` (migration 0030) was missing from `intellidoc_core_schema.sql`, so a database built from that file lacked it; it is there now.

## Costing module (migration 0037)

- **`intellidoc.charge_group`** holds the groups of charges (name, order, `version`). The three groups that existed as text on `charge` are moved into it.
- **`intellidoc.charge`** now points at its group (`charge_group_id`, empty only for the outer envelope line), and says how it is counted: `basis` (per mailpiece, sheet, colour page, insert and so on) and `applies_when`. It also holds the **default costing model** (`default_cost`, `default_sell_price`, `default_adjustment`), which every new price list starts from. `is_built_in` marks the standard charges, which cannot be deleted or counted differently.
- The column `charge.charge_group` and the constraint `uq_charge_order` are dropped, so the previous version of the application cannot read the changed table. Take a backup, stop the services, run `npm run db:migrate`, then start the new version. Reset a scratch database with `npm run db:rebuild <folder>`.

## Allow chunks of more than 500 packs (migration 0038)

- `intellidoc.settings.allow_large_chunks` (BIT, default off) is the Settings switch "Allow chunks of more than 500 packs". The watcher reads it for every job, so it needs no restart. Safe to apply while the services run.

## Outer envelope chargeable on a price list (migration 0039)

- `intellidoc.costing_model_envelope.is_chargeable` (BIT, default 1). An envelope marked not chargeable is still on the mailpiece's price with its cost, but the customer is charged nothing for it (its sell price and adjustment are not used). Every existing envelope price stays chargeable. Apply it before starting the new version, which reads the column when it prices mail.
