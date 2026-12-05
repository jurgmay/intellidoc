/*
  Migration 0026 (plan 1.6): a single-column key on address_line, which full-text search needs.

  A full-text index has to be built on a unique, single-column, not-null key, and address_line's own key is (address_id, line_no). address_line_id is a new identity column with a unique
  index. Nothing else changes; no query uses it. The full-text index itself cannot be created inside a migration (SQL Server does not allow it in a transaction): see db/optional/fulltext_search.sql
  and "npm run db:fulltext".
*/
ALTER TABLE intellidoc.address_line ADD address_line_id BIGINT IDENTITY(1, 1) NOT NULL;
GO
CREATE UNIQUE INDEX ux_address_line_id ON intellidoc.address_line (address_line_id);
GO
