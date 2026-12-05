import sql from 'mssql';
import { longTimeout } from './mssql/devDb.js';
import { purgeOldHistory } from './mssql/historyPurge.js';

/**
 * Removes history older than the retention period (plan 2.3) on SQL Server 2016. The watcher does this once a day; this is for running it by hand.
 *   npm run db:purge-history -- --preview    say how many old versions would go, and change nothing
 *   npm run db:purge-history                 do it
 * Reads INTELLIDOC_DB (db:purge-history:env reads it from .env).
 */
const cs = process.env['INTELLIDOC_DB'];
if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
const preview = process.argv.slice(2).includes('--preview');
const pool = new sql.ConnectionPool(longTimeout(cs));
await pool.connect();
try {
  const r = await purgeOldHistory(pool, { preview });
  if (r.tables.length === 0) console.log('Nothing is older than the retention period (or this server removes old history itself).');
  else {
    for (const t of r.tables) console.log(`${t.table}: ${t.rows}`);
    console.log(preview ? `${r.total} old version(s) would be removed. Nothing was changed.` : `Removed ${r.total} old version(s).`);
  }
} finally { await pool.close(); }
