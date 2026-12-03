/*
  Migration 0005 (plan 1.4): never-null columns and range checks.

  The review went through every nullable column and every number column against the import and the screens. Almost every nullable column is genuinely optional
  (an unpriced rate, a recipient with no first name, a batch not yet given a number), so only job.pack_count and job.page_count become NOT NULL.
  The rest of the work is CHECK constraints for values with a fixed range. They match what the API already enforces, so a change made around the API
  (or a bug in it) is refused by the database too.

  Existing rows are checked when each constraint is added: if any row breaks one, the migration stops and rolls back, naming the constraint.
*/
-- job.pack_count and page_count are always written by the import (the only thing that creates a job), so they are never null.
-- A job that somehow has none gets what its packs say.
UPDATE j SET pack_count = (SELECT COUNT(*) FROM intellidoc.pack p WHERE p.job_id = j.job_id)
FROM intellidoc.job j WHERE j.pack_count IS NULL;
UPDATE j SET page_count = COALESCE((SELECT SUM(p.page_count) FROM intellidoc.pack p WHERE p.job_id = j.job_id), 0)
FROM intellidoc.job j WHERE j.page_count IS NULL;
GO
ALTER TABLE intellidoc.job ALTER COLUMN pack_count INT NOT NULL;
ALTER TABLE intellidoc.job ALTER COLUMN page_count INT NOT NULL;
GO

-- Values with a fixed range. Prices, weights, sizes and counts are never negative, and a "from"/"to" pair is the right way round.
-- The ranges are the ones the API already enforces, so they only matter for a change made around the API (or a bug in it).
ALTER TABLE intellidoc.postal_format ADD CONSTRAINT ck_postal_format_limits CHECK (
    rank_order >= 1 AND max_weight_g >= 0 AND (max_thickness_mm IS NULL OR max_thickness_mm > 0) AND (max_sheets IS NULL OR max_sheets >= 0));
ALTER TABLE intellidoc.postal_rate ADD CONSTRAINT ck_postal_rate_values CHECK (
    min_weight_g >= 0 AND (cost IS NULL OR cost >= 0) AND (sell_price IS NULL OR sell_price >= 0));
ALTER TABLE intellidoc.stock_item ADD CONSTRAINT ck_stock_item_values CHECK (
    weight_g >= 0 AND thickness_mm >= 0
    AND (max_sheets IS NULL OR max_sheets >= 0) AND (capacity_mm IS NULL OR capacity_mm >= 0)
    AND (width_mm IS NULL OR width_mm >= 0) AND (height_mm IS NULL OR height_mm >= 0)
    AND (window_width_mm IS NULL OR window_width_mm >= 0) AND (window_height_mm IS NULL OR window_height_mm >= 0)
    AND (cost_price IS NULL OR cost_price >= 0) AND (sell_price IS NULL OR sell_price >= 0));
ALTER TABLE intellidoc.job ADD CONSTRAINT ck_job_counts CHECK (pack_count >= 0 AND page_count >= 0 AND pdf_alert_count >= 0);
ALTER TABLE intellidoc.address_line ADD CONSTRAINT ck_address_line_no CHECK (line_no >= 1);
ALTER TABLE intellidoc.batch ADD CONSTRAINT ck_batch_count CHECK (mailpiece_count >= 0);
ALTER TABLE intellidoc.batch_insert ADD CONSTRAINT ck_batch_insert_qty CHECK (quantity >= 0);
ALTER TABLE intellidoc.batch_file ADD CONSTRAINT ck_batch_file_counts CHECK (
    mailpiece_count >= 0 AND page_count >= 0 AND (first_sequence IS NULL OR first_sequence >= 1)
    AND (last_sequence IS NULL OR last_sequence >= 1) AND (first_sequence IS NULL OR last_sequence IS NULL OR last_sequence >= first_sequence));
ALTER TABLE intellidoc.mailpiece ADD CONSTRAINT ck_mailpiece_counts CHECK (
    pack_count >= 0 AND page_count >= 0 AND sheet_count >= 0 AND (weight_g IS NULL OR weight_g >= 0) AND (thickness_mm IS NULL OR thickness_mm >= 0));
ALTER TABLE intellidoc.pack ADD CONSTRAINT ck_pack_counts CHECK (
    start_page >= 1 AND sheet_count >= 0 AND attachment_count >= 0
    AND (colour_pages IS NULL OR colour_pages >= 0) AND (mono_pages IS NULL OR mono_pages >= 0) AND (blank_pages IS NULL OR blank_pages >= 0)
    AND (output_start_page IS NULL OR output_start_page >= 1)
    AND (output_end_page IS NULL OR output_start_page IS NULL OR output_end_page >= output_start_page));
ALTER TABLE intellidoc.pack_insert ADD CONSTRAINT ck_pack_insert_qty CHECK (quantity >= 0);
ALTER TABLE intellidoc.activity ADD CONSTRAINT ck_activity_counts CHECK (
    (step_done IS NULL OR step_done >= 0) AND (step_total IS NULL OR step_total >= 0) AND (bytes IS NULL OR bytes >= 0));
-- Costs and sell prices of a costing model are never negative; the adjustment columns may be (a discount), and so may a price line's amounts (an adjustment line).
ALTER TABLE intellidoc.costing_model_rate ADD CONSTRAINT ck_cmr_prices CHECK (cost >= 0 AND sell_price >= 0);
ALTER TABLE intellidoc.costing_model_envelope ADD CONSTRAINT ck_cme_prices CHECK (cost >= 0 AND sell_price >= 0);
ALTER TABLE intellidoc.mailpiece_price_line ADD CONSTRAINT ck_mpl_quantity CHECK (quantity >= 0);
GO
