import { connectPool } from '../mssql/connect.js';
import { buildIndexValues, docuwareClientFor, DocuwareError, loadDocuwareSettings, MAPPED_KEYS } from './docuware.js';
import { archiveFileName, loadArchiveItems, PrintFileCutter } from './items.js';

/**
 * npm run archive:docuware-test                                   signs in, shows the cabinet's index fields and checks each field name set in Settings against them.
 * npm run archive:docuware-test -- <batch> <printDir> [--limit n]  as above, then shows what would be sent for the first n mailpieces of the batch (default 3). Sends nothing.
 * ... --upload                                                    and really stores those mailpieces in the cabinet. Test documents cannot be taken back by this program: delete them in DocuWare.
 * Settings come from the database (INTELLIDOC_DB); the sign-in from DOCUWARE_USERNAME and DOCUWARE_PASSWORD.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const upload = args.includes('--upload');
  const li = args.indexOf('--limit');
  const limit = li >= 0 ? Number(args[li + 1]) : 3;
  const rest = args.filter((a, i) => a !== '--upload' && a !== '--limit' && !(li >= 0 && i === li + 1));
  if (!Number.isInteger(limit) || limit < 1 || rest.length === 1 || rest.length > 2 || (rest.length === 2 && !/^\d+$/.test(rest[0]!)) || (upload && rest.length === 0)) {
    console.error('Usage: npm run archive:docuware-test [-- <batchCode> <printDir> [--limit n] [--upload]]'); process.exit(2);
  }
  const cs = process.env['INTELLIDOC_DB'];
  if (!cs) { console.error('Set INTELLIDOC_DB to the database connection string (npm run archive:docuware-test:env reads .env).'); process.exit(2); }
  const pool = await connectPool(cs);
  try {
    const settings = await loadDocuwareSettings(pool);
    const client = docuwareClientFor(settings);
    await client.token();
    console.log(`Signed in to ${settings.url}.`);
    const cabinet = await client.cabinet();
    console.log(`File cabinet "${cabinet.name}" has ${cabinet.fields.length} index fields:`);
    for (const f of cabinet.fields) console.log(`  ${f.name}  (${f.type}${f.length ? `, length ${f.length}` : ''})`);
    const names = new Set(cabinet.fields.map((f) => f.name.toUpperCase()));
    let bad = 0;
    console.log('Field names set in Settings:');
    for (const k of MAPPED_KEYS) {
      const n = settings.mapping[k];
      if (!n) { console.log(`  ${k}: not set, not sent`); continue; }
      const ok = names.has(n.toUpperCase());
      if (!ok) bad++;
      console.log(`  ${k} -> ${n}${ok ? '' : '   <-- NOT IN THE CABINET'}`);
    }
    if (!settings.enabled) console.log('Note: "Archive in DocuWare" is off in Settings, so the watcher is not archiving yet.');
    if (rest.length === 0) { process.exitCode = bad ? 1 : 0; return; }

    const [code, printDir] = rest as [string, string];
    const r = await loadArchiveItems(pool, Number(code));
    if (r.skipped) { console.log(r.skipped); return; }
    const cutter = new PrintFileCutter(printDir);
    let n = 0;
    for (const item of r.items.slice(0, limit)) {
      const { values, problems } = buildIndexValues(item.fields, settings.mapping, cabinet.fields, settings.fixed);
      const name = archiveFileName(item.fields);
      console.log(`\n${name}  (pages ${item.firstPage}-${item.lastPage} of ${item.fileName})`);
      for (const v of values) console.log(`  ${v.FieldName} = ${JSON.stringify(v.Item)}  [${v.ItemElementName}]`);
      for (const p of problems) console.log(`  ! ${p}`);
      if (upload) {
        const out = await client.upload({ name, bytes: await cutter.cut(item) }, values);
        console.log(`  stored as DocuWare document ${out.documentId}`);
      }
      n++;
    }
    console.log(`\n${upload ? 'Stored' : 'Checked (nothing sent)'} ${n} of ${r.items.length} mailpieces of batch ${code}.`);
    if (bad) process.exitCode = 1;
  } finally { await pool.close(); }
}
main().catch((e: Error) => { console.error(e instanceof DocuwareError ? `${e.message}` : e.message); process.exit(1); });
