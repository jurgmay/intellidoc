/*
  Migration 0014 (plan 3.3, docket files): when the watcher makes the postal dockets.

  1. settings.dockets_automatic: when on, the watcher makes the mailing summaries and international dockets on each working day, saves them in the postal dockets folder
     and e-mails one message per postal provider and service. Off to start with: it does nothing until someone turns it on.
  2. settings.dockets_send_hour: the UK clock hour (0 to 23) from which that happens. Batches docketed after the dockets were made are not in them; make them again by hand.
*/
ALTER TABLE intellidoc.settings ADD dockets_automatic BIT NOT NULL CONSTRAINT df_settings_dockets_auto DEFAULT (0);
ALTER TABLE intellidoc.settings ADD dockets_send_hour TINYINT NOT NULL CONSTRAINT df_settings_dockets_hour DEFAULT (17);
GO
ALTER TABLE intellidoc.settings ADD CONSTRAINT ck_settings_dockets_hour CHECK (dockets_send_hour BETWEEN 0 AND 23);
GO
