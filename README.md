# IntelliDoc (web rebuild)

- `docs/design_notes.md` - design decisions and business rules
- `db/` - T-SQL schema (schema `intellidoc`): `intellidoc_core_schema.sql` is the current schema, `migrations/` the numbered scripts that change a database; see `db/README.md`
- `ingest/` - H-POD v6 ingest service and folder watcher (TypeScript); see its README
- `api/` - web API (Fastify + SQL Server); see its README
- `web/` - web app (React + Mantine); see its README
- `deploy/` - installs the API and the folder watcher as Windows services; see `docs/deployment.md`
- `dev.ps1` - development: from this folder, `.\dev.ps1` installs missing packages, applies database migrations, then starts the watcher, API and web app in their own windows (`-MigrateOnly`, `-SkipMigrate`, `-NoWatcher`, `-NoApi`, `-NoWeb`, `-Install`, `-MigrateDb`; see the top of the script)

Real customer XML/PDF files must never be committed (see `.gitignore`).
