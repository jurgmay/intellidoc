# Production summary

A one-page-per-screenful list, for production, of everything that is to be mailed on a mailing date. It replaces the FileMaker "Hybrid Mail Production Summary".

## What it shows

- **Mailing date** at the top right of every page (dd/mm/yyyy), with the Intellidoc logo on the left.
- A **heading for each customer** (the batch's invoicing account, as on the run sheet) and, underneath it in teal, the **brand** when the batches are for one of its brands. Customers are A to Z; a customer's own batches come before those of its brands; brands are A to Z.
- A **line for each batch**, in batch code order: batch code, enclosing (`ME` machine enclosing, `HP` hand enclosing, `RC` reception), postal provider, postal format, postal service and the number of mailpieces.
- A total of batches and mailpieces at the end, and page numbers (the FileMaker report had neither).

Which batches: those whose `mailing_date` is the date chosen, whatever stage they have reached (printed, enclosed or already docketed). Cancelled batches, and cancelled mailpieces, are left out, and so is a batch with no mailpieces left. The postal service shown is the batch's own; a mailpiece whose postage was changed by hand (migration 0029) is still counted in its batch.

## Making it by hand

Reports, then **Production summary**: choose the mailing date (today to start with), **Show report** for the table or **PDF** for the file. It can be made for any date, as often as needed, and does not touch the automatic run.

## Making it automatically

Settings, **Production summary** (General tab):

| Setting | Meaning |
| --- | --- |
| Make the production summary automatically | Off to start with. |
| Make the production summary at | UK time, 24-hour (`06:00` to start with). |
| Make it on these days | Tick the days of the week (Monday to Friday to start with). |
| Do not make it on bank holidays | On to start with. The bank holidays are those on the Bank holidays tab. A bank holiday is skipped even on a ticked day. |
| Production summary folder | Where the PDF is saved. Leave empty to only e-mail it. |
| Production summary e-mail recipients | First address is the To, the rest Cc. Leave empty to only save it. |

The watcher checks every minute. On a ticked day that is not an excluded bank holiday, once the UK clock has reached the set time, it makes the report for **that day's mailing date**, saves it and/or e-mails it, and records the date in `production_summary_file`. It does this once for each date: a restart does not repeat it, and if the watcher was not running at the set time it makes the report when it next runs that day (so switching the setting on after the time has passed makes today's report straight away). Nothing is made on a day that is not ticked, so there is no catching up afterwards.

- A folder that is set but missing or not writable stops that day's report, with an error in the watcher log (once), and it tries again each minute until the folder works.
- An e-mail that cannot be sent (no mail server, **Send e-mail** off, a refusal) is logged as an error. The report is still saved and recorded and is **not** sent again later; make it again from the Reports page and send it by hand.
- A day with no batches still makes the report (it says nothing is due), so the e-mail always arrives.
- With neither a folder nor recipients set, the watcher logs a warning once and makes nothing.
