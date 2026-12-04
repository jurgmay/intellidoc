# Postal docketing (plan 3.x): what FileMaker does and what we will build

Status: plan only. Nothing is built yet. The open questions at the end need answers first.

## What FileMaker does today

Read from the DDR (scripts `@Create Docketing Reports`, `@Send Docketing Reports`, `@Find Postal Docket`, `@Create International Dockets`, `Write Mailpiece Address Data File`, the Production screen and its scan window).

1. **Mailing date.** Each batch gets a mailing date when it is created: the export date for a same-day service, otherwise the next working day.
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
- No mail is posted on bank holidays. They are kept in a table that can be edited in Settings (Bank holidays); England and Wales for 2026 and 2027 are in it to start with.
- 'Signed for', tracked and recorded services each get their own data file, so a batch's file goes to the folder for its kind.
- The country code on the address is enough to count international mail per country.
- In scope: the mailing summary, international dockets, the 'Signed for', tracked and recorded data files, and the postal docket in the mailpiece audit report.

## Build

| Step | What | State |
|---|---|---|
| 3.1 | Migration 0013: Despatched becomes Docketed; `batch.mailing_date`, worked out when the batch is made (same-day service: the day it was made in UK time; otherwise the next working day, skipping weekends and bank holidays); `bank_holiday` with a Settings tab; `docket_file`; the docket recipients setting. | Built, see `db/README.md`. |
| 3.2 | The Docketing page: scan or type batch codes into a list, see each batch (customer, job, service, mailing date, mailpieces, status) and whether it can be docketed, then confirm. A batch cannot be docketed twice, after it was cancelled, or before the PDF of its job has arrived (a rejected PDF holds it too). A batch not yet recorded as enclosed, or with a mailing date later than today, is allowed with a warning, because nothing in IntelliDoc records printing or enclosing yet; this can be made strict when the MRDF read-back is built. Confirming adds a Docketed event naming the signed-in user. | Built. |
| 3.3 | Mailing summary and international dockets as Excel, made for a posting date from the batches docketed that day, kept in the dockets folder and recorded in `docket_file`. One e-mail for each provider and service, sent by the watcher on working days and made by hand for any date. | Planned. |
| 3.4 | The signed for, tracked and recorded data files, made when a batch is docketed. | Planned. |
| 3.5 | The mailpiece audit report adds the docket for the mailpiece's posting date. | Planned. |

## Still to settle before 3.4

The columns of the data files. FileMaker writes Reference, Address 1 to 6, Postcode, Weight, Format, Service, Signed For, Despatch Date and Email Address. I will use those for all three kinds unless a carrier needs something else.
