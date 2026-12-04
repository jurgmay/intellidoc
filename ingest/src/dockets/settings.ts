import sql from 'mssql';

export interface DocketSettings {
  /** Where the dockets are saved (Settings, Postal docketing); empty when it has not been set. */
  folder: string;
  /** Production admin: the first is the To, the rest are Cc. */
  recipients: string[];
  /** The watcher makes the dockets by itself on working days. */
  automatic: boolean;
  /** The UK clock hour from which it does. */
  sendHour: number;
}

export const splitAddresses = (s: string): string[] => s.split(/[;,]/).map((x) => x.trim()).filter(Boolean);

export async function loadDocketSettings(pool: sql.ConnectionPool): Promise<DocketSettings> {
  const r = (await pool.request().query<{ folder: string; rec: string; auto: boolean; hour: number }>(
    'SELECT dockets_folder AS folder, dockets_recipients AS rec, dockets_automatic AS auto, dockets_send_hour AS hour FROM intellidoc.settings WHERE settings_id = 1')).recordset[0];
  if (!r) throw new Error('intellidoc.settings has no row');
  return { folder: r.folder.trim(), recipients: splitAddresses(r.rec), automatic: Boolean(r.auto), sendHour: Number(r.hour) };
}
