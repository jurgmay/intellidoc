# Archiving mailpieces in DocuWare

Archiving is done in DocuWare, not by IntelliDoc, so IntelliDoc only has to hand each mailpiece over. The decisions:

* **Each mailpiece is archived on its own**, in the DocuWare cabinet that already exists. Staff and customers both read the files in DocuWare, so customer access is a DocuWare permission on the customer field.
* **The archived file is the print version**: the pages of the envelope as printed, with the barcodes and page marks, all the packs that went into it, and the blank page that starts each pack on a front. It is cut from the batch's print file using the page range stored on each pack (`pack.output_start_page` and `output_end_page`). A mailpiece is never split across print files.
* **Reprints are not archived.** A reprint recreates a damaged mailpiece, so the original is the archived copy. A spoilt mailpiece is archived like any other.
* **Only customers with archiving switched on** (`account.is_archive_mailpieces` on the owner of the account tree) are archived, never a cancelled batch or mailpiece.
* **Index fields** given to DocuWare, as the cabinet was built: Document Type and Document Status (fixed texts, *Mailpiece* and *Archived* to start with), Recipient Name (address line 1), Address 1 to 6 (lines 2 to 7), Country (empty for the UK), Postcode, Mailpiece ID (batch code and sequence number, `1234-000007`, which is also the file name), Page Count (pages of the archived file), Postal Service, Postal Format, Weight Band (`0-100g`), Customer, Mailing Date, and Metadata (the passthrough values, one `key=value` pair to a line). There are no fields for the archive tags, batch code, sequence number or job on their own.

## Built so far

`ingest/src/archive/items.ts`:

* `loadArchiveItems(pool, batchCode)` lists the mailpieces of a batch with their pages and fields, or says why there is nothing to archive.
* `PrintFileCutter` opens the batch's print files once and cuts each mailpiece into a PDF of its own.

`npm run archive:cut -- <batchCode> <printDir> <outDir>` (or `archive:cut:env`) cuts a whole batch into a folder with an `index.json` of the fields, to check by eye before DocuWare is connected. The print files must still be in `printDir`.

## The DocuWare connection (built, not yet run against the live cabinet)

`ingest/src/archive/docuware.ts` is a client for the DocuWare Platform REST API (DocuWare Cloud): it finds the organisation's identity service, signs a service user in with the password grant, reads the cabinet's index fields and stores a PDF with its index values in one multipart request. It signs in again once if DocuWare answers 401, and gives clear errors (`DocuwareError`: config, network, auth, cabinet, upload). It was written from DocuWare's published documentation and tested against a fake DocuWare only, so the first run against the real cabinet is the real test.

**Settings** (Settings page, *DocuWare archive*; migrations 0019 and 0020): *Archive in DocuWare* (off to start with), the organisation address (`https://yourcompany.docuware.cloud`), the file cabinet ID, the database name of the index field for each piece of information above (filled in as the cabinet has them: `RECIPIENT_NAME`, `ADDRESS_1`, ...), and the two fixed texts. A field whose name is empty is not sent, and neither is an empty value.

**The sign-in** is in Settings too: *Service user name* and *Service user password* (the password is stored encrypted, like the other passwords). The watcher decrypts it with `INTELLIDOC_SECRET_KEY`, so the watcher's `.env` needs the same key as the API's. The old `DOCUWARE_USERNAME` and `DOCUWARE_PASSWORD` in `.env` are used only if Settings has nothing. Give the service user the right to store documents in the cabinet and nothing more.

**How values are typed**: the cabinet's own field types decide. Page Count goes in a numeric field as a number and in a text field as text; the mailing date goes in a date field as a date and in a text field as `YYYY-MM-DD`; everything else is text. Nothing is shortened: a value longer than its field is refused by DocuWare and shows as an error.

**Checking it**: `npm run archive:docuware-test` (or `:env` to read `.env`; needs `INTELLIDOC_DB` and, for the saved password, `INTELLIDOC_SECRET_KEY`) signs in, lists the cabinet's index fields and marks any field name set in Settings that the cabinet does not have. Add `-- <batchCode> <printDir> --limit 3` to see what would be sent for the first mailpieces of a batch (nothing is sent), and add `--upload` to really store them. A test document stored this way has to be deleted in DocuWare by hand.

## The upload queue (`ingest/src/archive/queue.ts`)

The watcher runs the queue every minute (when the Out folder is set in Settings, because that is where the print files are read from). It does nothing unless **Archive in DocuWare** is on in Settings.

* **What waits**: a batch that is *Docketed*, was created in the last 7 days (the print files are not kept longer), belongs to a customer that archives mailpieces, and has mailpieces not yet archived. Cancelled mailpieces are never archived; spoilt ones are, and reprints are not.
* **What is written down** (`intellidoc.mailpiece_archive`, migration 0021): one row per mailpiece, made *before* the first attempt, with the attempt count, the time of the last attempt, the last error, and, when DocuWare has accepted the file, `archived_at` and the DocuWare document ID. A mailpiece with `archived_at` set is never sent again.
* **Retries**: a failed mailpiece is tried again after 5 minutes, then 10, 20, 40 and so on, never waiting more than 4 hours, until the batch is 7 days old. A refusal for one mailpiece does not stop the others; a network or sign-in failure stops the run, and nothing is written down for the mailpieces it did not try.
* **Checks before sending**: the run reads the cabinet's fields first; if a field name in Settings is not in the cabinet it stops and says which, and no mailpiece is touched.
* **At most 100 mailpieces a run**, so a large batch is archived over a few minutes.
* **The log** says each problem once (not every minute) and how many mailpieces were archived.
* **The one risk**: if DocuWare stores a file but its reply is lost, the retry stores that letter a second time. The queue cannot tell, and the duplicate has the same Mailpiece ID, so it can be found and deleted in DocuWare.

`npm run archive:run -- <printDir>` (or `archive:run:env`) runs the queue once by hand, as the watcher would, and says what it did. It stores real documents.

The **Batches page** shows the progress of each batch of a customer that archives, in a DocuWare column: *All 14 archived*, or *3 of 14 archived* with *Waiting to be sent* (or *After the batch is docketed*), and in red how many failed and what went wrong with the latest one. For each mailpiece, in SSMS:

```sql
SELECT b.batch_code, m.sequence_number, a.attempts, a.last_attempt_at, a.last_error
FROM intellidoc.mailpiece_archive AS a
INNER JOIN intellidoc.mailpiece AS m ON m.mailpiece_id = a.mailpiece_id
INNER JOIN intellidoc.batch AS b ON b.batch_id = m.batch_id
WHERE a.archived_at IS NULL ORDER BY b.batch_code, m.sequence_number;
```

## Still to do

* Country is sent as the code in the database (`GB`); say if DocuWare should have the country name, or nothing for the UK.
