/*
  Backs up the IntelliDoc database. Run in SQLCMD mode or with sqlcmd, as an account that may back up the database, from a scheduled task or SQL Agent job.
    Full (nightly):   sqlcmd -S HOST -i backup.sql -v DB_NAME="intellidoc" BACKUP_DIR="D:\Backups\IntelliDoc" KIND="FULL"
    Log (hourly):     sqlcmd -S HOST -i backup.sql -v DB_NAME="intellidoc" BACKUP_DIR="D:\Backups\IntelliDoc" KIND="LOG"
  Each backup gets its own file named with the date and time, is compressed, has page checksums, and is checked with RESTORE VERIFYONLY afterwards.
  BACKUP_DIR must exist and be writable by the SQL Server service account (not by you). Keep copies on another machine too.
  Log backups need the FULL recovery model (see docs/backup-and-restore.md).
*/
SET NOCOUNT ON;
DECLARE @db SYSNAME = N'$(DB_NAME)', @kind NVARCHAR(10) = UPPER(N'$(KIND)'), @dir NVARCHAR(400) = N'$(BACKUP_DIR)';
IF @kind NOT IN (N'FULL', N'LOG') THROW 50010, N'KIND must be FULL or LOG', 1;
IF RIGHT(@dir, 1) <> N'\' SET @dir += N'\';
DECLARE @stamp NVARCHAR(20) = REPLACE(REPLACE(REPLACE(CONVERT(NVARCHAR(19), SYSDATETIME(), 120), N'-', N''), N':', N''), N' ', N'_');
DECLARE @file NVARCHAR(500) = @dir + @db + N'_' + @kind + N'_' + @stamp + CASE WHEN @kind = N'LOG' THEN N'.trn' ELSE N'.bak' END;
DECLARE @sql NVARCHAR(MAX) = CASE WHEN @kind = N'LOG'
  THEN N'BACKUP LOG ' + QUOTENAME(@db) + N' TO DISK = @f WITH COMPRESSION, CHECKSUM, INIT, NAME = @n'
  ELSE N'BACKUP DATABASE ' + QUOTENAME(@db) + N' TO DISK = @f WITH COMPRESSION, CHECKSUM, INIT, NAME = @n' END;
DECLARE @name NVARCHAR(200) = @db + N' ' + @kind + N' ' + @stamp;
EXEC sp_executesql @sql, N'@f NVARCHAR(500), @n NVARCHAR(200)', @f = @file, @n = @name;
RESTORE VERIFYONLY FROM DISK = @file WITH CHECKSUM;
PRINT N'Backed up and verified: ' + @file;
GO
