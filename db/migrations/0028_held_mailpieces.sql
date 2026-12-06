/*
  Migration 0028 (plan 3.x, docketing): mailpieces left off a batch's docket.

  When a batch is docketed the operator can name mailpieces that are not going with it (an issue the MRDF process did not catch). They are recorded as a spoils run of kind 'Held': the
  existing rules then leave them off the batch's docket and data files, and add them under the batch code on the docket of the day the run is docketed (scanning the batch again). A held run
  has no print file. spoils_run.kind tells the two apart: 'Reprint' (made for spoilt mailpieces, shown on the Spoils page) and 'Held'. Each kind numbers its own runs 1, 2, ...
*/
ALTER TABLE intellidoc.spoils_run ADD kind NVARCHAR(10) NOT NULL CONSTRAINT df_spoils_run_kind DEFAULT (N'Reprint');
GO
ALTER TABLE intellidoc.spoils_run ADD CONSTRAINT ck_spoils_run_kind CHECK (kind IN (N'Reprint', N'Held'));
ALTER TABLE intellidoc.spoils_run DROP CONSTRAINT uq_spoils_run;
ALTER TABLE intellidoc.spoils_run ADD CONSTRAINT uq_spoils_run UNIQUE (batch_id, kind, run_number);
GO
