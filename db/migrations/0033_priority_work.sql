/*
  Migration 0033: jobs a person has asked to be done next.

  A row is a file stem (the shared name of a job's XML and PDF, lower case) that was given priority on the Activity screen. While it has a row, the watcher takes its files before others
  and the print file maker makes its print files before other jobs'. Rows are served in the order they were asked for (requested_at). The row goes when the job's print files have been made, or
  when it has been there too long to be of any use (the watcher clears old ones).
*/
CREATE TABLE intellidoc.priority_work (
    base_name     NVARCHAR(260) NOT NULL CONSTRAINT pk_priority_work PRIMARY KEY,   -- file stem, lower case
    requested_at  DATETIME2(3)  NOT NULL CONSTRAINT df_priority_work_requested DEFAULT (SYSUTCDATETIME())
);
GO
