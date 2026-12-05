/*
  Migration 0024 (plan 2.3): retention in months, and removing the name and postcode as well.

  1. Recipient addresses are kept for 18 months (it was a whole number of years, 7). After that the address lines below the name are removed, as before (migration 0012).
     Settings.recipient_retention_years becomes recipient_retention_months (18), and the customer's own period, account.recipient_retention_years, becomes
     account.recipient_retention_months (a period a customer already had is carried over, in months). v_address_expired counts months.
  2. After 3 years (identity_retention_months, 36) the name and the postcode go too: line 1 of the address is emptied, the postcode is emptied, and the packs' best-effort first name and
     surname are cleared. This is a company setting only. It applies to an address whose lines have already been removed, counted from the same job export dates (v_address_identity_due),
     so a customer whose own period is longer than the company's keeps the whole address until that period has passed. The mailpieces and packs, with their counts, weights, prices and
     account, brand and envelope snapshots, stay, so reports, invoicing and dockets are unchanged. The country stays.
  intellidoc.purge_identity_data does one batch; the watcher calls it daily after purge_recipient_data, and "npm run db:purge-identity -- --preview" shows what would go.
*/
-- settings ---------------------------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.settings ADD
    recipient_retention_months INT NOT NULL CONSTRAINT df_settings_recip_months DEFAULT (18),
    identity_retention_months  INT NOT NULL CONSTRAINT df_settings_ident_months DEFAULT (36);
GO
ALTER TABLE intellidoc.settings DROP CONSTRAINT ck_settings_retention;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_recip_years;
ALTER TABLE intellidoc.settings DROP COLUMN recipient_retention_years;
GO
ALTER TABLE intellidoc.settings ADD CONSTRAINT ck_settings_retention CHECK (history_retention_years BETWEEN 1 AND 50 AND recipient_retention_months BETWEEN 1 AND 600 AND identity_retention_months BETWEEN 1 AND 600);
GO
-- accounts ---------------------------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.account ADD recipient_retention_months INT NULL;
GO
UPDATE intellidoc.account SET recipient_retention_months = recipient_retention_years * 12 WHERE recipient_retention_years IS NOT NULL;
ALTER TABLE intellidoc.account DROP CONSTRAINT ck_account_retention;
ALTER TABLE intellidoc.account DROP COLUMN recipient_retention_years;
GO
ALTER TABLE intellidoc.account ADD CONSTRAINT ck_account_retention CHECK (recipient_retention_months IS NULL OR recipient_retention_months BETWEEN 1 AND 600);
GO
-- addresses whose lines are due to go ----------------------------------------------------------------------------------------------------------------------------------
ALTER VIEW intellidoc.v_address_expired AS
SELECT a.address_id
FROM intellidoc.address a
WHERE a.purged_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM intellidoc.mailpiece m
                  JOIN intellidoc.job j ON j.job_id = m.job_id
                  JOIN intellidoc.account c ON c.account_id = m.account_id
                  CROSS JOIN intellidoc.settings s
                  WHERE m.address_id = a.address_id
                    AND DATEADD(MONTH, COALESCE(c.recipient_retention_months, s.recipient_retention_months), j.export_date) >= SYSUTCDATETIME())
  AND NOT EXISTS (SELECT 1 FROM intellidoc.pack p
                  JOIN intellidoc.job j ON j.job_id = p.job_id
                  JOIN intellidoc.account c ON c.account_id = p.account_id
                  CROSS JOIN intellidoc.settings s
                  WHERE p.address_id = a.address_id
                    AND DATEADD(MONTH, COALESCE(c.recipient_retention_months, s.recipient_retention_months), j.export_date) >= SYSUTCDATETIME());
GO
-- names and postcodes -------------------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.address ADD identity_purged_at DATETIME2(0) NULL;
GO
-- Addresses whose lines have gone and whose name and postcode are now due: nothing that uses them is still inside the company's identity period.
CREATE VIEW intellidoc.v_address_identity_due AS
SELECT a.address_id
FROM intellidoc.address a
WHERE a.purged_at IS NOT NULL AND a.identity_purged_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM intellidoc.mailpiece m
                  JOIN intellidoc.job j ON j.job_id = m.job_id
                  CROSS JOIN intellidoc.settings s
                  WHERE m.address_id = a.address_id AND DATEADD(MONTH, s.identity_retention_months, j.export_date) >= SYSUTCDATETIME())
  AND NOT EXISTS (SELECT 1 FROM intellidoc.pack p
                  JOIN intellidoc.job j ON j.job_id = p.job_id
                  CROSS JOIN intellidoc.settings s
                  WHERE p.address_id = a.address_id AND DATEADD(MONTH, s.identity_retention_months, j.export_date) >= SYSUTCDATETIME());
GO
CREATE PROCEDURE intellidoc.purge_identity_data @batch INT = 5000, @preview BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    IF @batch IS NULL OR @batch < 1 THROW 50002, N'The batch size must be 1 or more.', 1;
    CREATE TABLE #due (address_id BIGINT NOT NULL PRIMARY KEY);
    INSERT INTO #due (address_id) SELECT TOP (CASE WHEN @preview = 1 THEN 2147483647 ELSE @batch END) address_id FROM intellidoc.v_address_identity_due;
    IF @preview = 1
    BEGIN
        SELECT (SELECT COUNT(*) FROM #due) AS addresses,
               (SELECT COUNT(*) FROM intellidoc.pack p JOIN #due d ON d.address_id = p.address_id WHERE p.recipient_first_name IS NOT NULL OR p.recipient_surname IS NOT NULL) AS packs_cleared;
        RETURN;
    END;
    DECLARE @addresses INT = 0, @packs INT = 0;
    BEGIN TRANSACTION;
    CREATE TABLE #done (address_id BIGINT NOT NULL PRIMARY KEY);
    -- the test is made again on each row as it is changed, so an address a job has just started to use is left alone
    UPDATE a SET identity_purged_at = SYSUTCDATETIME(), postcode = N''
    OUTPUT inserted.address_id INTO #done (address_id)
    FROM intellidoc.address a JOIN #due d ON d.address_id = a.address_id
    WHERE a.identity_purged_at IS NULL AND EXISTS (SELECT 1 FROM intellidoc.v_address_identity_due v WHERE v.address_id = a.address_id);
    SET @addresses = @@ROWCOUNT;
    UPDATE l SET text = N'' FROM intellidoc.address_line l JOIN #done x ON x.address_id = l.address_id WHERE l.line_no = 1;
    UPDATE p SET recipient_first_name = NULL, recipient_surname = NULL FROM intellidoc.pack p JOIN #done x ON x.address_id = p.address_id
    WHERE p.recipient_first_name IS NOT NULL OR p.recipient_surname IS NOT NULL;
    SET @packs = @@ROWCOUNT;
    IF @addresses > 0
        INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary)
        VALUES (N'system', N'identity_purge', 0, CONCAT(N'Removed the name and postcode of ', @addresses, N' address(es) past their retention period (', @packs, N' pack name(s) cleared)'));
    COMMIT TRANSACTION;
    SELECT @addresses AS addresses, @packs AS packs_cleared;
END;
GO
