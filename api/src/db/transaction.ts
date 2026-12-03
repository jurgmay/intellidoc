import sql from 'mssql';

const SET_ACTOR = `EXEC sys.sp_set_session_context @key = N'actor', @value = @a`;
const CLEAR_ACTOR = `EXEC sys.sp_set_session_context @key = N'actor', @value = NULL`;

/**
 * Runs `fn` in a transaction and tells the database who is making the change, so the created_by and updated_by columns (migration 0004) name the signed-in user
 * rather than the service's SQL login. The name is cleared again before the connection goes back to the pool.
 */
export async function transactionAs<T>(pool: sql.ConnectionPool, by: string, fn: (t: sql.Transaction) => Promise<T>): Promise<T> {
  const t = new sql.Transaction(pool);
  await t.begin();
  try {
    await new sql.Request(t).input('a', sql.NVarChar(200), by.slice(0, 200)).query(SET_ACTOR);
    const out = await fn(t);
    await new sql.Request(t).query(CLEAR_ACTOR);
    await t.commit();
    return out;
  } catch (e) {
    try { await new sql.Request(t).query(CLEAR_ACTOR); } catch { /* the transaction may already be unusable */ }
    try { await t.rollback(); } catch { /* already rolled back */ }
    throw e;
  }
}
