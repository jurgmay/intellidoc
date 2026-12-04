# Removing the FileMaker ids (`legacy_id`)

Plan item 2.4. Nothing here is done until the FileMaker cut-over is signed off. Until then the columns stay: the reference import matches rows on them, so it can be re-run as the exports are corrected.

## What there is

Four nullable `UNIQUEIDENTIFIER` columns, each with a unique index that only covers rows that have a value:

| Table | Column | Index |
| --- | --- | --- |
| `account` | `legacy_id` (FileMaker `Customers.id`) | `ux_account_legacy` |
| `brand` | `legacy_id` | `ux_brand_legacy` |
| `stock_item` | `legacy_id` | `ux_stock_legacy` |
| `account_envelope` | `legacy_id` | `ux_account_envelope_legacy` |

Only the reference import reads or writes them (`ingest/src/import`: `plan.ts`, `planReference.ts`, `costingPlan.ts`, `apply.ts`, and their tests in `ingest/test/import`). The API, the screens and the watcher do not use them. No other table has a foreign key to them. Rows created in IntelliDoc after the import have none.

## Before removal: the sign-off checklist

1. The cut-over is complete and FileMaker is retired or read-only, so no export will be imported again.
2. A backup has been taken and a restore of it tested (`docs/backup-and-restore.md`).
3. The id mapping is saved. Run `db/planned/legacy_id_before_removal.sql` and keep the result with the cut-over records. It is the only way to trace a row back to its FileMaker id afterwards. If anyone expects to look rows up by FileMaker id after this, say so before the columns go: the alternative is a small `legacy_id_map` table instead of a file, which is a decision for the business.
4. Someone has confirmed that nothing outside this repository reads `legacy_id` (a report, a spreadsheet link, an integration).

## The change, in two pull requests

**1. Remove the import from the code** (no database change, can be merged first):
- delete `ingest/src/import/` and `ingest/test/import/`, the `import:ref` and `import:ref:env` scripts in `ingest/package.json`, and the import section of `ingest/README.md`;
- check `stock:codes` (`assignCodes.ts`) does not depend on anything removed. It does not use `legacy_id` today.

**2. Drop the columns** (a migration):
- copy `db/planned/0012_remove_legacy_id.sql` into `db/migrations` under the next free number, add the same statements to `db/intellidoc_core_schema.sql` as the next numbered section, and let the migration test compare the two routes;
- `account`, `stock_item` and `account_envelope` are system-versioned (migration 0009). Dropping a column also drops it from their history tables. That has not been tried on SQL Server here, so try it on a restored copy first;
- apply on the live server as for any migration: backup, restored-copy trial, services stopped.

## What cannot be undone

After step 2 the reference import cannot be run again, and the FileMaker ids exist only in the saved mapping from the checklist (and in the backup taken before the migration). Keep both.
