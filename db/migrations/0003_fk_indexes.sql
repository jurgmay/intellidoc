/*
  Migration 0003 (plan 1.1): an index that starts with each foreign key column that had none.
  Without one, joining to the parent, listing a customer's rows and deleting or changing a parent row all scan the child table.
  One index per column, named ix_<table>_<column>. pack's composite key to mailpiece is already served by ix_pack_mailpiece (mailpiece_id first).
  Plain, offline index builds: on a large table this locks it while it builds, so apply it with the services stopped.
*/
CREATE INDEX ix_postal_service_postal_format ON intellidoc.postal_service (postal_format_id);
CREATE INDEX ix_account_parent_account ON intellidoc.account (parent_account_id);
CREATE INDEX ix_account_invoicing_account ON intellidoc.account (invoicing_account_id);
CREATE INDEX ix_account_pack_sequence_key ON intellidoc.account (pack_sequence_key_id);
CREATE INDEX ix_account_batching_key ON intellidoc.account (batching_key_id);
CREATE INDEX ix_address_match_rule_account ON intellidoc.address_match_rule (account_id);
CREATE INDEX ix_address_match_rule_passthrough_key ON intellidoc.address_match_rule (passthrough_key_id);
CREATE INDEX ix_stock_item_parent_stock_item ON intellidoc.stock_item (parent_stock_item_id);
CREATE INDEX ix_stock_item_account ON intellidoc.stock_item (account_id);
CREATE INDEX ix_stock_item_brand ON intellidoc.stock_item (brand_id);
CREATE INDEX ix_stock_item_envelope_size ON intellidoc.stock_item (envelope_size_id);
CREATE INDEX ix_stock_item_insert_size ON intellidoc.stock_item (insert_size_id);
CREATE INDEX ix_account_envelope_account ON intellidoc.account_envelope (account_id);
CREATE INDEX ix_account_envelope_brand ON intellidoc.account_envelope (brand_id);
CREATE INDEX ix_account_envelope_postal_rate ON intellidoc.account_envelope (postal_rate_id);
CREATE INDEX ix_account_envelope_outer_stock_item ON intellidoc.account_envelope (outer_stock_item_id);
CREATE INDEX ix_option_set_paper ON intellidoc.option_set (paper_id);
CREATE INDEX ix_batch_account ON intellidoc.batch (account_id);
CREATE INDEX ix_batch_brand ON intellidoc.batch (brand_id);
CREATE INDEX ix_batch_invoicing_account ON intellidoc.batch (invoicing_account_id);
CREATE INDEX ix_batch_outer_stock_item ON intellidoc.batch (outer_stock_item_id);
CREATE INDEX ix_batch_postal_service ON intellidoc.batch (postal_service_id);
CREATE INDEX ix_batch_postal_format ON intellidoc.batch (postal_format_id);
CREATE INDEX ix_batch_paper ON intellidoc.batch (paper_id);
CREATE INDEX ix_batch_insert_stock_item ON intellidoc.batch_insert (stock_item_id);
CREATE INDEX ix_mailpiece_job ON intellidoc.mailpiece (job_id);
CREATE INDEX ix_mailpiece_account ON intellidoc.mailpiece (account_id);
CREATE INDEX ix_mailpiece_address ON intellidoc.mailpiece (address_id);
CREATE INDEX ix_mailpiece_brand ON intellidoc.mailpiece (brand_id);
CREATE INDEX ix_mailpiece_invoicing_account ON intellidoc.mailpiece (invoicing_account_id);
CREATE INDEX ix_mailpiece_account_envelope ON intellidoc.mailpiece (account_envelope_id);
CREATE INDEX ix_mailpiece_submitting_account ON intellidoc.mailpiece (submitting_account_id);
CREATE INDEX ix_mailpiece_postal_format ON intellidoc.mailpiece (postal_format_id);
CREATE INDEX ix_mailpiece_postal_rate ON intellidoc.mailpiece (postal_rate_id);
CREATE INDEX ix_pack_account ON intellidoc.pack (account_id);
CREATE INDEX ix_pack_submitting_account ON intellidoc.pack (submitting_account_id);
CREATE INDEX ix_pack_source ON intellidoc.pack (source_id);
CREATE INDEX ix_pack_option_set ON intellidoc.pack (option_set_id);
CREATE INDEX ix_pack_brand ON intellidoc.pack (brand_id);
CREATE INDEX ix_pack_batch_file ON intellidoc.pack (batch_file_id);
CREATE INDEX ix_pack_passthrough_passthrough_value ON intellidoc.pack_passthrough (passthrough_value_id);
CREATE INDEX ix_pack_insert_stock_item ON intellidoc.pack_insert (stock_item_id);
CREATE INDEX ix_costing_model_copied_from ON intellidoc.costing_model (copied_from_id);
CREATE INDEX ix_costing_model_envelope_stock_item ON intellidoc.costing_model_envelope (stock_item_id);
CREATE INDEX ix_costing_model_postage_postal_rate ON intellidoc.costing_model_postage (postal_rate_id);
CREATE INDEX ix_mailpiece_costing_model ON intellidoc.mailpiece (costing_model_id);
GO
