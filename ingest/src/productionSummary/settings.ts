import sql from 'mssql';
import { splitAddresses } from '../dockets/settings.js';
import { parseTime } from './days.js';

export interface SummarySettings {
  /** The watcher makes the report by itself. */
  automatic: boolean;
  /** The UK clock time from which it does, in minutes since midnight. */
  minutes: number;
  /** Where the PDF is saved; empty when it has not been set. */
  folder: string;
  /** Who it is e-mailed to: the first is the To, the rest are Cc. */
  recipients: string[];
}

export async function loadSummarySettings(pool: sql.ConnectionPool): Promise<SummarySettings> {
  const r = (await pool.request().query<{ auto: boolean; time: string; folder: string; rec: string }>(`
    SELECT production_summary_automatic AS auto, production_summary_time AS [time],
           production_summary_folder AS folder, production_summary_recipients AS rec
    FROM intellidoc.settings WHERE settings_id = 1`)).recordset[0];
  if (!r) throw new Error('intellidoc.settings has no row');
  const minutes = parseTime(r.time);
  if (minutes === null) throw new Error(`The production summary time (${r.time}) is not a time of day (HH:MM).`);
  return { automatic: Boolean(r.auto), minutes, folder: r.folder.trim(), recipients: splitAddresses(r.rec) };
}
