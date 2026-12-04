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

## Decisions so far

- Docketed replaces Despatched. Putting a batch on a docket is the despatch. (Answered 4 December.)
- A scan screen, as in FileMaker.
- The mailing summary is an Excel file in a new layout, not the old template.
- In scope: the mailing summary per provider and service, international dockets, the postal docket in the mailpiece audit report, and the 'Signed for' data file.

## Proposed build

| Step | What |
|---|---|
| 3.1 | Migration: the batch status and event type `Despatched` becomes `Docketed` (existing rows and the CHECK constraints), a `mailing_date` on the batch worked out at import, and `docket_file` (provider, service or batch, posting date, kind, file name, created at, created by) so the audit report finds the right file without searching a folder. |
| 3.2 | API and screen: scan or type batch codes into a list, show what each is (customer, service, mailing date, status), confirm to mark them Docketed. Only batches that are Enclosed and whose job PDF has arrived can be docketed. Already docketed and cancelled batches are refused with the reason. |
| 3.3 | Mailing summary and international dockets as Excel, made for a posting date from the batches that are docketed that day or are waiting for it, kept in the dockets folder and recorded in `docket_file`. Emailed to the production admin address on weekdays by the watcher, and creatable by hand for any date. |
| 3.4 | The 'Signed for' data file, made for a batch when it is docketed. |
| 3.5 | The mailpiece audit report adds the docket for the mailpiece's posting date. |

## Open questions

1. Is Docketed set by the scan (the operator confirms what was handed to the carrier), or does the mailing summary mark batches Docketed as FileMaker does? The first is safer: a report can be run twice without changing anything.
2. Mailing date for "next working day": does it need bank holidays, and where is that calendar kept?
3. 'Signed for' data file: which batches get one (only signed for, tracked and recorded services, or every batch), who receives it, and are the columns above still what the carrier expects?
4. Who gets the weekday mailing summary email, and is it one email per provider and service or one with all files?
5. International dockets: a quantity per country needs the country on each mailpiece. Is the country code on the address enough, as the FileMaker `docketCell` lookup assumes?
