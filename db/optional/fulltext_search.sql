/*
  Full-text search for the Mailpieces screen ("contains" on name and address). Not a migration: SQL Server cannot create a full-text catalog or index inside a transaction, and
  migrations run in one. Run it with "npm run db:fulltext" (in ingest), or in SSMS with the database selected. It can be run again safely; it only adds what is missing.

  Needs the "Full-Text and Semantic Extractions for Search" feature of SQL Server. Without it the Mailpieces search still works, using LIKE, but slowly on a large database.
  Needs migration 0026 (address_line.address_line_id).

  The indexes keep themselves up to date (CHANGE_TRACKING AUTO), a few seconds behind. There is no stoplist, so short words such as "the" or "of" can be searched.
*/
IF FULLTEXTSERVICEPROPERTY('IsFullTextInstalled') <> 1 THROW 50010, N'Full-text search is not installed on this SQL Server.', 1;
GO
IF NOT EXISTS (SELECT 1 FROM sys.fulltext_catalogs WHERE name = N'intellidoc_ft')
    CREATE FULLTEXT CATALOG intellidoc_ft;
GO
IF NOT EXISTS (SELECT 1 FROM sys.fulltext_indexes WHERE object_id = OBJECT_ID(N'intellidoc.address_line'))
    CREATE FULLTEXT INDEX ON intellidoc.address_line (text LANGUAGE 1033) KEY INDEX ux_address_line_id ON intellidoc_ft WITH CHANGE_TRACKING AUTO, STOPLIST = OFF;
GO
IF NOT EXISTS (SELECT 1 FROM sys.fulltext_indexes WHERE object_id = OBJECT_ID(N'intellidoc.address'))
    CREATE FULLTEXT INDEX ON intellidoc.address (postcode LANGUAGE 1033) KEY INDEX pk_address ON intellidoc_ft WITH CHANGE_TRACKING AUTO, STOPLIST = OFF;
GO
