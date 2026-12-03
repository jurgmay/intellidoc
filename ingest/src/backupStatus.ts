import sql from 'mssql';
import { isLive, longTimeout } from './mssql/devDb.js';

export interface BackupInfo {
  database: string; live: boolean; recovery: string;
  /** Minutes since the last backup of each kind finished (by the server's own clock), or null when there has never been one. */
  fullAgeMin: number | null; logAgeMin: number | null;
}
export interface Thresholds { fullMaxHours: number; logMaxMinutes: number }
export const DEFAULTS: Thresholds = { fullMaxHours: 26, logMaxMinutes: 120 };

const ago = (min: number): string => (min < 120 ? `${min} minutes` : min < 60 * 48 ? `${Math.round(min / 60)} hours` : `${Math.round(min / 1440)} days`);

/** What is wrong with a database's backups, in plain words. Empty means nothing is. A scratch database is only told about, never failed, for missing backups. */
export function assess(i: BackupInfo, t: Thresholds = DEFAULTS): { problems: string[]; notes: string[] } {
  const problems: string[] = [], notes: string[] = [];
  const bad = (s: string) => (i.live ? problems : notes).push(s);
  if (i.fullAgeMin === null) bad('There has never been a full backup.');
  else if (i.fullAgeMin > t.fullMaxHours * 60) bad(`The last full backup finished ${ago(i.fullAgeMin)} ago (it should be at most ${t.fullMaxHours} hours).`);
  if (i.recovery !== 'FULL') bad(`The recovery model is ${i.recovery}. Log backups are not possible, so a restore can only go back to the last full backup. Use: ALTER DATABASE [${i.database}] SET RECOVERY FULL`);
  else if (i.logAgeMin === null) bad('The recovery model is FULL but there has never been a log backup, so the log will grow without limit.');
  else if (i.logAgeMin > t.logMaxMinutes) bad(`The last log backup finished ${ago(i.logAgeMin)} ago (it should be at most ${t.logMaxMinutes} minutes).`);
  if (!i.live) notes.push('This database is not marked live (npm run db:mark-live), so missing backups are only reported, not treated as a failure.');
  return { problems, notes };
}

const QUERY = `
SELECT d.name AS name, d.recovery_model_desc AS recovery,
  DATEDIFF(MINUTE, (SELECT MAX(b.backup_finish_date) FROM msdb.dbo.backupset b WHERE b.database_name = d.name AND b.type = 'D'), GETDATE()) AS full_age,
  DATEDIFF(MINUTE, (SELECT MAX(b.backup_finish_date) FROM msdb.dbo.backupset b WHERE b.database_name = d.name AND b.type = 'L'), GETDATE()) AS log_age
FROM sys.databases d WHERE d.name = DB_NAME()`;

export async function readBackupInfo(pool: sql.ConnectionPool): Promise<BackupInfo> {
  const r = (await pool.request().query(QUERY)).recordset[0];
  const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  return { database: String(r['name']), live: await isLive(pool), recovery: String(r['recovery']), fullAgeMin: n(r['full_age']), logAgeMin: n(r['log_age']) };
}

/**
 * Reports on the database's backups from SQL Server's own backup history (msdb), for a monitoring task or a quick look. Exits 1 when a live database has a problem.
 *   npm run db:backup-status [-- --full-hours 26 --log-minutes 120]
 * The account needs to read msdb.dbo.backupset (db_owner of the database is not enough on its own; ask the DBA for SELECT on it).
 */
if (process.argv[1] && /backupStatus\.[tj]s$/.test(process.argv[1])) {
  const cs = process.env['INTELLIDOC_DB'];
  if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
  const arg = (name: string, dflt: number): number => { const i = process.argv.indexOf(name); return i >= 0 ? Number(process.argv[i + 1]) : dflt; };
  const pool = new sql.ConnectionPool(longTimeout(cs));
  await pool.connect();
  try {
    const info = await readBackupInfo(pool);
    const { problems, notes } = assess(info, { fullMaxHours: arg('--full-hours', DEFAULTS.fullMaxHours), logMaxMinutes: arg('--log-minutes', DEFAULTS.logMaxMinutes) });
    console.log(`${info.database}: recovery ${info.recovery}; last full ${info.fullAgeMin === null ? 'never' : ago(info.fullAgeMin) + ' ago'}; last log ${info.logAgeMin === null ? 'never' : ago(info.logAgeMin) + ' ago'}.`);
    for (const p of problems) console.log(`PROBLEM: ${p}`);
    for (const n of notes) console.log(`Note: ${n}`);
    if (!problems.length && !notes.length) console.log('Backups look current.');
    if (problems.length) process.exitCode = 1;
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
  finally { await pool.close(); }
}
