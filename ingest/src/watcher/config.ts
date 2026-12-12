export interface Config {
  connectionString: string;
  pollMs: number;
  stableMs: number;
  retryMs: number;
  pdfEngine: 'auto' | 'qpdf' | 'pdflib';
  dryRun: boolean;
  once: boolean;
  logFile?: string;
  /** Import an XML on its own when its PDF has not arrived (default). XML_FIRST=0 restores waiting for the pair. */
  xmlFirst: boolean;
  pdfWaitMinutes: number;
  pdfReminderMinutes: number;
  /** A customer's job is complete when no further chunk has arrived for this many minutes (default 5); each chunk that arrives starts the wait again. */
  chunkWindowMinutes: number;
}

export class ConfigError extends Error {}

/** Environment (the folders, mail, DocuWare login, Ghostscript and postcode check are in Settings): INTELLIDOC_DB, INTELLIDOC_SECRET_KEY, POLL_SECONDS(5), STABLE_SECONDS(10), RETRY_SECONDS(60), PDF_ENGINE(auto|qpdf|pdflib), LOG_FILE; XML_FIRST(1), PDF_WAIT_MINUTES(30), PDF_REMINDER_MINUTES(=wait) only until Settings is read; CHUNK_WINDOW_MINUTES(5) how long a customer's job waits for another chunk. Flags: --dry-run, --once. */
export function loadConfig(env: NodeJS.ProcessEnv, argv: string[]): Config {
  const need = (k: string): string => { const v = env[k]; if (!v) throw new ConfigError(`Missing setting ${k}`); return v; };
  const num = (k: string, def: number): number => {
    const v = env[k]; if (v === undefined || v === '') return def;
    const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new ConfigError(`${k} must be a non-negative number`); return n;
  };
  const engine = (env['PDF_ENGINE'] ?? 'auto').toLowerCase();
  if (!['auto', 'qpdf', 'pdflib'].includes(engine)) throw new ConfigError('PDF_ENGINE must be auto, qpdf or pdflib');
  const dryRun = argv.includes('--dry-run');
  return {
    connectionString: need('INTELLIDOC_DB'),
    pollMs: num('POLL_SECONDS', 5) * 1000, stableMs: num('STABLE_SECONDS', 10) * 1000, retryMs: num('RETRY_SECONDS', 60) * 1000,
    pdfEngine: engine as Config['pdfEngine'], dryRun, once: argv.includes('--once'),
    logFile: env['LOG_FILE'] || undefined,
    xmlFirst: env['XML_FIRST'] !== '0',
    pdfWaitMinutes: num('PDF_WAIT_MINUTES', 30),
    pdfReminderMinutes: num('PDF_REMINDER_MINUTES', num('PDF_WAIT_MINUTES', 30)),
    chunkWindowMinutes: num('CHUNK_WINDOW_MINUTES', 5),
  };
}
