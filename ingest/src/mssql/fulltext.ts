import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type sql from 'mssql';
import { batches } from './migrate.js';

const script = fileURLToPath(new URL('../../../db/optional/fulltext_search.sql', import.meta.url));

/** Is full-text search installed on this SQL Server? */
export async function fullTextInstalled(pool: sql.ConnectionPool): Promise<boolean> {
  return Number((await pool.request().query(`SELECT CAST(FULLTEXTSERVICEPROPERTY('IsFullTextInstalled') AS INT) AS n`)).recordset[0].n) === 1;
}

/** Are the indexes the Mailpieces search uses in place? */
export async function fullTextReady(pool: sql.ConnectionPool): Promise<boolean> {
  return Number((await pool.request().query(`SELECT COUNT(*) AS n FROM sys.fulltext_indexes WHERE object_id IN (OBJECT_ID(N'intellidoc.address_line'), OBJECT_ID(N'intellidoc.address'))`)).recordset[0].n) === 2;
}

/** Creates the catalog and indexes (db/optional/fulltext_search.sql) where they are missing. Not in a transaction: SQL Server does not allow these statements in one. */
export async function applyFullText(pool: sql.ConnectionPool): Promise<void> {
  for (const b of batches(readFileSync(script, 'utf8'))) await pool.request().batch(b);
}

/** Waits (up to `ms`) until the indexes have finished their first population, so that a search sees every row. */
export async function waitForFullTextPopulation(pool: sql.ConnectionPool, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = await pool.request().query(`SELECT COUNT(*) AS n FROM sys.fulltext_indexes WHERE object_id IN (OBJECT_ID(N'intellidoc.address_line'), OBJECT_ID(N'intellidoc.address')) AND has_crawl_completed = 1`);
    if (Number(r.recordset[0].n) === 2) {
      const q = await pool.request().query(`SELECT FULLTEXTCATALOGPROPERTY(N'intellidoc_ft', 'PopulateStatus') AS s`);
      if (Number(q.recordset[0].s) === 0) return;
    }
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error('The full-text indexes did not finish populating in time.');
}
