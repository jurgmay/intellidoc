/*
  PLANNED, NOT APPLIED. This file is deliberately outside db/migrations so the runner never picks it up.
  See docs/legacy-id-removal.md. When the FileMaker cut-over is signed off and the import has been removed from the code, copy this file into db/migrations under the next
  free number (check the folder: 0012 may be taken by then), add the same statements to the baseline as the next numbered section, and run it as any migration:
  backup, try it on a restored copy, then apply with the services stopped.

  It removes the FileMaker ids the reference import used to match rows (account, brand, stock_item, account_envelope). After this the import cannot be re-run.
  Unique indexes go first because a column cannot be dropped while an index uses it. account, stock_item and account_envelope are system-versioned (0009): dropping a
  column from them also drops it from their history tables; that has not been tried on SQL Server here, so the restored-copy trial matters.
*/
DROP INDEX ux_account_legacy ON intellidoc.account;
DROP INDEX ux_brand_legacy ON intellidoc.brand;
DROP INDEX ux_stock_legacy ON intellidoc.stock_item;
DROP INDEX ux_account_envelope_legacy ON intellidoc.account_envelope;
GO
ALTER TABLE intellidoc.account DROP COLUMN legacy_id;
ALTER TABLE intellidoc.brand DROP COLUMN legacy_id;
ALTER TABLE intellidoc.stock_item DROP COLUMN legacy_id;
ALTER TABLE intellidoc.account_envelope DROP COLUMN legacy_id;
GO
