# Postal docketing (plan 3.x): what FileMaker does and what we will build

Status: 3.1 to 3.5 are built (groundwork, the scan screen, the mailing summary and international dockets, the data files, the docket in the audit report). Phase 3's postal docketing is complete.

## What FileMaker does today

Read from the DDR (scripts `@Create Docketing Reports`, `@Send Docketing Reports`, `@Find Postal Docket`, `@Create International Dockets`, `Write Mailpiece Address Data File`, the Production screen and its scan window).

1. **Mailing date.** Each batch gets a mailing date when it is created: the export date for a same-day service, otherwise the next production day. A same-day service made on a day that is not a production day is mailed on the next one.
2. **Docketed flag.** A batch has `isDocketed` (0 or 1). The Production screen shows it next to printed and enclosed, and its status text says "awaiting collection" or "has been posted".
3. **Scan batches for docketing.** On the Production screen an operator scans batch codes from the run sheets into a list (`docketing_scannedBatchesList`). The list can be accepted or cancelled.
4. **Mailing summary (the postal docket).** For a posting date the script finds the batches for that mailing date that are not yet docketed and groups them by postal provider and service. A batch with no postal provider is logged as an error and left out. For each provider and service it fills the Excel template from Settings and saves `IntelliDoc Summary - <provider> - <service> (<dd-mm-yyyy>).xlsx`. Each row is a batch: job number, account name, batch code, mailpieces (Letter or Large Letter column), counts per weight band (100, 250, 500, 750 g) and per zone (UK, Europe, rest of world, USA, unknown). Below the rows are totals. Every batch it lists is marked docketed. It runs on the server each weekday, and can be forced for any day, and the files are emailed to production admin.
5. **International dockets.** For each undocketed international batch it fills a second template with the job reference ("job / HYBRID / customer / BATCH code"), the heaviest mailpiece weight, the postal format, a pallet count of 1, and a quantity per country.
6. **Finding a docket later.** The mailpiece audit report looks in the postal dockets folder for the `.xls` file created on the mailpiece's posting date and includes it with the audit.
7. **'Signed for' data file.** For a batch, one CSV is written to a data folder: `<batch code> - <customer>.csv` with the columns Reference, Address 1 to 6, Postcode, Weight, Format, Service, Signed For, Despatch Date, Email Address. The reference is `<job number>/<batch code>/<number>`.

One thing in the FileMaker report looks like a mistake and will not be copied: the totals for the 250, 500 and 750 g bands are only shown when the 100 g total is above 250, 500 and 750.

## Decisions

Answered on 4 December.

- Docketed replaces Despatched. Putting a batch on a postal docket is the despatch.
- The scan marks a batch Docketed. Running a report changes nothing, so it can be run again for any date.
- A scan screen, as in FileMaker.
- The mailing summary is an Excel file in a new layout, not the old template, one file per postal provider and service for each posting date, and one e-mail for each of those.
- Who the docket e-mails go to is a setting (Settings, Network tab, Postal docketing). FileMaker has five groups: Production admin (mailing summaries and international dockets), Run sheets, Sales reports, Production planning (the daily production summary) and System alerts. Production admin is added now as `dockets_recipients`; Run sheets and System alerts already exist as `runSheetRecipients` and `alertRecipients`; the other two come with the features that use them.
- Which days are production days is set in Settings, General, Production days (the days of the week, and whether bank holidays count). Mailing dates, the production summary and the automatic dockets all use it. Bank holidays are kept in a table that can be edited in Settings (Bank holidays); England and Wales for 2026 and 2027 are in it to start with.
- 'Signed for', tracked and recorded services each get their own data file, so a batch's file goes to the folder for its kind.
- The country code on the address is enough to count international mail per country.
- In scope: the mailing summary, international dockets, the 'Signed for', tracked and recorded data files, and the postal docket in the mailpiece audit report.

## Build

