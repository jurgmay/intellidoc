/*
  Migration 0039: an outer envelope can be marked not chargeable on a price list.

  costing_model_envelope.is_chargeable  1 = the customer pays the envelope's sell price (as before), 0 = the customer is not charged for it:
                                        the line is still on the mailpiece's price with its cost, at a sell price of nothing (the adjustment
                                        is ignored). Every existing envelope price stays chargeable, so no price changes.
*/
ALTER TABLE intellidoc.costing_model_envelope ADD
    is_chargeable BIT NOT NULL CONSTRAINT df_cme_chargeable DEFAULT (1);
GO
