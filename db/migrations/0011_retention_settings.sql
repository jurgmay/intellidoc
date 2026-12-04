/*
  Migration 0011 (plan 2.3, part): two retention settings, both 7 years until the business decides otherwise.

  history_retention_years    how long the nine history tables from 0009 keep old versions. Saving the setting calls intellidoc.apply_history_retention, which changes the
                             tables' retention period. That works on SQL Server 2017 or later with the database at compatibility level 140 or higher; elsewhere the number is
                             stored and nothing is removed automatically.
  recipient_retention_years  how long recipient addresses and mailpiece data may be kept. Stored for the purge planned in 2.3; nothing reads it yet and nothing is deleted.

  The services cannot alter tables, so the procedure runs as the schema owner (EXECUTE AS OWNER). It touches only the retention period of tables that are already
  system-versioned in the intellidoc schema, and takes a whole number of years from 1 to 50.
*/
ALTER TABLE intellidoc.settings ADD
    history_retention_years   INT NOT NULL CONSTRAINT df_settings_hist_years DEFAULT (7),
    recipient_retention_years INT NOT NULL CONSTRAINT df_settings_recip_years DEFAULT (7);
GO
ALTER TABLE intellidoc.settings ADD CONSTRAINT ck_settings_retention CHECK (history_retention_years BETWEEN 1 AND 50 AND recipient_retention_years BETWEEN 1 AND 50);
GO
CREATE PROCEDURE intellidoc.apply_history_retention @years INT
WITH EXECUTE AS OWNER
AS
BEGIN
    SET NOCOUNT ON;
    IF @years IS NULL OR @years < 1 OR @years > 50 THROW 50001, N'History retention must be a whole number of years from 1 to 50.', 1;
    DECLARE @supported BIT = 0;
    IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) >= 14
        EXEC sys.sp_executesql
            N'SELECT @r = CASE WHEN compatibility_level >= 140 AND is_temporal_history_retention_enabled = 1 THEN 1 ELSE 0 END FROM sys.databases WHERE database_id = DB_ID()',
            N'@r BIT OUTPUT', @r = @supported OUTPUT;
    IF @supported = 1
    BEGIN
        DECLARE @sql NVARCHAR(MAX) = N'';
        SELECT @sql += N'ALTER TABLE intellidoc.' + QUOTENAME(name) + N' SET (SYSTEM_VERSIONING = ON (HISTORY_RETENTION_PERIOD = ' + CAST(@years AS NVARCHAR(10)) + N' YEARS));'
        FROM sys.tables WHERE schema_id = SCHEMA_ID(N'intellidoc') AND temporal_type = 2 ORDER BY name;
        EXEC sys.sp_executesql @sql;
    END;
    SELECT @supported AS applied;   -- 1 = the tables now keep history for @years; 0 = this server cannot do that
END;
GO
