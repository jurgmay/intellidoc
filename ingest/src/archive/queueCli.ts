import { connectPool } from '../mssql/connect.js';
import { ArchiveQueue, sqlQueueDeps } from './queue.js';

/**
 * npm run archive:run -- <printDir>   runs the archive queue once, as the watcher does every minute, and says what it did.
 * It stores real documents in DocuWare for every docketed batch that is waiting, so use it only when "Archive in DocuWare" is on in Settings.
 */
async function main(): Promise<void> {
  const printDir = process.argv[2];
  if (!printDir) { console.error('Usage: npm run archive:run -- <printDir>'); process.exit(2); }
  const cs = process.env['INTELLIDOC_DB'];
  if (!cs) { console.error('Set INTELLIDOC_DB to the database connection string (npm run archive:run:env reads .env).'); process.exit(2); }
  const pool = await connectPool(cs);
  try {
    const q = new ArchiveQueue(sqlQueueDeps(pool, printDir, (level, msg) => console.log(`${level.toUpperCase()}: ${msg}`)));
    const r = await q.run();
    console.log(r === null ? 'Nothing to do: "Archive in DocuWare" is off, or no docketed batch is waiting (or its retry wait has not passed).' : `Archived ${r.archived}, failed ${r.failed}${r.stopped ? `; stopped: ${r.stopped}` : ''}.`);
    if (r && (r.failed > 0 || r.stopped)) process.exitCode = 1;
  } finally { await pool.close(); }
}
main().catch((e: Error) => { console.error(e.message); process.exit(1); });
