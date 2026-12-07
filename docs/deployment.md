# Running IntelliDoc on the server

Two programs run all the time, each as a Windows service:

| Service | What it does | Folder |
|---|---|---|
| **IntelliDocApi** | The web app and its API. It serves the built web app (`web/dist`) and `/api` on `API_PORT` (3001), bound to `127.0.0.1` unless `API_HOST` says otherwise. | `api` |
| **IntelliDocWatcher** | The folder watcher: imports XML and PDF files, makes print files, sends alerts, records Activity. | `ingest` |

Both start when the server boots and read their settings from the `.env` file in their own folder.

## One-time set-up

Do this on the server, in an Administrator terminal.

1. Install **Node 22** (20.6 or newer is needed) and **Ghostscript** (if `gswin64c` is not on the PATH, give its full path in Settings, *Ghostscript program*). Install git and clone the repository.
2. In each of `api`, `ingest`, `web` and `deploy`: `npm install`.
3. Build the web app: in `web`, `npm run build` (creates `web/dist`, which the API serves).
4. Create the database (`db/ops/create_database.sql`, then follow `docs/go-live-checklist.md`; in `ingest`, with `INTELLIDOC_DB` set to an account that may create the schema: `npm run db:migrate`, then the reference import; see `db/README.md`) and copy `api/.env.example` to `api/.env` and the matching file to `ingest/.env`, then fill them in: `INTELLIDOC_DB`, `INTELLIDOC_SECRET_KEY` and (API only) the Entra sign-in values (`docs/auth.md`). The mail server is set on the Settings screen, not in a `.env` file; both `.env` files need the same `INTELLIDOC_SECRET_KEY` so each can read the saved SMTP password.
5. In `deploy`: `node service.mjs print` shows what will be installed, then `npm run install-services`. It checks that the `.env` files, `web/dist` and `tsx` are there first, installs both services (start: automatic), sets Windows to restart them a minute after any failure, and starts them.

6. Run the services as the restricted login, not an owner: after `db:migrate`, create it with `db/security/create_login.sql` and put it in both `.env` files. Mark the live database with `npm run db:mark-live` in `ingest`, so no rebuild or test can ever drop it. See `db/README.md`.

Put IIS or nginx in front for https (see `docs/auth.md`), forwarding to `127.0.0.1:3001`.

### Which account the services run as
New services run as **Local System**, which cannot see mapped drives or most network shares. If the In, Out, Hold, Processed files or Bluecrest Input folders (Settings) are on another machine, open **Services > IntelliDoc ... > Log On** and choose an account that can read and write those shares (use UNC paths, `\\server\share`, not drive letters), then restart the service. The same account needs to read the program folders and write `deploy\services`.

## Day to day

From `deploy` (Administrator terminal), `npm run start-services`, `stop-services`, `restart-services`, or add `-- api` / `-- watcher` for one service. The normal Services app works too.

- **Logs** are in `deploy\services\daemon`: `*.out.log` (what the program prints) and `*.err.log`, rolled automatically. The watcher's log lines are the same ones you see with `npm run watch`.
- **The database schema was renamed from `idoc` to `intellidoc`.** A database built before that change still has the `idoc` schema and will not work with this version: rebuild it (`npm run settings:export` first to keep your Settings, then `npm run db:rebuild`; an old `db/local_settings.sql` is read correctly). There is no in-place rename for a database holding live data yet. Everyone is signed out once, because the session cookie names changed too.
- **Updating**: stop both services, `git pull`, `npm install` where `package.json` changed, `npm run build` in `web`, then take a backup and run `npm run db:migrate` in `ingest` to apply any database changes (see `db/README.md`; use an account that may change the schema), then start the services.
- **Changing Settings the watcher reads at start-up** (the IntelliDoc folders, the Bluecrest Input folder, Ghostscript, Check postcodes): the watcher notices within a minute, finishes its current file and exits with code 3, and the service starts it again with the new values (the Windows service wrapper restarts it a few seconds later). A changed folder must already exist; if it cannot be reached the watcher keeps its old folders and logs why (once) until it is fixed. When you run the watcher by hand (`npm run watch`) it just stops, so start it again.
- **Changing a service's options**: `npm run uninstall-services` then `npm run install-services`. Changes to `.env` only need a restart.
- **Stopping**: Windows cannot ask a program to finish its current file, so stopping the watcher part-way through an import or compose ends it immediately. The task is marked Abandoned the next time the watcher starts and is picked up again. Where you can, stop when the Activity screen shows nothing running.
- If the database is not reachable when the server boots (for example SQL Server is still starting), the programs stop and Windows starts them again a minute later until it is.

## Not done by the service
Backups are set up with SQL Server (see `docs/backup-and-restore.md`; `npm run db:backup-status` in `ingest` checks them). The https certificate, firewall rules and Entra app registration are set up separately.
