# MRDF read-back (Bluecrest inserter)

The inserter reads the Input file we write (`<batch code>.txt`, see `ingest/src/compose/mrdf.ts`) and reports back in three files, all named by the batch code:

| File | Folder setting | What it means |
| --- | --- | --- |
| `.ilk` Lock | Lock folder | The inserter is running the job. Gone when the job is finished. Binary; IntelliDoc only notes that it exists. |
| `.out` Output | Output folder | Written when the job is complete: one record (647 characters) for each mailpiece with its status (Good / Bad), disposition, cause, machine, operator, exit and time. |
| `.sel` Select | Select folder | The spoilt mailpieces, one record (626 characters) each. An empty file means nothing was spoilt. |

Records begin with the job ID (the batch code, 10), the piece ID (the sequence number, 6) and the account (20), so each one is tied to its batch and mailpiece. The field positions are in `ingest/src/mrdf/readback.ts`; they come from the FileMaker fields `MRDF_OutputRecords` and `MRDF_SelectRecords` and were checked against a real batch (82314).

## What the watcher does (once a minute)

* Reads the three folders from Settings, Bluecrest File-Based folders (a folder that is not a full path is taken from the network path).
* A file is read when it is new or has changed, and only once it is at least 10 seconds old, so a file the inserter is still writing is left alone.
* Stores it in `mrdf_file` (one row per batch and kind, so an empty Select file is told from none yet), `mrdf_output_record` and `mrdf_select_record`. Reading a changed file replaces its records.
* A record whose sequence number is not a mailpiece of the batch is stored without a mailpiece; a file for a code that is not a batch, a short line or a missing folder is reported in the log.
* The note for a Lock file is dropped when the inserter removes the file.

## A finished run

A Select file of size 0 means the inserter has finished the run. The watcher then (`ingest/src/mrdf/complete.ts`, the same as FileMaker did):

* records the batch as **Enclosed**, dated by when the Select file was written (a batch that is already Enclosed or Docketed gets no second event);
* moves the batch's Input (`.txt`), Output, Select and Lock files into the archive folder (the "Archive name" setting) inside each of the four folders;
* waits, without doing anything, while the Output file is in its folder but has not been read yet, so nothing is archived before its records are stored.

If the archive name is not set the batch is still recorded as Enclosed, the files are left where they are, and the log says so. A batch whose Select file lists spoils is not marked Enclosed by this: that happens when the Select file is empty.

## Spoils runs

When a Select file lists spoilt mailpieces, a spoils run is made for the batch (`ingest/src/spoils/run.ts`):

* **One print file of just the spoilt letters.** They keep the batch code and their own sequence numbers, so the control marks and MRDF codes are the same as on the first print. Named `<job number> - IntelliDoc - <customer> - <batch code> - Spoils <n>.pdf`.
* **A spoils run sheet**: the batch's run sheet counted for the spoilt mailpieces only, headed "SPOILS - REPRINT RUN n", with the sequence numbers in the Comments row (`255, 304`; three or more in a row become a range, `10-12`).
* No new MRDF file is written; the reprints are not run through the inserter again.
* The run is recorded in `spoils_run`, `spoils_run_file` and `spoils_run_mailpiece`. A mailpiece is in one run only, so reading the Select file again never reprints it twice. The batch itself is not changed.
* The watcher makes the run by itself when "Make print files automatically" is on and the Out folder is set in Settings. Otherwise: `npm run spoils -- <batch code> <outDir> [pdfDir] [--sequences 255,304]` (with `--sequences` it reprints those mailpieces instead, by hand).

## Docketing spoils (migration 0018)

One mechanism covers all of it: **scanning a spoils run's barcode sets `spoils_run.docketed_at`** (`docketSpoilsRuns` in `ingest/src/spoils/docket.ts`).

* The batch's docket and data files **leave out** every mailpiece listed in a Select file or belonging to a spoils run (`DOCKET_PIECES_SQL`, `loadDataBatches`).
* A spoils run's mailpieces are **added back** on the UK day its `docketed_at` falls in, under the same batch code.
  * Docketed the same day as the batch: they merge into the batch's docket entry and data file, so the batch is complete again (`mergeDataBatches`).
  * Docketed on a later day: they get an entry of their own on that day, with that day as the despatch date.
* A day with only a spoils run counts as a docketed day for the scheduler.
* A run already docketed is refused a second time. The operator re-makes the day's dockets to print the sheet for the complete batch.

Needs `npm run db:migrate` (0018). DB tests: `npm run test:db` (`test/db/spoilsDocketing.test.ts`).

## The Spoils page (its own menu item, after Docketing; it used to be a panel on the Docketing page)

* `GET /api/dockets/spoils?codes=` shows, for each batch, whether the inserter is running it (Lock file), the Good/Bad counts of its Output file, the number of spoilt mailpieces in its Select file and its spoils runs (with their sequence numbers and whether they have been scanned).
* `POST /api/dockets/spoils/docket {codes}` is the scan of the reprints: for each batch it calls `docketSpoilsRuns` then makes the data files of the days the runs land on (`makeDataFilesForSpoilsRuns`). A problem with one batch (or with the data files) is reported for that batch and never stops the others or un-dockets the run.
* When the reprints join a batch that was docketed the same day, the panel offers "Make the dockets for <day> again", which is the existing make-dockets call: it prints the new docket sheet for the complete batch.

## Still to do

* Nothing for spoils. The inserter status is shown on this panel only; the Batches page does not show it yet.
