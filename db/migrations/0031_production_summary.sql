/*
  Migration 0031: the production summary report, and making it automatically.

  The production summary lists the batches to be mailed on one mailing date, by customer and brand, for production. The watcher can make it by itself each morning:

  1. settings.production_summary_automatic: when on, the watcher makes the report on the days chosen below once the time has passed. Off to start with.
  2. settings.production_summary_time: the UK clock time (HH:MM, 24-hour) from which it is made. 06:00 to start with.
  3. settings.production_summary_days: the days of the week it is made on, as a comma list of Mon, Tue, Wed, Thu, Fri, Sat, Sun. Monday to Friday to start with.
  4. settings.production_summary_skip_bank_holidays: when on (to start with) it is not made on a day in intellidoc.bank_holiday.
  5. settings.production_summary_folder and _recipients: where the PDF is saved, and who it is e-mailed to (the first is the To, the others Cc). Either may be empty.
  6. intellidoc.production_summary_file: one row for each mailing date the watcher has made it for, so a restart does not make it twice.
*/
ALTER TABLE intellidoc.settings ADD production_summary_automatic          BIT            NOT NULL CONSTRAINT df_settings_ps_auto DEFAULT (0);
ALTER TABLE intellidoc.settings ADD production_summary_time               NVARCHAR(5)    NOT NULL CONSTRAINT df_settings_ps_time DEFAULT (N'06:00');
ALTER TABLE intellidoc.settings ADD production_summary_days               NVARCHAR(30)   NOT NULL CONSTRAINT df_settings_ps_days DEFAULT (N'Mon,Tue,Wed,Thu,Fri');
ALTER TABLE intellidoc.settings ADD production_summary_skip_bank_holidays BIT            NOT NULL CONSTRAINT df_settings_ps_skip_bh DEFAULT (1);
ALTER TABLE intellidoc.settings ADD production_summary_folder             NVARCHAR(500)  NOT NULL CONSTRAINT df_settings_ps_folder DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD production_summary_recipients         NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_ps_to DEFAULT (N'');
GO
ALTER TABLE intellidoc.settings ADD CONSTRAINT ck_settings_ps_time CHECK (production_summary_time LIKE N'[01][0-9]:[0-5][0-9]' OR production_summary_time LIKE N'2[0-3]:[0-5][0-9]');
GO

CREATE TABLE intellidoc.production_summary_file (
    mailing_date DATE          NOT NULL CONSTRAINT pk_production_summary_file PRIMARY KEY,
    file_name    NVARCHAR(260) NULL,           -- NULL when no folder was set and the report was only e-mailed
    batches      INT           NOT NULL,
    mailpieces   INT           NOT NULL,
    created_at   DATETIME2(0)  NOT NULL CONSTRAINT df_production_summary_file_at DEFAULT (SYSUTCDATETIME()),
    emailed_at   DATETIME2(0)  NULL
);
GO
