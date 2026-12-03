/*
  Migration 0007 (plan 1.6): indexes the recipient search was missing.
*/
-- Recipient search (the Recipients page and the batch screens).
-- Reviewed against the queries in api/src/recipients/mssqlStore.ts:
--  * Looking at one batch (m.batch_id = @batch) had no usable index: the only one starting with batch_id is the unique one on (batch_id, sequence_number),
--    which is filtered to rows that have a sequence number, so the optimiser cannot use it for a plain batch_id test.
--  * "Released since" and the newest-first order read pack.release_date for every pack of each mailpiece; the index on pack.mailpiece_id did not carry it.
-- Not changed, deliberately: name and address matching is "contains" (LIKE '%text%'), which no ordinary index can serve. The search is already narrowed by the
-- customer tree, batch, date, GUID or reference first, and address_line's primary key (address_id, line_no) makes each per-address lookup a seek. Making a bare
-- "contains" search fast would take full-text search, which is an open question in the build plan (it also changes what matches).
CREATE INDEX ix_mailpiece_batch ON intellidoc.mailpiece (batch_id);
GO
DROP INDEX ix_pack_mailpiece ON intellidoc.pack;
CREATE INDEX ix_pack_mailpiece ON intellidoc.pack (mailpiece_id) INCLUDE (release_date);
GO
