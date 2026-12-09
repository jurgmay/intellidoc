/*
  Migration 0030: the customer of a file in the watcher's inbox, known before the file is imported.

  The watcher reads the submitting account from each XML as soon as the file has finished copying, before any import starts, and records the customer's name here so the Activity screen
  can show it while the file is still waiting or being imported. file_name is the XML's name, lower case. Rows are not needed once the job exists (the job carries the customer) and are cleared
  with the old Activity rows.
*/
CREATE TABLE intellidoc.inbox_customer (
    file_name      NVARCHAR(260) NOT NULL CONSTRAINT pk_inbox_customer PRIMARY KEY,
    customer_name  NVARCHAR(200) NOT NULL,
    named_at       DATETIME2(0)  NOT NULL CONSTRAINT df_inbox_customer_named DEFAULT (SYSUTCDATETIME())
);
GO
