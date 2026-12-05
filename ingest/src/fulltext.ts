import sql from 'mssql';
import { longTimeout } from './mssql/devDb.js';
import { applyFullText, fullTextInstalled, fullTextReady } from './mssql/fulltext.js';

/**
 * Creates the full-text catalog and indexes the Mailpieces search uses for "contains" (db/optional/fulltext_search.sql). It can be run again safely. Run migration 0026 first.
 *   npm run db:fulltext        (db:fulltext:env reads INTELLIDOC_DB from .env)
 * A large database takes a while to fill the index the first time (the search keeps working, with LIKE, until it is ready).
 */
const cs = process.env['INTELLIDOC_DB'];
if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
const pool = new sql.ConnectionPool(longTimeout(cs));
await pool.connect();
try {
  if (!(await fullTextInstalled(pool))) { console.error('Full-text search is not installed on this SQL Server (add the "Full-Text and Semantic Extractions for Search" feature). The Mailpieces search keeps using LIKE.'); process.exitCode = 1; }
  else {
    await applyFullText(pool);
    console.log((await fullTextReady(pool)) ? 'Full-text search is in place. The indexes fill in the background; the search uses them from the next search after the API restarts.' : 'The indexes could not be confirmed.');
  }
} finally { await pool.close(); }
