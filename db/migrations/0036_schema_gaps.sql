/*
  Migration 0036: two gaps found by `npm run test:db`.

  mailpiece.postal_service_id (migration 0029) is a foreign key with no index that starts with it. Like every other foreign key (migration 0003), it gets one, because without it joining to
  the parent and deleting or changing a postal service scan the mailpiece table. Most rows are NULL, but a plain index is used rather than a filtered one so the foreign key checks can always use it.
  A plain, offline index build locks the table while it builds: apply it with the services stopped, as the other index migrations.
*/
CREATE INDEX ix_mailpiece_postal_service ON intellidoc.mailpiece (postal_service_id);
GO
