import sql from 'mssql';
import type { MrdfOutputRecord, MrdfSelectRecord } from './readback.js';

export type MrdfFileKind = 'Lock' | 'Output' | 'Select';

export interface SavedMrdfFile { batchId: number; kind: MrdfFileKind; fileName: string; records: number; unmatched: number }

/** The batch with this batch code, or null. */
export async function findBatchByCode(pool: sql.ConnectionPool | sql.Transaction, code: number): Promise<number | null> {
  const r = await new sql.Request(pool as sql.ConnectionPool).input('c', sql.BigInt, code).query<{ id: number }>(`SELECT batch_id AS id FROM intellidoc.batch WHERE batch_code = @c`);
  return r.recordset[0] ? Number(r.recordset[0].id) : null;
}

/**
 * Notes that a file of this kind exists for the batch (Lock) or stores its records (Output, Select), replacing what an earlier reading of the batch's file of that kind stored.
 * Records of another batch code than `batchCode` are left out and counted in `unmatched`, as are records whose sequence number is not a mailpiece of the batch (they are still stored,
 * without a mailpiece). One transaction: the file is replaced whole or not at all.
 */
export async function saveMrdfFile(pool: sql.ConnectionPool, batchId: number, batchCode: number, kind: MrdfFileKind, fileName: string, modified: Date | null,
  records: (MrdfOutputRecord | MrdfSelectRecord)[] = []): Promise<SavedMrdfFile> {
  const mine = records.filter((r) => r.batchCode === batchCode);
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const f = await new sql.Request(tx).input('b', sql.BigInt, batchId).input('k', sql.NVarChar(10), kind).input('n', sql.NVarChar(260), fileName).input('m', sql.DateTime2(0), modified)
      .input('c', sql.Int, mine.length).query<{ id: number }>(`
      DELETE FROM intellidoc.mrdf_file WHERE batch_id = @b AND kind = @k;
      INSERT INTO intellidoc.mrdf_file (batch_id, kind, file_name, file_modified, record_count) OUTPUT inserted.mrdf_file_id AS id VALUES (@b, @k, @n, @m, @c);`);
    const fileId = Number(f.recordset[0]!.id);
    let unmatched = 0;
    for (const r of mine) {
      const req = new sql.Request(tx).input('f', sql.BigInt, fileId).input('b', sql.BigInt, batchId).input('s', sql.Int, r.sequenceNumber).input('a', sql.NVarChar(20), r.accountIdentifier)
        .input('ms', sql.NVarChar(10), r.mailpieceStatus).input('d', sql.NVarChar(1), r.disposition).input('dt', sql.NVarChar(25), r.dispositionText)
        .input('cb', sql.NVarChar(4), r.causeBin).input('cbt', sql.NVarChar(20), r.causeBinText);
      const mp = `(SELECT mailpiece_id FROM intellidoc.mailpiece WHERE batch_id = @b AND sequence_number = @s)`;
      if (kind === 'Output') {
        const o = r as MrdfOutputRecord;
        await req.input('mi', sql.NVarChar(10), o.machineId).input('oi', sql.NVarChar(10), o.operatorId).input('ss', sql.NVarChar(25), o.statusSource).input('el', sql.NVarChar(25), o.exitLocation)
          .input('t', sql.NVarChar(19), o.insertedAt).input('mo', sql.NVarChar(20), o.mode).query(`
          INSERT INTO intellidoc.mrdf_output_record (mrdf_file_id, batch_id, mailpiece_id, sequence_number, account_identifier, machine_id, operator_id, mailpiece_status, disposition, disposition_text,
            cause_bin, cause_bin_text, status_source, exit_location, inserted_at, mode)
          VALUES (@f, @b, ${mp}, @s, @a, @mi, @oi, @ms, @d, @dt, @cb, @cbt, @ss, @el, TRY_CONVERT(DATETIME2(0), @t, 126), @mo)`);
      } else {
        const s = r as MrdfSelectRecord;
        await req.input('ri', sql.NVarChar(20), s.reprintIndex).input('mn', sql.NVarChar(15), s.mrdfName).query(`
          INSERT INTO intellidoc.mrdf_select_record (mrdf_file_id, batch_id, mailpiece_id, sequence_number, account_identifier, mailpiece_status, disposition, disposition_text, cause_bin, cause_bin_text,
            reprint_index, mrdf_name)
          VALUES (@f, @b, ${mp}, @s, @a, @ms, @d, @dt, @cb, @cbt, @ri, @mn)`);
      }
    }
    unmatched = Number((await new sql.Request(tx).input('f', sql.BigInt, fileId).query<{ n: number }>(
      `SELECT (SELECT COUNT(*) FROM intellidoc.mrdf_output_record WHERE mrdf_file_id = @f AND mailpiece_id IS NULL) + (SELECT COUNT(*) FROM intellidoc.mrdf_select_record WHERE mrdf_file_id = @f AND mailpiece_id IS NULL) AS n`)).recordset[0]!.n);
    await tx.commit();
    return { batchId, kind, fileName, records: mine.length, unmatched };
  } catch (e) { await tx.rollback().catch(() => undefined); throw e; }
}
