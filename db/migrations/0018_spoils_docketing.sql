/*
  Migration 0018 (plan 3.x, spoils): docketing a spoils run.

  A spoils run is docketed like a batch: scanning it records spoils_run.docketed_at. Its mailpieces then count on the postal docket of that UK day, under the batch code they keep. When that is
  the day the batch itself is docketed they share its docket, so the batch is complete; on a later day they have a docket entry of their own. Spoilt mailpieces (listed in a Select file, or in a
  spoils run) are left out of the batch's own docket until then.
*/
ALTER TABLE intellidoc.spoils_run ADD docketed_at DATETIME2(0) NULL;
ALTER TABLE intellidoc.spoils_run ADD docketed_by NVARCHAR(100) NULL;
GO
CREATE INDEX ix_spoils_run_docketed ON intellidoc.spoils_run (docketed_at) WHERE docketed_at IS NOT NULL;
GO
