import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connectPool } from '../mssql/connect.js';
import { archiveFileName, loadArchiveItems, PrintFileCutter } from './items.js';

/** npm run archive:cut -- <batchCode> <printDir> <outDir>: cuts each mailpiece of a batch out of its print files into outDir, with an index.json of the fields DocuWare will be given. For checking by eye. */
async function main(): Promise<void> {
  const [code, printDir, outDir] = process.argv.slice(2);
  if (!code || !printDir || !outDir || !/^\d+$/.test(code)) { console.error('Usage: npm run archive:cut -- <batchCode> <printDir> <outDir>'); process.exit(2); }
  const cs = process.env['INTELLIDOC_DB'];
  if (!cs) { console.error('Set INTELLIDOC_DB to the database connection string (npm run archive:cut:env reads .env).'); process.exit(2); }
  const pool = await connectPool(cs);
  try {
    const r = await loadArchiveItems(pool, Number(code));
    if (r.skipped) { console.log(r.skipped); return; }
    await mkdir(outDir, { recursive: true });
    const cutter = new PrintFileCutter(printDir);
    const index = [];
    for (const item of r.items) {
      const name = archiveFileName(item.fields);
      await writeFile(join(outDir, name), await cutter.cut(item));
      index.push({ file: name, ...item.fields });
    }
    await writeFile(join(outDir, 'index.json'), JSON.stringify(index, null, 2));
    console.log(`Cut ${r.items.length} mailpieces of batch ${code} into ${outDir}.`);
  } finally { await pool.close(); }
}
main().catch((e: Error) => { console.error(e.message); process.exit(1); });
