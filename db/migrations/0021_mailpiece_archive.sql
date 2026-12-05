/*
  Migration 0021 (plan 3.3, archiving in DocuWare): what has been sent to DocuWare for each mailpiece.

  A row is made just before the first attempt. archived_at and docuware_document_id are set when DocuWare has accepted the file, and a mailpiece with archived_at set is never sent again. Until then
  attempts, last_attempt_at and last_error say what happened, and the watcher tries again after a longer wait each time.
*/
CREATE TABLE intellidoc.mailpiece_archive (
    mailpiece_id         BIGINT        NOT NULL CONSTRAINT pk_mailpiece_archive PRIMARY KEY CONSTRAINT fk_mailpiece_archive_mp REFERENCES intellidoc.mailpiece (mailpiece_id),
    docuware_document_id NVARCHAR(50)  NULL,
    archived_at          DATETIME2(0)  NULL,
    attempts             INT           NOT NULL CONSTRAINT df_mailpiece_archive_attempts DEFAULT (0),
    last_attempt_at      DATETIME2(0)  NULL,
    last_error           NVARCHAR(1000) NULL,
    CONSTRAINT ck_mailpiece_archive_done CHECK (archived_at IS NULL OR docuware_document_id IS NOT NULL)
);
GO
