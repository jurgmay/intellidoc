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

## Still to do

Spoils regeneration (a new PDF of the Select file's letters with the original batch code and a spoils run sheet), taking spoilt mailpieces off the batch when it is docketed, linking reprints scanned the same day back to the batch, and a new docket sheet for the complete batch.
