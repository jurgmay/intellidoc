/*
  Proves that a backup can be restored: restores a full backup under a different name, checks it for corruption, and shows that its data is there.
  It never touches the live database. Run in SQLCMD mode or with sqlcmd, as an account that may restore databases:
    sqlcmd -S HOST -i restore_test.sql -v BACKUP_FILE="D:\Backups\IntelliDoc\intellidoc_FULL_20261203_020000.bak" ^
           DATA_DIR="D:\SQLData" LIVE_DB="intellidoc" COPY_DB="intellidoc_restoretest"
  DATA_DIR is a folder SQL Server can write database files to. COPY_DB must not be an existing database you want to keep: it is replaced.
  To go on from a full backup with log backups, add them with RESTORE LOG ... WITH NORECOVERY, then RESTORE DATABASE ... WITH RECOVERY, as in docs/backup-and-restore.md.
  Drop the copy afterwards:  DROP DATABASE [intellidoc_restoretest];
*/
SET NOCOUNT ON;
DECLARE @file NVARCHAR(500) = N'$(BACKUP_FILE)', @dir NVARCHAR(400) = N'$(DATA_DIR)', @copy SYSNAME = N'$(COPY_DB)', @live SYSNAME = N'$(LIVE_DB)';
IF @copy = @live THROW 50020, N'COPY_DB must be a different name from LIVE_DB', 1;
IF DB_ID(@live) IS NULL THROW 50021, N'LIVE_DB was not found on this server: the file names are read from it', 1;
IF RIGHT(@dir, 1) <> N'\' SET @dir += N'\';
DECLARE @move NVARCHAR(MAX) = N'';
-- The logical file names in the backup are those of the live database (they are kept when a database is restored under another name).
SELECT @move += N', MOVE N''' + f.name + N''' TO N''' + @dir + @copy + N'_' + CAST(f.file_id AS NVARCHAR(10)) + CASE f.type WHEN 1 THEN N'.ldf' ELSE N'.mdf' END + N'''' FROM sys.master_files f WHERE f.database_id = DB_ID(@live);
IF DB_ID(@copy) IS NOT NULL EXEC (N'ALTER DATABASE ' + N'[' + @copy + N'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + @copy + N']');
EXEC (N'RESTORE DATABASE [' + @copy + N'] FROM DISK = N''' + @file + N''' WITH CHECKSUM, RECOVERY, REPLACE' + @move);
EXEC (N'DBCC CHECKDB ([' + @copy + N']) WITH NO_INFOMSGS');
EXEC (N'SELECT ''settings'' AS what, COUNT(*) AS rows_found FROM [' + @copy + N'].intellidoc.settings UNION ALL SELECT ''accounts'', COUNT(*) FROM [' + @copy + N'].intellidoc.account UNION ALL SELECT ''mailpieces'', COUNT(*) FROM [' + @copy + N'].intellidoc.mailpiece UNION ALL SELECT ''batches'', COUNT(*) FROM [' + @copy + N'].intellidoc.batch UNION ALL SELECT ''schema versions'', COUNT(*) FROM [' + @copy + N'].intellidoc.schema_version');
PRINT N'Restored to ' + @copy + N' and checked. Compare these counts with the live database, then drop the copy.';
GO
