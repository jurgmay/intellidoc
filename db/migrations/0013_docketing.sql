/*
  Migration 0013 (plan 3.1, docketing): the groundwork for postal docketing.

  1. A batch's last status 'Despatched' becomes 'Docketed'. Putting a batch on a postal docket is what despatches it. Rows that say Despatched (batch.current_status and
     batch_event.event_type) are renamed; the checks and the production-gate triggers are recreated with the new word.
  2. intellidoc.bank_holiday: the days no mail is sent besides weekends. England and Wales for 2026 and 2027 are put in as a starting point; check them against the
     days your carriers do not collect and add later years on the Settings page.
  3. batch.mailing_date: the day a batch is posted. The export date (in UK time) for a same-day service, otherwise the next working day. Worked out when the batch is made
     by intellidoc.mailing_date, and filled in here for the batches that exist.
  4. intellidoc.docket_file: one row for each file the docketing makes (mailing summary, international docket, signed for / tracked / recorded data), so a report or the
     audit can find the right file without searching a folder.
  5. settings.dockets_recipients: who the docket e-mails go to (production admin).
*/
-- 1. Docketed replaces Despatched -----------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.batch DROP CONSTRAINT ck_batch_status;
ALTER TABLE intellidoc.batch_event DROP CONSTRAINT ck_batch_event_type;
GO
DISABLE TRIGGER intellidoc.trg_batch_status_gate ON intellidoc.batch;
UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE current_status = N'Despatched';
ENABLE TRIGGER intellidoc.trg_batch_status_gate ON intellidoc.batch;
UPDATE intellidoc.batch_event SET event_type = N'Docketed' WHERE event_type = N'Despatched';
GO
ALTER TABLE intellidoc.batch ADD CONSTRAINT ck_batch_status CHECK (current_status IN (N'Created', N'Printed', N'Enclosed', N'Docketed', N'Cancelled'));
ALTER TABLE intellidoc.batch_event ADD CONSTRAINT ck_batch_event_type CHECK (event_type IN (N'Created', N'Printed', N'Enclosed', N'Docketed', N'Cancelled'));
GO
ALTER TRIGGER intellidoc.trg_batch_event_gate ON intellidoc.batch_event AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 FROM inserted AS i
               INNER JOIN intellidoc.batch AS b ON b.batch_id = i.batch_id
               INNER JOIN intellidoc.job AS j ON j.job_id = b.job_id
               WHERE i.event_type IN (N'Printed', N'Enclosed', N'Docketed') AND j.status <> N'Received')
        THROW 50001, N'Production gate: a batch cannot be printed, enclosed or docketed until the PDF of its job has been received.', 1;
END;
GO
ALTER TRIGGER intellidoc.trg_batch_status_gate ON intellidoc.batch AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF UPDATE(current_status)
       AND EXISTS (SELECT 1 FROM inserted AS i
                   INNER JOIN deleted AS d ON d.batch_id = i.batch_id
                   INNER JOIN intellidoc.job AS j ON j.job_id = i.job_id
                   WHERE i.current_status <> d.current_status AND i.current_status IN (N'Printed', N'Enclosed', N'Docketed') AND j.status <> N'Received')
        THROW 50001, N'Production gate: a batch cannot be printed, enclosed or docketed until the PDF of its job has been received.', 1;
END;
GO

-- 2. Bank holidays --------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE intellidoc.bank_holiday (
    holiday_date DATE          NOT NULL CONSTRAINT pk_bank_holiday PRIMARY KEY,
    name         NVARCHAR(100) NOT NULL
);
GO
INSERT INTO intellidoc.bank_holiday (holiday_date, name) VALUES
    ('2026-01-01', N'New Year''s Day'), ('2026-04-03', N'Good Friday'), ('2026-04-06', N'Easter Monday'), ('2026-05-04', N'Early May bank holiday'),
    ('2026-05-25', N'Spring bank holiday'), ('2026-08-31', N'Summer bank holiday'), ('2026-12-25', N'Christmas Day'), ('2026-12-28', N'Boxing Day (substitute day)'),
    ('2027-01-01', N'New Year''s Day'), ('2027-03-26', N'Good Friday'), ('2027-03-29', N'Easter Monday'), ('2027-05-03', N'Early May bank holiday'),
    ('2027-05-31', N'Spring bank holiday'), ('2027-08-30', N'Summer bank holiday'), ('2027-12-27', N'Christmas Day (substitute day)'), ('2027-12-28', N'Boxing Day (substitute day)');
