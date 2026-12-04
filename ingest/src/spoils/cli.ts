import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sql from 'mssql';
import { GhostscriptGrey } from '../compose/grey.js';
import { makeSpoilsRun } from './run.js';

/** Usage: tsx src/spoils/cli.ts <batchCode> <outDir> [pdfDir (default: $WATCH_DIR/processed)] [--sequences 255,304] [--logo logo.png]. Reprints the batch's spoilt mailpieces from the Select file, or the sequences named. */
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const sequencesArg = flag('--sequences'), logoArg = flag('--logo');
const [codeArg, outDir, pdfArg] = args;
const cs = process.env['INTELLIDOC_DB'];
const pdfDir = pdfArg ?? (process.env['WATCH_DIR'] ? join(process.env['WATCH_DIR'], 'processed') : undefined);
if (!codeArg || !outDir || !pdfDir) { console.error('Usage: tsx src/spoils/cli.ts <batchCode> <outDir> [pdfDir] [--sequences 255,304] [--logo logo.png]'); process.exit(2); }
if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
const pool = await new sql.ConnectionPool(cs).connect();
try {
  const sequences = sequencesArg ? sequencesArg.split(',').map((s) => Number(s.trim())) : undefined;
  if (sequences?.some((s) => !Number.isInteger(s) || s < 1)) { console.error('--sequences takes whole numbers separated by commas'); process.exit(2); }
  const r = await makeSpoilsRun({ pool, batchCode: Number(codeArg), pdfDir, outDir, grey: new GhostscriptGrey(), logo: logoArg ? new Uint8Array(await readFile(logoArg)) : undefined, sequences, by: null });
  console.log(r.problem ?? `Batch ${codeArg}, spoils run ${r.runNumber}: mailpieces ${r.sequences!.join(', ')} -> ${r.files!.join(', ')}`);
  if (r.problem) process.exitCode = 1;
} finally { await pool.close(); }
