/*
  Migration 0035: start a job that is waiting for chunks now, and show the size of its PDFs.

  job_collecting.pdf_bytes: the total size of the PDFs of the chunks received so far (the PDF size column of the Activity screen). NULL when the watcher has not said.
  collecting_start: a person pressed Start now on a job that is waiting for chunks. The watcher imports that job at its next pass instead of waiting for the wait to end, then removes the row.
  It has no foreign key to job_collecting because the watcher replaces that whole table each time its list changes.
*/
ALTER TABLE intellidoc.job_collecting ADD pdf_bytes BIGINT NULL;
GO
CREATE TABLE intellidoc.collecting_start (
    collect_key   NVARCHAR(60) NOT NULL CONSTRAINT pk_collecting_start PRIMARY KEY,   -- the same key as job_collecting.collect_key
    requested_at  DATETIME2(3) NOT NULL CONSTRAINT df_collecting_start_requested DEFAULT (SYSUTCDATETIME())
);
GO
