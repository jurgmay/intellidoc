# Database changes

The database is changed only by numbered scripts in `db/migrations`, applied in order by the migration runner. Which scripts a database has had is recorded in `intellidoc.schema_version` (version, name, a checksum of the script, when and by whom).

- `0001_baseline.sql` is the whole schema as it stood when migrations began. It is never edited.
- A change is a **new** script, `0002_what_it_does.sql`, `0003_...`: four digits, an underscore, lower case words. Numbers have no gaps and are never reused. Batches are separated by a line holding only `GO`. Each script runs in a transaction together with its version row, so one that fails leaves the database as it was.
- An applied script is **never edited**. The runner refuses a database whose recorded checksum no longer matches the file. Put the correction in a new script.
- `intellidoc_core_schema.sql` is the current schema in one readable file. Make the same change there as in the new script. `npm run test:db` (ingest) builds one database from the migrations and one from this file and fails if they differ in tables, columns, defaults, checks, keys, indexes, views or sequences.

## Commands (in `ingest`)

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Applies every script not yet recorded. Uses `INTELLIDOC_DB` from the environment. |
| `npm run db:migrate -- --dry-run` | Lists what would be applied. |
| `npm run db:migrate -- --status` | Lists each script as applied or pending. |
| `npm run db:migrate -- --adopt N` | Records scripts 1 to N as applied without running them, for a database built before migrations existed (or from `intellidoc_core_schema.sql` alone). |
| `npm run db:migrate:env` | The same as `db:migrate`, reading `INTELLIDOC_DB` from `ingest/.env`. |

`db:init`, `db:reset` and `db:rebuild` (scratch databases only) build the database through the migrations too, so every rebuild exercises the same route a live database takes.

## On a live database

1. Take a backup (and try the migration on a restored copy first).
2. Stop the services.
3. Run `npm run db:migrate` with `INTELLIDOC_DB` set to an account that may change the schema (an owner), not the application's own login.
4. Start the services.
