# Backup and restore

## What to back up

| What | How often | Notes |
|---|---|---|
| SQL Server database `intellidoc` | Full nightly, log every 15 to 30 minutes | Needs the FULL recovery model (`ALTER DATABASE intellidoc SET RECOVERY FULL;`). |
| `ingest/.env` and `api/.env` | After any change | They hold the database login and mail settings. |
| `INTELLIDOC_SECRET_KEY` | Once, kept apart from the database backups | Saved passwords in Settings are encrypted with it. Without it they cannot be read after a restore. |
| The In, Out, Hold and Processed files folders and the Bluecrest Input folder (Settings, IntelliDoc folders) | With the server's normal file backup | Source XML and PDFs and the produced files. |

## Taking backups

`db/ops/backup.sql` is run with `sqlcmd` and these variables: `DB_NAME`, `BACKUP_DIR`, `KIND` (`FULL` or `LOG`). It writes a compressed, checksummed, timestamped file and verifies it.

```
sqlcmd -S server -E -b -i db\ops\backup.sql -v DB_NAME=intellidoc BACKUP_DIR=D:\Backups KIND=FULL
sqlcmd -S server -E -b -i db\ops\backup.sql -v DB_NAME=intellidoc BACKUP_DIR=D:\Backups KIND=LOG
```

Schedule them with SQL Server Agent (jobs with a T-SQL or CmdExec step), or with Windows Task Scheduler where Agent is not available (SQL Server Express). Keep at least 14 days of full backups and the logs since the oldest, and copy them off the server.

## Checking they are happening

In `ingest`, with `INTELLIDOC_DB` set: `npm run db:backup-status`. It prints the age of the last full and log backups and the recovery model. For a database marked live (`npm run db:mark-live`) it exits with code 1 if the last full backup is over 26 hours old, the last log backup is over 2 hours old, or the recovery model is not FULL. Run it from the scheduler and alert on a non-zero exit.

## Testing a restore

A backup that has not been restored is not known to work. At least monthly, and before any migration you are nervous about:

```
sqlcmd -S server -E -b -i db\ops\restore_test.sql -v LIVE_DB=intellidoc COPY_DB=intellidoc_restoretest DATA_DIR=D:\SQLData BACKUP_FILE=D:\Backups\intellidoc_FULL_....bak
```

`DATA_DIR` is a folder SQL Server may write to. It restores into the copy database (never over the live one), runs `DBCC CHECKDB` and lists row counts. Check the counts against the live database, then drop the copy.

## Restoring for real

1. Stop both services.
2. Restore the last full backup `WITH NORECOVERY`, then each log backup in order `WITH NORECOVERY`, the last one `WITH RECOVERY` (add `STOPAT` to stop before a mistake).
3. Check `npm run db:migrate -- --status` shows nothing unexpected, and that the database is still marked live (`npm run db:mark-live -- --status`; the mark is restored with the database).
4. Start the services.
