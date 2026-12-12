/*
  CLEAR JOBS - removes every job and all the data that hangs off it (batches, mailpieces, packs, print/docket/MRDF files, spoils runs),
  for a development or test database. Customers, brands, envelopes, stock, postal rates, settings and lookup rows (addresses, option sets,
  passthrough values) are kept. It refuses to run on a database marked live (database property intellidoc_live).

  Stop the watcher and ingest first so nothing writes a job while it runs. It is one batch and commits itself, or rolls everything
  back on any error, so it never leaves a transaction open. The tables are temporal: deleted rows stay in their _history tables
  until the retention purge (npm run db:purge-history) removes them.

  Delete order is children first. A table added later that points at one of these needs adding here (the clearJobsScript test checks this).
*/
SET XACT_ABORT ON;
IF EXISTS (SELECT 1 FROM sys.extended_properties WHERE class = 0 AND name = N'intellidoc_live')
    THROW 50001, N'This database is marked live (database property intellidoc_live). Jobs are never cleared on a live database.', 1;
ELSE
BEGIN
    BEGIN TRAN;
    DELETE FROM intellidoc.batch_event;
    DELETE FROM intellidoc.batch_insert;
    DELETE FROM intellidoc.docket_file;
    DELETE FROM intellidoc.mailpiece_archive;
    DELETE FROM intellidoc.mailpiece_price_line;
    DELETE FROM intellidoc.mrdf_output_record;
    DELETE FROM intellidoc.mrdf_select_record;
    DELETE FROM intellidoc.mrdf_file;
    DELETE FROM intellidoc.pack_identifier;
    DELETE FROM intellidoc.pack_insert;
    DELETE FROM intellidoc.pack_passthrough;
    DELETE FROM intellidoc.pack;
    DELETE FROM intellidoc.job_chunk;
    DELETE FROM intellidoc.batch_file;
    DELETE FROM intellidoc.spoils_run_file;
    DELETE FROM intellidoc.spoils_run_mailpiece;
    DELETE FROM intellidoc.mailpiece;
    DELETE FROM intellidoc.spoils_run;
    DELETE FROM intellidoc.batch;
    DELETE FROM intellidoc.job;
    COMMIT;
    SELECT N'jobs left' AS what, COUNT(*) AS n FROM intellidoc.job;
END
