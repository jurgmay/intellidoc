/*
  Migration 0015 (plan 3.4, postal data files): where the tracked and recorded data files are kept.

  The 'Signed for' data folder already exists (settings.dockets_signed_for_folder, migration 0001). Each kind of data file goes in the folder for its kind, so the tracked and
  recorded kinds get a folder of their own. Both are empty to start with; a batch of a tracked or recorded service is docketed all the same, and the result says the folder is not set.
*/
ALTER TABLE intellidoc.settings ADD dockets_tracked_folder  NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dockets_tracked  DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD dockets_recorded_folder NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dockets_recorded DEFAULT (N'');
GO
