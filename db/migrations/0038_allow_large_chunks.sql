/*
  Migration 0038: a switch in Settings that lifts the limit of 500 packs per chunk (for a short time, when one customer's chunk is bigger).
  Off by default. The watcher reads it for every job, so turning it on or off needs no restart.
*/
ALTER TABLE intellidoc.settings ADD allow_large_chunks BIT NOT NULL CONSTRAINT df_settings_allow_large_chunks DEFAULT (0);
GO