| Step | What | State |
|---|---|---|
| 3.1 | Migration 0013: Despatched becomes Docketed; `batch.mailing_date`, worked out when the batch is made (same-day service: the day it was made in UK time; otherwise the next working day, skipping weekends and bank holidays); `bank_holiday` with a Settings tab; `docket_file`; the docket recipients setting. | Built, see `db/README.md`. |
| 3.2 | The Docketing page: scan or type batch codes into a list, see each batch (customer, job, service, mailing date, mailpieces, status) and whether it can be docketed, then confirm. A batch cannot be docketed twice, after it was cancelled, or before the PDF of its job has arrived (a rejected PDF holds it too). A batch not yet recorded as enclosed, or with a mailing date later than today, is allowed with a warning, because nothing in IntelliDoc records printing or enclosing yet; this can be made strict when the MRDF read-back is built. Confirming adds a Docketed event naming the signed-in user. | Built. |
| 3.3 | Mailing summary and international dockets as Excel, made for a posting date from the batches docketed that day, kept in the dockets folder and recorded in `docket_file`. One e-mail for each provider and service, sent by the watcher on working days and made by hand for any date. | Built, see below. |
| 3.4 | The signed for, tracked and recorded data files, made when a batch is docketed (migration 0015 adds the tracked and recorded folders). | Built, see below. |
| 3.5 | The mailpiece audit report adds the docket for the mailpiece's posting date. | Built, see below. |

## The postal dockets (3.3)

**Batches waiting to be docketed, and the scan dialog.** Under the scan box the Docketing page lists every batch that has not been docketed or cancelled and whose job's PDF has arrived (`GET /api/dockets/pending`, oldest mailing date first, at most 500; Refresh reloads it, and it reloads by itself after docketing). A scanned code is checked against that list. If the batch is on it, a dialog opens showing its customer, job, service, mailing date, mailpieces and any warning; scanning the same code a second time (the scanner's Enter) confirms the dialog and puts the batch in the list to be docketed, so the operator can stay on the scanner. A different code scanned in the dialog is refused with a message and the dialog stays open; Escape or Cancel closes it with nothing added. The Open button on a row does the same for a mouse. A code that is not on the list (already docketed, cancelled, or its PDF not received) is looked up and added as before, with the reason it cannot be docketed. Confirming still happens with the Docket button.

**Leaving mailpieces off a docket.** Sometimes a mailpiece has a problem the MRDF process did not catch and must not go with its batch. In the scan dialog the operator types the sequence numbers of those mailpieces (for example `12, 40-45`); the numbers are on the mailpieces' barcodes. When the batch is docketed those mailpieces are left off its postal docket and data files, and the outcome says how many. Rules: a mailpiece must exist in the batch and not be cancelled, spoilt (a spoilt mailpiece is already deducted until its reprint is scanned) or already left off; and not every mailpiece of a batch can be left off (leave the batch undocketed instead). A bad request refuses that batch, which stays undocketed.

They are kept as a spoils run of kind `Held` (`spoils_run.kind`, migration 0028), so the existing rules apply unchanged: a held mailpiece is deducted from the batch's docket and data files and is added under the batch code to the docket of the day the run is docketed. A held run has no print file and does not appear on the Spoils page; reprint runs and held runs are numbered separately.

**Docketing them later.** A docketed batch with mailpieces left off stays in the waiting list (warning: "Docketed on ... without mailpieces ..."). Scanning it opens the dialog, which lists the mailpieces left off instead of the entry box; the second scan adds it to the list, and the Docket button dockets all of them on today's docket (the batch's own docket entry is not repeated). Their signed for, tracked or recorded data files are made for that day. The held mailpieces of a batch are all docketed together. API: `POST /api/dockets/confirm` takes `{ codes, hold? }` with `hold` as `{ "<batch code>": [sequence numbers] }`, and answers with `held` (batches docketed with some left off) and `released` (batches whose left-off mailpieces were docketed now) beside `docketed` and `refused`.

**Posting date.** A batch's posting date is the UK day on which production docketed it (the day of its `Docketed` event), not its mailing date. A docket for a day therefore covers exactly the batches scanned that day, and making it again later gives the same batches. Cancelled batches and cancelled mailpieces are left out.

