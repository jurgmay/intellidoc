/*
  Run before the legacy_id columns are removed (docs/legacy-id-removal.md). Read-only.
  1. The mapping from FileMaker ids to the new rows, to save as a file with the cut-over records (Results to File / export as CSV).
  2. How many rows have no legacy id: rows added in IntelliDoc after the import, which is expected.
*/
SELECT N'account' AS entity, account_id AS id, account_code AS code, legacy_id FROM intellidoc.account WHERE legacy_id IS NOT NULL
UNION ALL SELECT N'brand', brand_id, name, legacy_id FROM intellidoc.brand WHERE legacy_id IS NOT NULL
UNION ALL SELECT N'stock_item', stock_item_id, stock_code, legacy_id FROM intellidoc.stock_item WHERE legacy_id IS NOT NULL
UNION ALL SELECT N'account_envelope', account_envelope_id, NULL, legacy_id FROM intellidoc.account_envelope WHERE legacy_id IS NOT NULL
ORDER BY 1, 2;

SELECT N'account' AS entity, COUNT(*) AS rows_total, SUM(CASE WHEN legacy_id IS NULL THEN 1 ELSE 0 END) AS without_legacy_id FROM intellidoc.account
UNION ALL SELECT N'brand', COUNT(*), SUM(CASE WHEN legacy_id IS NULL THEN 1 ELSE 0 END) FROM intellidoc.brand
UNION ALL SELECT N'stock_item', COUNT(*), SUM(CASE WHEN legacy_id IS NULL THEN 1 ELSE 0 END) FROM intellidoc.stock_item
UNION ALL SELECT N'account_envelope', COUNT(*), SUM(CASE WHEN legacy_id IS NULL THEN 1 ELSE 0 END) FROM intellidoc.account_envelope;
