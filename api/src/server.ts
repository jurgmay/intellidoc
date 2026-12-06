import { legacySmtpEnvWarning } from '../../ingest/src/mail.js';
import { authFromEnv } from './auth/config.js';
import { MssqlUserDirectory } from './auth/userStore.js';
import { fileURLToPath } from 'node:url';
import sql from 'mssql';
import { buildApp } from './app.js';
import { MssqlCostingStore } from './costing/mssqlStore.js';
import { Repricer } from '../../ingest/src/mssql/reprice.js';
import { MssqlRepriceStore } from './reprice/mssqlStore.js';
import { MssqlPostalStore } from './postal/mssqlStore.js';
import { MssqlReferenceStore } from './reference/mssqlStore.js';
import { MssqlCustomerStore } from './customers/mssqlStore.js';
import { MssqlRecipientStore } from './recipients/mssqlStore.js';
import { MssqlBatchStore } from './batches/mssqlStore.js';
import { MssqlDocketStore } from './dockets/mssqlStore.js';
import { IngestDocketMaker } from './dockets/ingestMaker.js';
import { MssqlAuditStore } from './audit/mssqlStore.js';
import { FolderDocketFiles } from './audit/docketFiles.js';
import { SettingsPageRenderer } from './audit/pageRenderer.js';
import { runtimeProvider } from './settings/runtime.js';
import { IngestJobComposer } from './jobs/ingestComposer.js';
import { MssqlActivityStore } from './activity/mssqlStore.js';
import { FsInboxReader } from './activity/inbox.js';
import { MssqlJobStore } from './jobs/mssqlStore.js';
import { MssqlReportStore } from './reports/mssqlStore.js';
import { MssqlSettingsStore } from './settings/store.js';
import { secretBoxFromEnv } from './settings/secret.js';
import { HpodSessions } from './hpod/service.js';

const cs = process.env['INTELLIDOC_DB'];
if (!cs) { console.error('Set INTELLIDOC_DB (see api/.env.example)'); process.exit(2); }
const pool = await new sql.ConnectionPool(cs).connect();
const customers = new MssqlCustomerStore(pool);
const rollJobNumbers = (): void => { customers.applyDuePending().then((n) => { if (n > 0) console.log(`${n} pending job number(s) took effect`); }).catch((e: Error) => console.error('Pending job numbers:', e.message)); };
rollJobNumbers();
setInterval(rollJobNumbers, 10 * 60_000).unref();
const settings = new MssqlSettingsStore(pool, secretBoxFromEnv());
const runtime = runtimeProvider(cs);   // folders and Ghostscript from the Settings screen
const auth = (() => { try { return { ...authFromEnv(process.env), users: new MssqlUserDirectory(pool) }; } catch (e) { console.error((e as Error).message); process.exit(2); } })();
const app = await buildApp({ auth, settings, hpod: new HpodSessions(settings), customers, costing: new MssqlCostingStore(pool), postal: new MssqlPostalStore(pool), reference: new MssqlReferenceStore(pool), reprice: new MssqlRepriceStore(pool, new Repricer(cs)), recipients: new MssqlRecipientStore(pool), batches: new MssqlBatchStore(pool), dockets: new MssqlDocketStore(pool), docketMaker: new IngestDocketMaker(cs), audit: new MssqlAuditStore(pool), docketFileReader: new FolderDocketFiles(settings),
    // the customer's PDFs the watcher has processed (kept for a limited time): the Processed folder in Settings
    pageRenderer: new SettingsPageRenderer(runtime), reports: new MssqlReportStore(pool), jobs: { store: new MssqlJobStore(pool), composer: new IngestJobComposer(cs, process.env, undefined, runtime) }, activity: { store: new MssqlActivityStore(pool), inbox: new FsInboxReader(process.env, runtime) }, webDir: fileURLToPath(new URL('../../web/dist', import.meta.url)) });
const port = Number(process.env['API_PORT'] ?? 3001);
const host = process.env['API_HOST'] ?? '127.0.0.1';
await app.listen({ port, host });
console.log(`IntelliDoc API on http://${host}:${port}  (database: ${(await pool.request().query('SELECT DB_NAME() AS n')).recordset[0].n})`);
const legacyMail = legacySmtpEnvWarning(process.env);
if (legacyMail) console.warn(legacyMail);
