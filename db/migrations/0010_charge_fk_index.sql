/*
  Migration 0010: an index for the charge foreign key added in 0006.

  costing_model_rate's primary key is (costing_model_id, charge_code), so charge_code is its second column, not its first: the foreign key to intellidoc.charge had no
  index that starts with it (the check in migrations.test.ts found this). Without one, deleting or renaming a charge scans the whole table.
*/
CREATE INDEX ix_costing_model_rate_charge ON intellidoc.costing_model_rate (charge_code);
GO
