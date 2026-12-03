/*
  Migration 0009 (plan 2.2): history for the configuration that sets the price or behaviour of mail.

  Makes these tables system-versioned (SQL Server 2016 or later): account, stock_item, account_envelope, costing_model, costing_model_rate, costing_model_envelope,
  costing_model_postage, postal_rate and settings. Every change or delete keeps the old row in <table>_history with the period (sys_start, sys_end, UTC) it was in force,
  whoever or whatever made the change, so a rate or setting can be explained afterwards even if the application was bypassed.
  Ask it with FOR SYSTEM_TIME, e.g. SELECT * FROM intellidoc.postal_rate FOR SYSTEM_TIME AS OF '2026-03-01' (db/README.md has more).

  The period columns are HIDDEN, so existing queries and inserts are unaffected. The history table is made by SQL Server. TRUNCATE is not allowed on these tables while
  versioning is on (db:rebuild and the test setup switch it off before dropping). Retention is 7 years where the server supports it (2017 or later, compatibility 140+); change the
  number in a later migration if the business decides differently. Old history is not kept on SQL Server 2016: see db/README.md.
*/
DECLARE @tables TABLE (n SYSNAME NOT NULL);
INSERT INTO @tables (n) VALUES (N'account'),(N'stock_item'),(N'account_envelope'),(N'costing_model'),(N'costing_model_rate'),(N'costing_model_envelope'),(N'costing_model_postage'),(N'postal_rate'),(N'settings');

-- How long history is kept. SQL Server 2017 and later (database compatibility 140 or higher) can delete old history itself; on 2016 there is no such setting
-- and history is kept until someone removes it by hand (see db/README.md).
DECLARE @retention NVARCHAR(100) = N'';
IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) >= 14
    EXEC sys.sp_executesql
        N'SELECT @r = CASE WHEN compatibility_level >= 140 AND is_temporal_history_retention_enabled = 1 THEN N'', HISTORY_RETENTION_PERIOD = 7 YEARS'' ELSE N'''' END FROM sys.databases WHERE database_id = DB_ID()',
        N'@r NVARCHAR(100) OUTPUT', @r = @retention OUTPUT;

DECLARE @n SYSNAME, @sql NVARCHAR(MAX);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT n FROM @tables ORDER BY n;
OPEN c; FETCH NEXT FROM c INTO @n;
WHILE @@FETCH_STATUS = 0
BEGIN
    -- hidden period columns: SELECT * and INSERT without a column list behave as before
    SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@n) + N' ADD
        sys_start DATETIME2(7) GENERATED ALWAYS AS ROW START HIDDEN NOT NULL CONSTRAINT ' + QUOTENAME(N'df_' + @n + N'_sys_start') + N' DEFAULT (SYSUTCDATETIME()),
        sys_end   DATETIME2(7) GENERATED ALWAYS AS ROW END   HIDDEN NOT NULL CONSTRAINT ' + QUOTENAME(N'df_' + @n + N'_sys_end') + N' DEFAULT (CONVERT(DATETIME2(7), ''9999-12-31 23:59:59.9999999'')),
        PERIOD FOR SYSTEM_TIME (sys_start, sys_end);';
    EXEC sys.sp_executesql @sql;
    SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@n) + N' SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = intellidoc.' + QUOTENAME(@n + N'_history') + @retention + N'));';
    EXEC sys.sp_executesql @sql;
    FETCH NEXT FROM c INTO @n;
END;
CLOSE c; DEALLOCATE c;
GO
