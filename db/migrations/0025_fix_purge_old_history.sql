/*
  Migration 0025: fix for migration 0023. purge_old_history put "versioning off", the DELETE and "versioning on" in one batch, and SQL Server refuses to compile a DELETE on a
  history table while versioning is on ("Cannot delete rows from a temporal history table"). The three statements now run as separate batches, still inside one transaction.
*/
ALTER PROCEDURE intellidoc.purge_old_history @preview BIT = 0
WITH EXECUTE AS OWNER
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @years INT = (SELECT history_retention_years FROM intellidoc.settings WHERE settings_id = 1);
    IF @years IS NULL OR @years < 1 THROW 50001, N'The history retention setting is missing.', 1;

    DECLARE @builtIn BIT = 0;
    IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) >= 14
        EXEC sys.sp_executesql
            N'SELECT @r = CASE WHEN compatibility_level >= 140 AND is_temporal_history_retention_enabled = 1 THEN 1 ELSE 0 END FROM sys.databases WHERE database_id = DB_ID()',
            N'@r BIT OUTPUT', @r = @builtIn OUTPUT;
    DECLARE @done TABLE (table_name SYSNAME NOT NULL, rows_removed BIGINT NOT NULL);
    IF @builtIn = 1 BEGIN SELECT table_name, rows_removed FROM @done; RETURN; END;

    DECLARE @cutoff DATETIME2(7) = DATEADD(YEAR, -@years, SYSUTCDATETIME());
    DECLARE @t SYSNAME, @h SYSNAME, @sql NVARCHAR(MAX), @n BIGINT;
    DECLARE c CURSOR LOCAL FAST_FORWARD FOR
        SELECT t.name, h.name FROM sys.tables t JOIN sys.tables h ON h.object_id = t.history_table_id
        WHERE t.schema_id = SCHEMA_ID(N'intellidoc') AND t.temporal_type = 2 ORDER BY t.name;
    OPEN c; FETCH NEXT FROM c INTO @t, @h;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        SET @sql = N'SELECT @n = COUNT_BIG(*) FROM intellidoc.' + QUOTENAME(@h) + N' WHERE sys_end < @cutoff';
        EXEC sys.sp_executesql @sql, N'@n BIGINT OUTPUT, @cutoff DATETIME2(7)', @n = @n OUTPUT, @cutoff = @cutoff;
        IF @n > 0
        BEGIN
            IF @preview = 0
            BEGIN
                BEGIN TRANSACTION;
                -- Three separate batches: SQL Server will not compile a DELETE on a history table while versioning is still on.
                SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@t) + N' SET (SYSTEM_VERSIONING = OFF);';
                EXEC sys.sp_executesql @sql;
                SET @sql = N'DELETE FROM intellidoc.' + QUOTENAME(@h) + N' WHERE sys_end < @cutoff;';
                EXEC sys.sp_executesql @sql, N'@cutoff DATETIME2(7)', @cutoff = @cutoff;
                SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@t) + N' SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = intellidoc.' + QUOTENAME(@h) + N'));';
                EXEC sys.sp_executesql @sql;
                COMMIT TRANSACTION;
            END;
            INSERT INTO @done (table_name, rows_removed) VALUES (@t, @n);
        END;
        FETCH NEXT FROM c INTO @t, @h;
    END;
    CLOSE c; DEALLOCATE c;

    IF @preview = 0 AND EXISTS (SELECT 1 FROM @done)
        INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary)
        SELECT N'system', N'history_purge', 0, CONCAT(N'Removed ', SUM(rows_removed), N' old version(s) of rows from ', COUNT(*), N' history table(s), older than ', @years, N' year(s)') FROM @done;
    SELECT table_name, rows_removed FROM @done ORDER BY table_name;
END;
GO
