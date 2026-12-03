/*
  Migration 0002: the database role the services run as. Add the application's login as a member (db/security/create_login.sql).
  The role may read and change the data, but not the structure: no creating, altering or dropping tables, and no editing the schema_version record.
*/
IF DATABASE_PRINCIPAL_ID(N'intellidoc_app') IS NULL CREATE ROLE intellidoc_app;
GO
GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON SCHEMA::intellidoc TO intellidoc_app;
-- The Settings page sets the next batch code with ALTER SEQUENCE ... RESTART, which needs ALTER on that one sequence.
GRANT ALTER ON OBJECT::intellidoc.batch_code_seq TO intellidoc_app;
DENY INSERT, UPDATE, DELETE ON OBJECT::intellidoc.schema_version TO intellidoc_app;
GO
