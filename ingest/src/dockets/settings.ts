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
  /** Where the data files of signed for, tracked and recorded batches are saved; empty when not set. */
  signedForFolder: string;
  trackedFolder: string;
  recordedFolder: string;
}

export const splitAddresses = (s: string): string[] => s.split(/[;,]/).map((x) => x.trim()).filter(Boolean);

export async function loadDocketSettings(pool: sql.ConnectionPool): Promise<DocketSettings> {
  const r = (await pool.request().query<{ folder: string; rec: string; auto: boolean; hour: number; signed: string; tracked: string; recorded: string }>(
    `SELECT dockets_folder AS folder, dockets_recipients AS rec, dockets_automatic AS auto, dockets_send_hour AS hour,
            dockets_signed_for_folder AS signed, dockets_tracked_folder AS tracked, dockets_recorded_folder AS recorded
     FROM intellidoc.settings WHERE settings_id = 1`)).recordset[0];
  if (!r) throw new Error('intellidoc.settings has no row');
  return { folder: r.folder.trim(), recipients: splitAddresses(r.rec), automatic: Boolean(r.auto), sendHour: Number(r.hour),
    signedForFolder: r.signed.trim(), trackedFolder: r.tracked.trim(), recordedFolder: r.recorded.trim() };
}
