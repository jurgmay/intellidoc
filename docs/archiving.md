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

**The sign-in is not a setting.** The service user's name and password are read from the watcher's environment (`DOCUWARE_USERNAME`, `DOCUWARE_PASSWORD`), like the SMTP password, because the watcher cannot read the encrypted settings. Give the service user the right to store documents in the cabinet and nothing more.

**How values are typed**: the cabinet's own field types decide. Page Count goes in a numeric field as a number and in a text field as text; the mailing date goes in a date field as a date and in a text field as `YYYY-MM-DD`; everything else is text. Nothing is shortened: a value longer than its field is refused by DocuWare and shows as an error.

**Checking it**: `npm run archive:docuware-test` (or `:env` to read `.env`; needs `INTELLIDOC_DB`, `DOCUWARE_USERNAME`, `DOCUWARE_PASSWORD`) signs in, lists the cabinet's index fields and marks any field name set in Settings that the cabinet does not have. Add `-- <batchCode> <printDir> --limit 3` to see what would be sent for the first mailpieces of a batch (nothing is sent), and add `--upload` to really store them. A test document stored this way has to be deleted in DocuWare by hand.

## Still to do

* The upload: a queue run by the watcher after a batch is Docketed, with retries, and a `mailpiece_archive` table recording each upload (DocuWare document, when, attempts, last error) so a retry never uploads a letter twice. A reply lost after DocuWare stored a file is the one case that can double-store, so the queue records the attempt before it sends.
* Showing whether a batch is archived on the Batches page.
