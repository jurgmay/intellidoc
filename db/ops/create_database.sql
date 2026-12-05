/*
  Creates the empty IntelliDoc database with the options the live system needs. Run it once, as an administrator, in SQLCMD mode (SSMS: Query > SQLCMD Mode) or with sqlcmd:
    sqlcmd -S HOST -i create_database.sql -v DB_NAME="intellidoc" COLLATION="Latin1_General_CI_AS"
  DB_NAME    the database to create. For the live database use a name that does NOT contain test, scratch, tmp or dev, so the tools that rebuild scratch databases refuse it. A rehearsal database should contain one of those words (e.g. intellidoc-rehearsal-tmp) so it can be rebuilt.
  COLLATION  must be the collation of the database you developed and tested in (the tests and the "contains" search assume case-insensitive, accent-sensitive text). Check it there with:
               SELECT DATABASEPROPERTYEX(N'<dev database>', 'Collation');
             Write DEFAULT to use the server's collation (only if that is the same).
  It creates the database in the server's default data and log folders, sets the FULL recovery model (needed for log backups and point-in-time restore) and the newest compatibility level
  this server supports, and stops if the database already exists. It creates no tables: the next step is "npm run db:migrate" (docs/go-live-checklist.md).
  FULL recovery behaves like SIMPLE until the first full backup is taken, so take one straight after the migration (the checklist says when).
*/
SET NOCOUNT ON;
DECLARE @db SYSNAME = N'$(DB_NAME)', @collation SYSNAME = N'$(COLLATION)';
IF DB_ID(@db) IS NOT NULL THROW 50020, N'That database already exists. This script only creates a new one.', 1;
IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) < 13 THROW 50021, N'IntelliDoc needs SQL Server 2016 or later (system-versioned tables).', 1;
IF @db LIKE N'%test%' OR @db LIKE N'%scratch%' OR @db LIKE N'%tmp%' OR @db LIKE N'%dev%' PRINT N'Note: this name contains test, scratch, tmp or dev, so the rebuild tools will accept it. Fine for a rehearsal; do not use such a name for the live database.';
IF @collation <> N'DEFAULT' AND NOT EXISTS (SELECT 1 FROM sys.fn_helpcollations() WHERE name = @collation) THROW 50023, N'That collation is not known to this server.', 1;
DECLARE @sql NVARCHAR(MAX) = N'CREATE DATABASE ' + QUOTENAME(@db) + CASE WHEN @collation = N'DEFAULT' THEN N'' ELSE N' COLLATE ' + @collation END + N';';
EXEC sys.sp_executesql @sql;
DECLARE @level INT = (CAST(SERVERPROPERTY('ProductMajorVersion') AS INT)) * 10;   -- 2016 = 13 -> 130, 2017 = 14 -> 140, 2019 = 15 -> 150
SET @sql = N'ALTER DATABASE ' + QUOTENAME(@db) + N' SET RECOVERY FULL;'
         + N'ALTER DATABASE ' + QUOTENAME(@db) + N' SET COMPATIBILITY_LEVEL = ' + CAST(@level AS NVARCHAR(10)) + N';'
         + N'ALTER DATABASE ' + QUOTENAME(@db) + N' SET PAGE_VERIFY CHECKSUM;';
EXEC sys.sp_executesql @sql;
SELECT name AS [database], collation_name AS collation, recovery_model_desc AS recovery_model, compatibility_level, page_verify_option_desc AS page_verify
FROM sys.databases WHERE name = @db;
PRINT N'Created. Next: db:migrate against this database (docs/go-live-checklist.md, step 2).';
GO
