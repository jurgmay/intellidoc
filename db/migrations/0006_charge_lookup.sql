/*
  Migration 0006 (plan 1.5): the list of charges becomes a table.

  The review of every status and type column found one list worth moving: the charge codes. The others (job, batch and activity states, enclosing routes, inheritance
  modes, colour mode) are decided by the application's logic, not edited by people, and stay as CHECK constraints so a new value cannot appear without a code change.
  The charge list is used by costing and by the usage and margin reports, so it gets a table (code, label, group, order, sell-only) that both costing_model_rate and
  mailpiece_price_line point at. The application still holds the same list in api/src/costing/types.ts; a test fails if the two disagree.
*/
-- The charges a costing model can carry. Until now the list lived in a CHECK on costing_model_rate and nowhere else (mailpiece_price_line had none), so adding
-- a charge meant changing a constraint; and the labels and groups reports show were only in the application. One table now holds all of it.
CREATE TABLE intellidoc.charge (
    charge_code  NVARCHAR(50)  NOT NULL CONSTRAINT pk_charge PRIMARY KEY,
    label        NVARCHAR(100) NOT NULL,
    charge_group NVARCHAR(50)  NOT NULL,
    sort_order   INT           NOT NULL,
    is_sell_only BIT           NOT NULL CONSTRAINT df_charge_sell_only DEFAULT (0),   -- adjustments: no cost, and not themselves adjusted
    CONSTRAINT uq_charge_order UNIQUE (sort_order)
);
GO
INSERT INTO intellidoc.charge (charge_code, label, charge_group, sort_order, is_sell_only) VALUES
    (N'HPOD',                          N'H-POD processing',                                   N'Print', 1, 0),
    (N'PROCESSING',                    N'Processing',                                         N'Print', 2, 0),
    (N'ADDRESS_MATCHING',              N'Address matching (per merged pack)',                 N'Print', 3, 0),
    (N'PAPER_SHEET',                   N'Paper (per sheet)',                                  N'Print', 4, 0),
    (N'COLOUR_PAGE',                   N'Colour page',                                        N'Print', 5, 0),
    (N'MONO_PAGE',                     N'Mono page',                                          N'Print', 6, 0),
    (N'BLANK_PAGE',                    N'Blank page',                                         N'Print', 7, 0),
    (N'INSERT',                        N'Insert (each)',                                      N'Enclosing and inserts', 8, 0),
    (N'MACHINE_ENCLOSING_SETUP',       N'Machine enclosing: setup',                           N'Enclosing and inserts', 9, 0),
    (N'MACHINE_ENCLOSING_SHEET',       N'Machine enclosing: each extra sheet',                N'Enclosing and inserts', 10, 0),
    (N'HAND_ENCLOSING_SETUP',          N'Hand enclosing: setup',                              N'Enclosing and inserts', 11, 0),
    (N'HAND_ENCLOSING_SHEET',          N'Hand enclosing: each extra sheet',                   N'Enclosing and inserts', 12, 0),
    (N'BAGGING',                       N'Bagging',                                            N'Enclosing and inserts', 13, 0),
    (N'OVERSTICKERING',                N'Overstickering',                                     N'Enclosing and inserts', 14, 0),
    (N'ADJUSTMENT',                    N'General adjustment (sell price only)',               N'Adjustments', 15, 1),
    (N'HAND_SMALL_BATCH_ADJUSTMENT',   N'Small batch adjustment (sell price only)',           N'Adjustments', 16, 1),
    (N'HAND_LETTER_ADJUSTMENT',        N'Letter format adjustment (sell price only)',         N'Adjustments', 17, 1),
    (N'HAND_LARGE_LETTER_ADJUSTMENT',  N'Large letter format adjustment (sell price only)',   N'Adjustments', 18, 1),
    -- on a mailpiece's price lines only: the outer envelope's price comes from the model's envelope rows, not from a charge a model carries
    (N'ENVELOPE',                      N'Outer envelope',                                     N'Enclosing and inserts', 19, 0);
GO
-- Price lines already stored with a code that is not in the list (there should be none) are added rather than lost.
INSERT INTO intellidoc.charge (charge_code, label, charge_group, sort_order)
SELECT l.charge_code, MIN(l.label), N'Other', 1000 + ROW_NUMBER() OVER (ORDER BY l.charge_code)
FROM intellidoc.mailpiece_price_line l
WHERE NOT EXISTS (SELECT 1 FROM intellidoc.charge c WHERE c.charge_code = l.charge_code)
GROUP BY l.charge_code;
GO
ALTER TABLE intellidoc.costing_model_rate DROP CONSTRAINT ck_cmr_code;
-- A foreign key needs both columns the same length (SQL Server error 1753), and this one was NVARCHAR(40); widen it to match the charge table. It is part of the primary key, so the key is dropped and put back.
ALTER TABLE intellidoc.costing_model_rate DROP CONSTRAINT pk_costing_model_rate;
ALTER TABLE intellidoc.costing_model_rate ALTER COLUMN charge_code NVARCHAR(50) NOT NULL;
ALTER TABLE intellidoc.costing_model_rate ADD CONSTRAINT pk_costing_model_rate PRIMARY KEY (costing_model_id, charge_code);
ALTER TABLE intellidoc.costing_model_rate ADD CONSTRAINT fk_cmr_charge FOREIGN KEY (charge_code) REFERENCES intellidoc.charge (charge_code);
ALTER TABLE intellidoc.mailpiece_price_line ADD CONSTRAINT fk_mpl_charge FOREIGN KEY (charge_code) REFERENCES intellidoc.charge (charge_code);
GO
-- (A foreign key's first column is already the leading column of costing_model_rate's primary key; price lines get an index of their own, as migration 0003 does for the others.)
CREATE INDEX ix_mailpiece_price_line_charge ON intellidoc.mailpiece_price_line (charge_code);
GO
