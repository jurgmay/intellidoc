/*
  Migration 0016 (plan 3.x, MRDF read-back): what the Bluecrest inserter reports back for a batch.

  The inserter reads the Input file (<batch code>.txt) and, while it runs the job, keeps a Lock file (.ilk). When the job is finished it writes an Output file (.out), one record
  for each mailpiece, and a Select file (.sel) listing the spoilt mailpieces. An empty Select file means nothing was spoilt.

  1. intellidoc.mrdf_file: one row for each kind of file seen for a batch (Lock, Output, Select), so an empty Select file can be told from no Select file yet.
  2. intellidoc.mrdf_output_record: one row for each record of an Output file.
  3. intellidoc.mrdf_select_record: one row for each record of a Select file (a spoilt mailpiece).
  A record is linked to the batch by its job ID (the batch code) and to the mailpiece by its piece ID (the sequence number); mailpiece_id stays empty if that sequence is not found.
  Reading a file again replaces that file's records.
*/
CREATE TABLE intellidoc.mrdf_file (
    mrdf_file_id  BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_mrdf_file PRIMARY KEY,
    batch_id      BIGINT        NOT NULL CONSTRAINT fk_mrdf_file_batch REFERENCES intellidoc.batch (batch_id),
    kind          NVARCHAR(10)  NOT NULL,
    file_name     NVARCHAR(260) NOT NULL,
    file_modified DATETIME2(0)  NULL,          -- when the file was last written (UTC)
    record_count  INT           NOT NULL CONSTRAINT df_mrdf_file_count DEFAULT (0),
    read_at       DATETIME2(0)  NOT NULL CONSTRAINT df_mrdf_file_read DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT uq_mrdf_file UNIQUE (batch_id, kind),
    CONSTRAINT ck_mrdf_file_kind CHECK (kind IN (N'Lock', N'Output', N'Select'))
);
GO
CREATE TABLE intellidoc.mrdf_output_record (
    mrdf_output_record_id BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_mrdf_output_record PRIMARY KEY,
    mrdf_file_id          BIGINT        NOT NULL CONSTRAINT fk_mrdf_out_file REFERENCES intellidoc.mrdf_file (mrdf_file_id) ON DELETE CASCADE,
    batch_id              BIGINT        NOT NULL CONSTRAINT fk_mrdf_out_batch REFERENCES intellidoc.batch (batch_id),
    mailpiece_id          BIGINT        NULL CONSTRAINT fk_mrdf_out_mailpiece REFERENCES intellidoc.mailpiece (mailpiece_id),
    sequence_number       INT           NOT NULL,    -- PieceID
    account_identifier    NVARCHAR(20)  NOT NULL,
    machine_id            NVARCHAR(10)  NOT NULL,
    operator_id           NVARCHAR(10)  NOT NULL,
    mailpiece_status      NVARCHAR(10)  NOT NULL,    -- Good | Bad
    disposition           NVARCHAR(1)   NOT NULL,
    disposition_text      NVARCHAR(25)  NOT NULL,
    cause_bin             NVARCHAR(4)   NOT NULL,
    cause_bin_text        NVARCHAR(20)  NOT NULL,
    status_source         NVARCHAR(25)  NOT NULL,
    exit_location         NVARCHAR(25)  NOT NULL,
    inserted_at           DATETIME2(0)  NULL,        -- as the inserter wrote it (local time, no zone)
    mode                  NVARCHAR(20)  NOT NULL,
    CONSTRAINT uq_mrdf_out_piece UNIQUE (mrdf_file_id, sequence_number)
);
GO
CREATE INDEX ix_mrdf_out_batch ON intellidoc.mrdf_output_record (batch_id, sequence_number);
CREATE INDEX ix_mrdf_out_mailpiece ON intellidoc.mrdf_output_record (mailpiece_id) WHERE mailpiece_id IS NOT NULL;
GO
CREATE TABLE intellidoc.mrdf_select_record (
    mrdf_select_record_id BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_mrdf_select_record PRIMARY KEY,
    mrdf_file_id          BIGINT        NOT NULL CONSTRAINT fk_mrdf_sel_file REFERENCES intellidoc.mrdf_file (mrdf_file_id) ON DELETE CASCADE,
    batch_id              BIGINT        NOT NULL CONSTRAINT fk_mrdf_sel_batch REFERENCES intellidoc.batch (batch_id),
    mailpiece_id          BIGINT        NULL CONSTRAINT fk_mrdf_sel_mailpiece REFERENCES intellidoc.mailpiece (mailpiece_id),
    sequence_number       INT           NOT NULL,    -- PieceID
    account_identifier    NVARCHAR(20)  NOT NULL,
    mailpiece_status      NVARCHAR(10)  NOT NULL,
    disposition           NVARCHAR(1)   NOT NULL,
    disposition_text      NVARCHAR(25)  NOT NULL,
    cause_bin             NVARCHAR(4)   NOT NULL,
    cause_bin_text        NVARCHAR(20)  NOT NULL,
    reprint_index         NVARCHAR(20)  NOT NULL,
    mrdf_name             NVARCHAR(15)  NOT NULL,
    CONSTRAINT uq_mrdf_sel_piece UNIQUE (mrdf_file_id, sequence_number)
);
GO
CREATE INDEX ix_mrdf_sel_batch ON intellidoc.mrdf_select_record (batch_id, sequence_number);
CREATE INDEX ix_mrdf_sel_mailpiece ON intellidoc.mrdf_select_record (mailpiece_id) WHERE mailpiece_id IS NOT NULL;
GO