**Mailing summary.** One Excel file for each postal provider and service name, `IntelliDoc Summary - <provider> - <service> (dd-mm-yyyy).xlsx`. Services of one provider with the same name but a different format (2nd Class letter and large letter) share a file, which is why the format is a column. A row for each batch: job number, account (the invoicing account), batch code, mailpieces, then the mailpieces by format (Letter, Large Letter, Parcel), by weight band (up to 100 g, 101 - 250 g, 251 - 500 g, 501 - 750 g, over 750 g, not banded) and by zone (UK, Europe, rest of world, USA, unknown), and a totals row. Every total is shown; the FileMaker report left some weight totals out. The totals are formulas and also carry their values, so a viewer that does not calculate shows them. It is set up to print on one page wide, landscape, A4.

- The weight band is the band the mailpiece was priced in (the rate's top weight), put in the smallest of 100, 250, 500 and 750 g that holds it. A mailpiece with no rate (it was not priced) is counted as not banded.
- The zone comes from the country code on the address: UK is Great Britain, Guernsey, Jersey and the Isle of Man; the USA is US; Europe is the list in `ingest/src/dockets/zones.ts` (the EU, EEA, Switzerland, the Balkans, Eastern Europe, Turkey and the small states); everything else is rest of world; no country, or something that is not a two-letter code, is unknown. If a carrier draws Europe differently, change that list.

**International docket.** One file for each batch whose service name contains "international" (the rule the run sheet uses for its globe badge): `IntelliDoc International Docket - <job number> - <account> - <batch code> (dd-mm-yyyy).xlsx`. It has the job reference as FileMaker wrote it (`<job number> / HYBRID / <account> / <batch code>`), the posting date, provider, service, format, the weight of the heaviest mailpiece, one pallet, the total, and the number of mailpieces to each country (name and code, most first).

**Saving and recording.** Files go in the postal dockets folder (Settings, Postal docketing), which must exist. Each is written under a temporary name and renamed, so nothing sees half a file; a file made again for the same day replaces the old one. Each file has a row in `docket_file`, updated (not repeated) when the file is made again; its `emailed_at` is cleared because the file changed.

**E-mail.** One message for each provider and service: the summary and the international dockets of that service's batches attached, a plain-text list of the batches in the body, the first docket recipient (Settings) as the To and the others as Cc. It needs the mail server (Settings, Email settings, with *Send e-mail* on) and at least one recipient; without them the files are still made and the result says why nothing was sent.

**When.** The watcher makes them by itself once on each production day (Settings, Production days) when *Make the postal dockets automatically* is on (Settings, Postal docketing; it starts off) and the UK clock has reached *Make the postal dockets from* (hour, 17 to start with) and at least one batch has been docketed that day. Whether it has done so is read from `docket_file` (a file made by the watcher), so a restart does not send them twice. A batch docketed after that is not in the files; the watcher writes that to its log once, and the dockets can be made again by hand, for any day, with the Make dockets button on the Docketing page (with or without e-mail) or `npm run dockets -- --date 2026-12-04 [--email]` in `ingest`. Making them by hand never changes a batch.

## The data files (3.4)

**Which batches.** A batch gets a data file for each of the kinds its postal service is: *signed for*, *tracked* and *recorded* are three flags on the service (Settings, Postal rates). A plain service gets none. A service that is more than one kind gets a file in the folder of each.

**When.** As the batch is docketed: confirming on the Docketing page dockets the batches first, then the API makes the data files of the batches just docketed. A problem with the files (a folder not set, not there, or not writable) never stops a batch being docketed; the page says what was made and what was not. *Make dockets* for a day (and `npm run dockets`) makes the data files of that day's batches again, replacing the old ones, which is how to catch up once a folder has been put right.

**Where.** `<batch code> - <customer>.csv` in the folder for its kind: *'Signed for' data folder*, *Tracked data folder* or *Recorded data folder* (Settings, Postal docketing). Each folder must exist and be writable by the API. The customer is the invoicing account. Each file is written under a temporary name and renamed, and each is recorded in `docket_file` as `SignedForData`, `TrackedData` or `RecordedData` with the batch, so the audit report (3.5) can find it. A file made again for the same day is updated, not repeated.

**The file.** UTF-8, CRLF line ends, no byte order mark. A header row, then a row for each mailpiece in printing order (cancelled mailpieces are left out). Columns, as FileMaker wrote them:

| Column | Holds |
| --- | --- |
| Reference | `<job number>/<batch code>/<number>`, the number being the mailpiece's place in the batch; `<batch code>/<number>` when the account has no job number |
| Address 1 to 6 | The address lines above the postcode, in order. More than six: the rest are joined with commas onto Address 6. Fewer: the others are empty |
| Postcode | The postcode |
| Weight | Grams; empty when the mailpiece has none |
| Format | Letter, Large Letter or Parcel |
| Service | The postal service's name |
| Signed For | Y for a signed for service, N for tracked and recorded |
| Despatch Date | The UK day the batch was docketed, dd/mm/yyyy |
| Email Address | Empty: IntelliDoc holds no e-mail address for a recipient |

A field with a comma, a quote or a line break is quoted, and quotes are doubled.

**To check.** I used the FileMaker columns for all three kinds. If a carrier needs other columns, a different date format or an e-mail address, that is a change to `ingest/src/dockets/datafile.ts`.

## The docket in the audit report (3.5)

FileMaker looked in the dockets folder for the file made on the mailpiece's posting date. Now each docket file is recorded in `docket_file`, so the report asks the database instead of searching a folder.

- **Which day.** The UK day of the batch's `Docketed` event, the same day the dockets were made for. A mailpiece whose batch has not been docketed shows "Not docketed yet" and has no docket.
- **Which files.** The files recorded for that day for the mailpiece's own batch: its signed for, tracked or recorded data file and, for an international batch, its international docket. The mailing summary is not included, because it lists every customer's batches for that provider and service, and another batch's files are not either.
- **On the page.** Each mailpiece's page gets a *Posted* line and a line for each file with its name, and says *attached* or why it is not.
- **In the PDF.** The files are attached to the PDF itself (the attachments pane of the PDF reader), read back from the folders in Settings, once each however many mailpieces share them. A file that is gone, or would take the total past 40 MB (one file may not be over 20 MB), is named on the page and left out; the report is still made.
- **Privacy.** Only the batch's own files are attached, so a report shows nothing of other customers' batches. The report's panel has *Attach the postal docket*, on to start with, to leave the attachments out; the page still says when the mailpiece was posted and names the files.

## Spoils and the docket

Spoilt mailpieces are deducted from the batch's docket and data files, and added back on the day their spoils run is scanned. See "Docketing spoils" in `mrdf-readback.md`.

## Changing the postage when docketing

The scan dialog (see the docketing page) lets the operator move chosen mailpieces to another provider, service or weight band before the batch is docketed.

- **Choosing.** Type the mailpiece sequence numbers (ranges allowed), pick a provider, a service and a weight band, then *Add change*. Several changes can be added; a mailpiece can be in only one. Only bands in force today are offered (`GET /api/dockets/postage-options`). The editor is not shown when releasing held mailpieces.
- **Storing.** The mailpiece's `postal_rate_id` (the weight band) and `postal_format_id` are updated, and `mailpiece.postal_service_id` (migration 0029) is set to the new service, or back to NULL when it is the batch's own service. NULL means "the batch's service", so existing data is unchanged.
- **Re-pricing.** Only the changed mailpieces are re-priced, and a line is written to the audit log (entity `batch`).
- **Order.** Changes are made before the batch is docketed, so the docket and data files use the new postage. If a change is refused (cancelled or docketed batch, overlapping or unknown sequences, a band not in force) nothing is changed and the batch is not docketed. A batch that has already been docketed cannot have its postage changed.
- **Dockets and data files.** Mailpieces are grouped by `COALESCE(mailpiece.postal_service_id, batch.postal_service_id)`, so a changed mailpiece appears under its new provider and service. A batch split across services gets one data file per service, named `<batch> - <customer> - <service>`.
- **API.** `POST /api/dockets/confirm` accepts `changes` (`{ "<batchCode>": [{ "sequences": [3, 4], "rateId": 12 }] }`) and returns `changed` in the outcome.
