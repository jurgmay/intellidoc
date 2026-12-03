import sql from 'mssql';
import { adopt, appliedVersions, listMigrations, migrate } from './mssql/migrate.js';
import { longTimeout } from './mssql/devDb.js';

/**
 * Brings the database up to date with the scripts in db/migrations. Safe to run on a live database: it only applies scripts not yet recorded in
 * intellidoc.schema_version, each in its own transaction. Take a backup first. Reads INTELLIDOC_DB (db:migrate:env reads it from .env), so use an account
 * that may change the schema, not the day-to-day application login.
 *   npm run db:migrate                 apply what is pending
 *   npm run db:migrate -- --dry-run    list what would be applied
 *   npm run db:migrate -- --status     list what has been applied and what is pending
 *   npm run db:migrate -- --adopt 1    record migrations up to number 1 as applied without running them (a database built before migrations existed)
 */
const cs = process.env['INTELLIDOC_DB'];
if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
const args = process.argv.slice(2);
const pool = new sql.ConnectionPool(longTimeout(cs));
await pool.connect();
try {
  const adoptAt = args.indexOf('--adopt');
  if (adoptAt >= 0) {
    const n = Number(args[adoptAt + 1]);
    if (!Number.isInteger(n) || n < 1) { console.error('Usage: npm run db:migrate -- --adopt <migration number>'); process.exitCode = 2; }
    else { const added = await adopt(pool, n); console.log(added.length ? `Recorded migrations ${added.join(', ')} as applied.` : 'Nothing to record: they are already recorded.'); }
  } else if (args.includes('--status')) {
    const done = new Set((await appliedVersions(pool)).map((a) => a.version));
    for (const m of listMigrations()) console.log(`${done.has(m.version) ? 'applied ' : 'PENDING '} ${m.file}`);
  } else {
    await migrate(pool, { dryRun: args.includes('--dry-run'), log: (l) => console.log(l) });
  }
} catch (e) { console.error((e as Error).message); process.exitCode = 1; }
finally { await pool.close(); }
