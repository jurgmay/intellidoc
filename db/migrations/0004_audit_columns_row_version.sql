/*
  Migration 0004 (plan 1.2 and the database half of 1.3): who made and changed each row, when, and a row version.

  created_at / created_by   set when the row is inserted. created_by is the signed-in user the API reports (see below), else the SQL login that ran the statement.
  updated_at / updated_by   set by an AFTER UPDATE trigger, so a change made straight in SQL is dated and attributed too. NULL until the first change.
  row_version               ROWVERSION: changes on every update. The API (plan 1.3) refuses a save made against an older one.

  The API names the user for each transaction with sp_set_session_context 'actor'; with none set, SUSER_SNAME() is used. Rows that existed before this
  migration have created_by NULL and a created_at of the time of the migration (job.created_at is taken from export_date).

  Tables: account, brand, stock_item, account_envelope, costing_model, postal_rate, paper, envelope_size, insert_size (everything above), job (created_at only), and the
  costing model's rate, envelope and postage rows (created_at and created_by only: they are replaced as a set whenever the model is saved, and the model row carries the version).
*/
ALTER TABLE intellidoc.account ADD
    created_by NVARCHAR(200) NULL CONSTRAINT df_account_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.brand ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_brand_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_brand_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.stock_item ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_stock_item_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_stock_item_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.account_envelope ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_account_envelope_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_account_envelope_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.costing_model ADD
    created_by NVARCHAR(200) NULL CONSTRAINT df_costing_model_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.postal_rate ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_postal_rate_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_postal_rate_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.paper ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_paper_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_paper_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.envelope_size ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_envelope_size_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_envelope_size_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.insert_size ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_insert_size_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_insert_size_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.costing_model_rate ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_costing_model_rate_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_costing_model_rate_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME()));
GO
ALTER TABLE intellidoc.costing_model_envelope ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_costing_model_envelope_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_costing_model_envelope_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME()));
GO
ALTER TABLE intellidoc.costing_model_postage ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_costing_model_postage_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_costing_model_postage_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME()));
GO
ALTER TABLE intellidoc.job ADD created_at DATETIME2(0) NULL;
GO
UPDATE intellidoc.job SET created_at = export_date;
GO
ALTER TABLE intellidoc.job ALTER COLUMN created_at DATETIME2(0) NOT NULL;
ALTER TABLE intellidoc.job ADD CONSTRAINT df_job_created DEFAULT (SYSUTCDATETIME()) FOR created_at;
GO
CREATE TRIGGER intellidoc.tr_account_touch ON intellidoc.account AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.account x JOIN inserted i ON i.account_id = x.account_id;
END;
GO
CREATE TRIGGER intellidoc.tr_brand_touch ON intellidoc.brand AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.brand x JOIN inserted i ON i.brand_id = x.brand_id;
END;
GO
CREATE TRIGGER intellidoc.tr_stock_item_touch ON intellidoc.stock_item AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.stock_item x JOIN inserted i ON i.stock_item_id = x.stock_item_id;
END;
GO
CREATE TRIGGER intellidoc.tr_account_envelope_touch ON intellidoc.account_envelope AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.account_envelope x JOIN inserted i ON i.account_envelope_id = x.account_envelope_id;
END;
GO
CREATE TRIGGER intellidoc.tr_costing_model_touch ON intellidoc.costing_model AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.costing_model x JOIN inserted i ON i.costing_model_id = x.costing_model_id;
END;
GO
CREATE TRIGGER intellidoc.tr_postal_rate_touch ON intellidoc.postal_rate AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.postal_rate x JOIN inserted i ON i.postal_rate_id = x.postal_rate_id;
END;
GO
CREATE TRIGGER intellidoc.tr_paper_touch ON intellidoc.paper AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.paper x JOIN inserted i ON i.paper_id = x.paper_id;
END;
GO
CREATE TRIGGER intellidoc.tr_envelope_size_touch ON intellidoc.envelope_size AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.envelope_size x JOIN inserted i ON i.envelope_size_id = x.envelope_size_id;
END;
GO
CREATE TRIGGER intellidoc.tr_insert_size_touch ON intellidoc.insert_size AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.insert_size x JOIN inserted i ON i.insert_size_id = x.insert_size_id;
END;
GO