GO

-- The next day after @from that is a Monday to Friday and not a bank holiday. (1 January 1900 was a Monday, so the remainder is 0 for Monday and 5 and 6 for the weekend.)
CREATE FUNCTION intellidoc.next_working_day (@from DATE) RETURNS DATE
AS
BEGIN
    DECLARE @d DATE = DATEADD(DAY, 1, @from), @n INT = 0;
    WHILE @n < 31 AND (DATEDIFF(DAY, '19000101', @d) % 7 >= 5 OR EXISTS (SELECT 1 FROM intellidoc.bank_holiday WHERE holiday_date = @d))
        SELECT @d = DATEADD(DAY, 1, @d), @n = @n + 1;
    RETURN @d;
END;
GO

-- The posting day of a batch made at @at (UTC): that day in UK time for a same-day service, else the next working day.
CREATE FUNCTION intellidoc.mailing_date (@at DATETIME2(0), @same_day BIT) RETURNS DATE
AS
BEGIN
    DECLARE @day DATE = CAST((@at AT TIME ZONE 'UTC') AT TIME ZONE 'GMT Standard Time' AS DATE);
    RETURN CASE WHEN @same_day = 1 THEN @day ELSE intellidoc.next_working_day(@day) END;
END;
GO

-- 3. batch.mailing_date ---------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.batch ADD mailing_date DATE NULL;
GO
UPDATE b SET mailing_date = intellidoc.mailing_date(j.export_date, a.is_same_day_service)
FROM intellidoc.batch b
INNER JOIN intellidoc.job j ON j.job_id = b.job_id
INNER JOIN intellidoc.account a ON a.account_id = b.account_id;
GO
ALTER TABLE intellidoc.batch ALTER COLUMN mailing_date DATE NOT NULL;
ALTER TABLE intellidoc.batch ADD CONSTRAINT df_batch_mailing DEFAULT (CAST(SYSUTCDATETIME() AS DATE)) FOR mailing_date;
GO
CREATE INDEX ix_batch_mailing ON intellidoc.batch (mailing_date, current_status);
GO

-- 4. Files the docketing makes --------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE intellidoc.docket_file (
    docket_file_id    BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_docket_file PRIMARY KEY,
    kind              NVARCHAR(30)  NOT NULL,      -- what the file is
    posting_date      DATE          NOT NULL,
    postal_provider_id INT          NULL CONSTRAINT fk_docket_file_provider REFERENCES intellidoc.postal_provider (postal_provider_id),
    postal_service_id INT           NULL CONSTRAINT fk_docket_file_service REFERENCES intellidoc.postal_service (postal_service_id),
    batch_id          BIGINT        NULL CONSTRAINT fk_docket_file_batch REFERENCES intellidoc.batch (batch_id),
    file_name         NVARCHAR(260) NOT NULL,      -- the name inside the folder for its kind
    created_at        DATETIME2(0)  NOT NULL CONSTRAINT df_docket_file_at DEFAULT (SYSUTCDATETIME()),
    created_by        NVARCHAR(100) NULL,          -- NULL = the watcher
    emailed_at        DATETIME2(0)  NULL,
    CONSTRAINT ck_docket_file_kind CHECK (kind IN (N'MailingSummary', N'InternationalDocket', N'SignedForData', N'TrackedData', N'RecordedData'))
);
GO
CREATE INDEX ix_docket_file_date ON intellidoc.docket_file (posting_date, kind);
CREATE INDEX ix_docket_file_provider ON intellidoc.docket_file (postal_provider_id);
CREATE INDEX ix_docket_file_service ON intellidoc.docket_file (postal_service_id);
CREATE INDEX ix_docket_file_batch ON intellidoc.docket_file (batch_id);
GO

-- 5. Who the docket e-mails go to -----------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.settings ADD dockets_recipients NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_dockets_to DEFAULT (N'');
GO
