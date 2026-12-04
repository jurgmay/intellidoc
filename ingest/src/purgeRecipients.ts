import sql from 'mssql';
import { longTimeout } from './mssql/devDb.js';
import { purgeRecipientData } from './mssql/recipientPurge.js';

/**
 * Removes the address lines after the name from addresses past their retention period (plan 2.3). The watcher does this once a day; this is for running it by hand.
 *   npm run db:purge-recipients -- --preview    say how many addresses and lines would go, and change nothing
 *   npm run db:purge-recipients                 do it
 * Reads INTELLIDOC_DB (db:purge-recipients:env reads it from .env).
 */
const cs = process.env['INTELLIDOC_DB'];
if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
const preview = process.argv.slice(2).includes('--preview');
const pool = new sql.ConnectionPool(longTimeout(cs));
await pool.connect();
try {
  const r = await purgeRecipientData(pool, { preview });
  console.log(preview
    ? `${r.addresses} address(es) are past their retention period; ${r.lines} line(s) would be removed. Nothing was changed.`
    : `Removed ${r.lines} line(s) from ${r.addresses} address(es) in ${r.passes} pass(es).`);
} finally { await pool.close(); }
