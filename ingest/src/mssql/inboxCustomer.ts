import sql from 'mssql';

/**
 * The customer name for each submitting account code: the name of the account that holds the settings (the account itself, or the nearest ancestor above it that does not inherit),
 * the same account a job belongs to. Cheap (one small query), so the watcher reads it afresh each time it names a file.
 */
export async function loadCustomerNames(pool: sql.ConnectionPool): Promise<Map<string, string>> {
  const tree = (await pool.request().query('SELECT account_id, account_code, name, parent_account_id, inherits_settings FROM intellidoc.account')).recordset as
    { account_id: number; account_code: string; name: string; parent_account_id: number | null; inherits_settings: boolean }[];
  const byId = new Map(tree.map((a) => [a.account_id, a]));
  const holder = (id: number) => {
    let cur = byId.get(id)!;
    for (let i = 0; i < 100 && cur.inherits_settings && cur.parent_account_id !== null && byId.has(cur.parent_account_id); i++) cur = byId.get(cur.parent_account_id)!;
    return cur;
  };
  return new Map(tree.map((a) => [a.account_code, holder(a.account_id).name]));
}

/** Records the customer of a file in the inbox (replacing an earlier name for the same file name). */
export async function saveInboxCustomer(pool: sql.ConnectionPool, fileName: string, customerName: string): Promise<void> {
  await pool.request().input('f', sql.NVarChar(260), fileName.toLowerCase()).input('c', sql.NVarChar(200), customerName.slice(0, 200)).query(`
    MERGE intellidoc.inbox_customer AS t USING (SELECT @f AS file_name) AS s ON t.file_name = s.file_name
    WHEN MATCHED THEN UPDATE SET customer_name = @c, named_at = SYSUTCDATETIME()
    WHEN NOT MATCHED THEN INSERT (file_name, customer_name) VALUES (@f, @c);`);
}

/** Clears names older than `keepDays` (the job carries the customer once the file is imported). */
export async function tidyInboxCustomers(pool: sql.ConnectionPool, keepDays: number): Promise<void> {
  await pool.request().input('d', sql.Int, keepDays).query('DELETE FROM intellidoc.inbox_customer WHERE named_at < DATEADD(DAY, -@d, SYSUTCDATETIME())');
}
