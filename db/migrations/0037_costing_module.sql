/*
  Migration 0037: the Costing module. The charge list becomes something people maintain.

  charge_group       the groups charges are shown in (Print, Enclosing and inserts, ...), in the order set on the Costing page.
  charge             gains its group, how it is counted (basis) and when it applies (applies_when), and its DEFAULT prices: the default costing model,
                     which every new price list starts from. The 18 charges there were keep their codes and are counted exactly as before (is_built_in: their
                     rules cannot be changed or the charge deleted). ENVELOPE is not a charge a price list carries (envelopes have their own rows): no group.
  version            bumped when someone edits a group or charge (not when it is only moved), so two people cannot overwrite each other.
*/
CREATE TABLE intellidoc.charge_group (
    charge_group_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_charge_group PRIMARY KEY,
    name            NVARCHAR(50) NOT NULL CONSTRAINT uq_charge_group_name UNIQUE,
    sort_order      INT          NOT NULL,
    version         INT          NOT NULL CONSTRAINT df_charge_group_version DEFAULT (1)
);
GO
INSERT INTO intellidoc.charge_group (name, sort_order)
SELECT charge_group, ROW_NUMBER() OVER (ORDER BY MIN(sort_order)) FROM intellidoc.charge WHERE charge_code <> N'ENVELOPE' GROUP BY charge_group;
GO
ALTER TABLE intellidoc.charge ADD
    charge_group_id    INT            NULL CONSTRAINT fk_charge_group REFERENCES intellidoc.charge_group (charge_group_id),
    basis              NVARCHAR(20)   NOT NULL CONSTRAINT df_charge_basis DEFAULT (N'MAILPIECE'),
    applies_when       NVARCHAR(20)   NOT NULL CONSTRAINT df_charge_applies DEFAULT (N'ALWAYS'),
    is_built_in        BIT            NOT NULL CONSTRAINT df_charge_built_in DEFAULT (0),
    default_cost       DECIMAL(12, 4) NOT NULL CONSTRAINT df_charge_default_cost DEFAULT (0),
    default_sell_price DECIMAL(12, 4) NOT NULL CONSTRAINT df_charge_default_sell DEFAULT (0),
    default_adjustment DECIMAL(12, 4) NOT NULL CONSTRAINT df_charge_default_adj DEFAULT (0),
    version            INT            NOT NULL CONSTRAINT df_charge_version DEFAULT (1);
GO
UPDATE c SET charge_group_id = g.charge_group_id
FROM intellidoc.charge c JOIN intellidoc.charge_group g ON g.name = c.charge_group
WHERE c.charge_code <> N'ENVELOPE';
UPDATE intellidoc.charge SET is_built_in = 1;
UPDATE c SET basis = r.basis, applies_when = r.applies_when
FROM intellidoc.charge c JOIN (VALUES
    (N'ADDRESS_MATCHING',             N'MERGED_PACK', N'ADDRESS_MATCHING'),
    (N'PAPER_SHEET',                  N'SHEET',       N'ALWAYS'),
    (N'COLOUR_PAGE',                  N'COLOUR_PAGE', N'ALWAYS'),
    (N'MONO_PAGE',                    N'MONO_PAGE',   N'ALWAYS'),
    (N'BLANK_PAGE',                   N'BLANK_PAGE',  N'ALWAYS'),
    (N'INSERT',                       N'INSERT',      N'ALWAYS'),
    (N'MACHINE_ENCLOSING_SETUP',      N'MAILPIECE',   N'MACHINE_ENCLOSED'),
    (N'MACHINE_ENCLOSING_SHEET',      N'EXTRA_SHEET', N'MACHINE_ENCLOSED'),
    (N'HAND_ENCLOSING_SETUP',         N'MAILPIECE',   N'HAND_ENCLOSED'),
    (N'HAND_ENCLOSING_SHEET',         N'EXTRA_SHEET', N'HAND_ENCLOSED'),
    (N'OVERSTICKERING',               N'MAILPIECE',   N'OVERSTICKER'),
    (N'HAND_SMALL_BATCH_ADJUSTMENT',  N'MAILPIECE',   N'SMALL_BATCH'),
    (N'HAND_LETTER_ADJUSTMENT',       N'MAILPIECE',   N'LETTER'),
    (N'HAND_LARGE_LETTER_ADJUSTMENT', N'MAILPIECE',   N'LARGE_LETTER')
) AS r (charge_code, basis, applies_when) ON r.charge_code = c.charge_code;
GO
ALTER TABLE intellidoc.charge DROP CONSTRAINT uq_charge_order;
ALTER TABLE intellidoc.charge DROP COLUMN charge_group;
ALTER TABLE intellidoc.charge ADD CONSTRAINT ck_charge_basis CHECK (basis IN
    (N'MAILPIECE', N'PACK', N'MERGED_PACK', N'SHEET', N'EXTRA_SHEET', N'PAGE', N'COLOUR_PAGE', N'MONO_PAGE', N'BLANK_PAGE', N'INSERT'));
ALTER TABLE intellidoc.charge ADD CONSTRAINT ck_charge_applies CHECK (applies_when IN
    (N'ALWAYS', N'MACHINE_ENCLOSED', N'HAND_ENCLOSED', N'SMALL_BATCH', N'LETTER', N'LARGE_LETTER', N'OVERSTICKER', N'ADDRESS_MATCHING'));
ALTER TABLE intellidoc.charge ADD CONSTRAINT ck_charge_defaults CHECK (default_cost >= 0 AND default_sell_price >= 0);
GO
CREATE INDEX ix_charge_charge_group ON intellidoc.charge (charge_group_id);
GO
