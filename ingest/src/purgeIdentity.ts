import sql from 'mssql';
import { longTimeout } from './mssql/devDb.js';
import { purgeIdentityData } from './mssql/identityPurge.js';

/**
 * Removes the name and postcode of addresses past their identity retention period (plan 2.3). The watcher does this once a day; this is for running it by hand.
 *   npm run db:purge-identity -- --preview    say how many addresses would be cleared, and change nothing
 *   npm run db:purge-identity                 do it
 * Reads INTELLIDOC_DB (db:purge-identity:env reads it from .env).
 */
const cs = process.env['INTELLIDOC_DB'];
if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
const preview = process.argv.slice(2).includes('--preview');
const pool = new sql.ConnectionPool(longTimeout(cs));
await pool.connect();
try {
  const r = await purgeIdentityData(pool, { preview });
  console.log(preview
    ? `${r.addresses} address(es) are past their identity retention period; the name and postcode of each would be removed (${r.packs} letter name(s) cleared). Nothing was changed.`
    : `Removed the name and postcode of ${r.addresses} address(es) (${r.packs} letter name(s) cleared) in ${r.passes} pass(es).`);
} finally { await pool.close(); }
