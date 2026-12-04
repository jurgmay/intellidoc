/*
  Migration 0017 (plan 3.x, spoils): the reprint runs made for mailpieces the inserter spoilt.

  A spoils run keeps the batch code of the batch it belongs to. It has its own print file(s) and run sheet, holding only the spoilt mailpieces, which keep their sequence numbers.
  1. intellidoc.spoils_run: one row for each run of a batch (1, 2, ...).
  2. intellidoc.spoils_run_file: the print file(s) of the run.
  3. intellidoc.spoils_run_mailpiece: the mailpieces in the run. A mailpiece is in at most one run, so reading the Select file again never reprints it twice.
*/
CREATE TABLE intellidoc.spoils_run (
    spoils_run_id   BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_spoils_run PRIMARY KEY,
    batch_id        BIGINT        NOT NULL CONSTRAINT fk_spoils_run_batch REFERENCES intellidoc.batch (batch_id),
    run_number      INT           NOT NULL,           -- 1, 2, ... for the batch
    mailpiece_count INT           NOT NULL,
    page_count      INT           NOT NULL,
    created_at      DATETIME2(0)  NOT NULL CONSTRAINT df_spoils_run_created DEFAULT (SYSUTCDATETIME()),
    created_by      NVARCHAR(100) NULL,               -- NULL = the watcher
    CONSTRAINT uq_spoils_run UNIQUE (batch_id, run_number),
    CONSTRAINT ck_spoils_run_number CHECK (run_number >= 1)
);
GO
CREATE TABLE intellidoc.spoils_run_file (
    spoils_run_id  BIGINT        NOT NULL CONSTRAINT fk_spoils_file_run REFERENCES intellidoc.spoils_run (spoils_run_id) ON DELETE CASCADE,
    segment_number INT           NOT NULL,
    file_name      NVARCHAR(260) NOT NULL,
    CONSTRAINT pk_spoils_run_file PRIMARY KEY (spoils_run_id, segment_number)
);
GO
CREATE TABLE intellidoc.spoils_run_mailpiece (
    spoils_run_id   BIGINT NOT NULL CONSTRAINT fk_spoils_mp_run REFERENCES intellidoc.spoils_run (spoils_run_id) ON DELETE CASCADE,
    mailpiece_id    BIGINT NOT NULL CONSTRAINT fk_spoils_mp_mailpiece REFERENCES intellidoc.mailpiece (mailpiece_id),
    batch_id        BIGINT NOT NULL CONSTRAINT fk_spoils_mp_batch REFERENCES intellidoc.batch (batch_id),
    sequence_number INT    NOT NULL,
    CONSTRAINT pk_spoils_run_mailpiece PRIMARY KEY (spoils_run_id, mailpiece_id),
    CONSTRAINT uq_spoils_mailpiece UNIQUE (mailpiece_id)   -- a mailpiece is reprinted once; a second spoil of the reprint is made by hand
);
GO
CREATE INDEX ix_spoils_mp_batch ON intellidoc.spoils_run_mailpiece (batch_id);
GO
