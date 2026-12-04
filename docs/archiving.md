# Archiving mailpieces in DocuWare

Archiving is done in DocuWare, not by IntelliDoc, so IntelliDoc only has to hand each mailpiece over. The decisions:

* **Each mailpiece is archived on its own**, in the DocuWare cabinet that already exists. Staff and customers both read the files in DocuWare, so customer access is a DocuWare permission on the customer field.
* **The archived file is the print version**: the pages of the envelope as printed, with the barcodes and page marks, all the packs that went into it, and the blank page that starts each pack on a front. It is cut from the batch's print file using the page range stored on each pack (`pack.output_start_page` and `output_end_page`). A mailpiece is never split across print files.
* **Reprints are not archived.** A reprint recreates a damaged mailpiece, so the original is the archived copy. A spoilt mailpiece is archived like any other.
* **Only customers with archiving switched on** (`account.is_archive_mailpieces` on the owner of the account tree) are archived, never a cancelled batch or mailpiece.
* **Index fields** given to DocuWare: customer and its three archive tags, batch code, sequence number, mailpiece reference (job number/batch code/sequence number), job, mailing date, recipient name (address line 1), the first address line (line 2), postcode, country and the passthrough values.

## Built so far

`ingest/src/archive/items.ts`:

* `loadArchiveItems(pool, batchCode)` lists the mailpieces of a batch with their pages and fields, or says why there is nothing to archive.
* `PrintFileCutter` opens the batch's print files once and cuts each mailpiece into a PDF of its own.

`npm run archive:cut -- <batchCode> <printDir> <outDir>` (or `archive:cut:env`) cuts a whole batch into a folder with an `index.json` of the fields, to check by eye before DocuWare is connected. The print files must still be in `printDir`.

## Still to do

* The DocuWare connection (settings, a service user, a test button) and the mapping of the fields above to the cabinet's index fields.
* The upload: a queue run by the watcher after a batch is Docketed, with retries, and a `mailpiece_archive` table recording each upload (DocuWare document, when, attempts, last error) so a retry never uploads a letter twice.
* Showing whether a batch is archived on the Batches page.
