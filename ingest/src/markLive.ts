import sql from 'mssql';
import { isLive, longTimeout, setLive } from './mssql/devDb.js';

/**
 * Marks the database in INTELLIDOC_DB as live, by giving it the database property intellidoc_live. From then on db:init, db:reset, db:rebuild,
 * settings:apply, settings:export, the test seed and the database tests all refuse to touch it, whatever it is called.
 *   npm run db:mark-live              mark it
 *   npm run db:mark-live -- --status  say whether it is marked
 * There is no command to remove the mark. A DBA who really needs to can run, in that database:
 *   EXEC sp_dropextendedproperty @name = N'intellidoc_live';
 */
const cs = process.env['INTELLIDOC_DB'];
if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
const pool = new sql.ConnectionPool(longTimeout(cs));
await pool.connect();
try {
  const name = (await pool.request().query('SELECT DB_NAME() AS n')).recordset[0].n as string;
  if (process.argv.includes('--status')) console.log(`"${name}" is ${(await isLive(pool)) ? '' : 'NOT '}marked live.`);
  else { await setLive(pool, true); console.log(`"${name}" is now marked live. The tools that destroy data will refuse it.`); }
} catch (e) { console.error((e as Error).message); process.exitCode = 1; }
finally { await pool.close(); }
