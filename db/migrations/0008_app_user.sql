/*
  Migration 0008 (plan 2.1): who the people are.

  intellidoc.app_user has one row per person who has signed in, keyed by their Entra object id, filled by the API at sign-in (api/src/auth/userStore.ts).
  Roles stay in Entra; the row only keeps what Entra said last time. audit_log, settings_audit and batch_event keep their e-mail text and gain app_user_id,
  set by an AFTER INSERT trigger from that text, so audit rows can be joined to a person whichever program wrote them.
*/
CREATE TABLE intellidoc.app_user (
    app_user_id     INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_app_user PRIMARY KEY,
    entra_object_id NVARCHAR(100)      NOT NULL,   -- the person's object id in Entra ID (the sign-in's "oid"); stable when their e-mail address changes
    email           NVARCHAR(320)      NOT NULL,   -- as of the last sign-in
    display_name    NVARCHAR(200)      NOT NULL,
    roles           NVARCHAR(200)      NOT NULL CONSTRAINT df_app_user_roles DEFAULT (N''),   -- the Entra app roles given at the last sign-in, comma separated; Entra stays the authority
    first_seen_at   DATETIME2(0)       NOT NULL CONSTRAINT df_app_user_first DEFAULT (SYSUTCDATETIME()),
    last_seen_at    DATETIME2(0)       NOT NULL CONSTRAINT df_app_user_last DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT uq_app_user_entra UNIQUE (entra_object_id)
);
CREATE INDEX ix_app_user_email ON intellidoc.app_user (email);
GO

-- Audit rows keep the e-mail address as text (so history reads the same if a person later leaves), and now also point at the person.
ALTER TABLE intellidoc.audit_log      ADD app_user_id INT NULL CONSTRAINT fk_audit_log_user REFERENCES intellidoc.app_user (app_user_id);
ALTER TABLE intellidoc.settings_audit ADD app_user_id INT NULL CONSTRAINT fk_settings_audit_user REFERENCES intellidoc.app_user (app_user_id);
ALTER TABLE intellidoc.batch_event    ADD app_user_id INT NULL CONSTRAINT fk_batch_event_user REFERENCES intellidoc.app_user (app_user_id);
GO
CREATE INDEX ix_audit_log_user ON intellidoc.audit_log (app_user_id);
CREATE INDEX ix_settings_audit_user ON intellidoc.settings_audit (app_user_id);
CREATE INDEX ix_batch_event_user ON intellidoc.batch_event (app_user_id);
GO
-- The link is made by the database when the row is written, from the e-mail text, so it holds for the API, the import and a change made straight in SQL.
-- Text that matches nobody (the import's 'system', a person who has never signed in) leaves it NULL. If two users ever had the same address, the one seen last wins.
CREATE TRIGGER intellidoc.tr_audit_log_user ON intellidoc.audit_log AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    UPDATE a SET app_user_id = u.app_user_id
    FROM intellidoc.audit_log a JOIN inserted i ON i.audit_id = a.audit_id
    CROSS APPLY (SELECT TOP (1) x.app_user_id FROM intellidoc.app_user x WHERE x.email = a.changed_by ORDER BY x.last_seen_at DESC, x.app_user_id DESC) u;
END;
GO
CREATE TRIGGER intellidoc.tr_settings_audit_user ON intellidoc.settings_audit AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    UPDATE a SET app_user_id = u.app_user_id
    FROM intellidoc.settings_audit a JOIN inserted i ON i.audit_id = a.audit_id
    CROSS APPLY (SELECT TOP (1) x.app_user_id FROM intellidoc.app_user x WHERE x.email = a.changed_by ORDER BY x.last_seen_at DESC, x.app_user_id DESC) u;
END;
GO
CREATE TRIGGER intellidoc.tr_batch_event_user ON intellidoc.batch_event AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    UPDATE a SET app_user_id = u.app_user_id
    FROM intellidoc.batch_event a JOIN inserted i ON i.batch_event_id = a.batch_event_id
    CROSS APPLY (SELECT TOP (1) x.app_user_id FROM intellidoc.app_user x WHERE x.email = a.recorded_by ORDER BY x.last_seen_at DESC, x.app_user_id DESC) u;
END;
GO
