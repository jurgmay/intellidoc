/*
  Migration 0012 (plan 2.3): removing recipient address lines once the retention period has passed.

  What is removed: the address lines after the first (street, town and so on) of an address. What stays: line 1 (the addressee's name, as the recipient search treats it), the postcode and
  country, and everything on the mailpieces and packs (counts, weights, prices, the account, brand and envelope snapshots, the packs' best-effort first name and surname), so reports and
  invoicing keep working. The address row's hash is replaced with a random one, so a later job for the same address starts a new row and the purged row is never matched again.

  When: an address is purged once every mailpiece and pack that uses it is older than its retention period, counted from the job's export date. The period is the customer's own
  (account.recipient_retention_years, set on the customer's Details tab) or, when that is empty, the company setting (Settings, Data retention). Mail still inside its period keeps the
  address for everyone who shares it.

  Files outside the database (print files, the XML and PDF the job came from) are not touched here; the workflow software removes those.

  intellidoc.purge_recipient_data does one batch and says what it did; the watcher calls it daily until nothing is left, and "npm run db:purge-recipients -- --preview" shows what would go.
*/
ALTER TABLE intellidoc.account ADD recipient_retention_years INT NULL;
ALTER TABLE intellidoc.address ADD purged_at DATETIME2(0) NULL;
GO
ALTER TABLE intellidoc.account ADD CONSTRAINT ck_account_retention CHECK (recipient_retention_years IS NULL OR recipient_retention_years BETWEEN 1 AND 50);
GO
-- Addresses that are due: not yet purged, and nothing that uses them is still inside its retention period.
CREATE VIEW intellidoc.v_address_expired AS
SELECT a.address_id
FROM intellidoc.address a
WHERE a.purged_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM intellidoc.mailpiece m
                  JOIN intellidoc.job j ON j.job_id = m.job_id
                  JOIN intellidoc.account c ON c.account_id = m.account_id
                  CROSS JOIN intellidoc.settings s
                  WHERE m.address_id = a.address_id
                    AND DATEADD(YEAR, COALESCE(c.recipient_retention_years, s.recipient_retention_years), j.export_date) >= SYSUTCDATETIME())
  AND NOT EXISTS (SELECT 1 FROM intellidoc.pack p
                  JOIN intellidoc.job j ON j.job_id = p.job_id
                  JOIN intellidoc.account c ON c.account_id = p.account_id
                  CROSS JOIN intellidoc.settings s
                  WHERE p.address_id = a.address_id
                    AND DATEADD(YEAR, COALESCE(c.recipient_retention_years, s.recipient_retention_years), j.export_date) >= SYSUTCDATETIME());
GO
CREATE PROCEDURE intellidoc.purge_recipient_data @batch INT = 5000, @preview BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    IF @batch IS NULL OR @batch < 1 THROW 50002, N'The batch size must be 1 or more.', 1;
    CREATE TABLE #due (address_id BIGINT NOT NULL PRIMARY KEY);
    INSERT INTO #due (address_id) SELECT TOP (CASE WHEN @preview = 1 THEN 2147483647 ELSE @batch END) address_id FROM intellidoc.v_address_expired;
    IF @preview = 1
    BEGIN
        SELECT (SELECT COUNT(*) FROM #due) AS addresses,
               (SELECT COUNT(*) FROM intellidoc.address_line l JOIN #due d ON d.address_id = l.address_id WHERE l.line_no > 1) AS lines_removed;
        RETURN;
    END;
    DECLARE @addresses INT = 0, @lines INT = 0;
    BEGIN TRANSACTION;
    CREATE TABLE #done (address_id BIGINT NOT NULL PRIMARY KEY);
    -- the test is made again on each row as it is changed, so an address a job has just started to use is left alone
    UPDATE a SET purged_at = SYSUTCDATETIME(),
                 address_hash = LOWER(CONVERT(CHAR(64), HASHBYTES('SHA2_256', CONCAT(CONVERT(NVARCHAR(36), NEWID()), a.address_id)), 2))
    OUTPUT inserted.address_id INTO #done (address_id)
    FROM intellidoc.address a JOIN #due d ON d.address_id = a.address_id
    WHERE a.purged_at IS NULL AND EXISTS (SELECT 1 FROM intellidoc.v_address_expired v WHERE v.address_id = a.address_id);
    SET @addresses = @@ROWCOUNT;
    DELETE l FROM intellidoc.address_line l JOIN #done x ON x.address_id = l.address_id WHERE l.line_no > 1;
    SET @lines = @@ROWCOUNT;
    IF @addresses > 0
        INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary)
        VALUES (N'system', N'recipient_purge', 0, CONCAT(N'Removed the address lines after the name from ', @addresses, N' address(es) past their retention period (', @lines, N' line(s))'));
    COMMIT TRANSACTION;
    SELECT @addresses AS addresses, @lines AS lines_removed;
END;
GO
