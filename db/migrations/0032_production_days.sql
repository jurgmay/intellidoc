/*
  Migration 0032: production days.

  Which days of the week work is done on is now a setting of its own (Settings, General, Production days) and is used everywhere the system needs a working day,
  not only by the production summary:

  1. settings.production_days (was production_summary_days): a comma list of Mon, Tue, Wed, Thu, Fri, Sat, Sun. Monday to Friday to start with.
  2. settings.production_days_skip_bank_holidays (was production_summary_skip_bank_holidays): when on (to start with) a day in intellidoc.bank_holiday is not a production day.
     Both columns keep the values they had.
  3. intellidoc.is_production_day(@d): whether a date is a production day under those two settings.
  4. intellidoc.next_working_day(@from): the next production day after @from (was: the next Monday to Friday that is not a bank holiday). If no day is ticked it gives up after 31 days
     and returns the last day it looked at, so a bad setting cannot loop for ever (the settings page does not allow it).
  5. intellidoc.mailing_date(@at, @same_day): a same-day service is mailed on the day it was made if that is a production day, otherwise on the next production day. Other services are
     mailed on the next production day after the day they were made, as before.

  Batches that already have a mailing date keep it; only batches made from now on use the new rules.
*/
EXEC sp_rename N'intellidoc.settings.production_summary_days', N'production_days', N'COLUMN';
EXEC sp_rename N'intellidoc.settings.production_summary_skip_bank_holidays', N'production_days_skip_bank_holidays', N'COLUMN';
GO

CREATE FUNCTION intellidoc.is_production_day (@d DATE) RETURNS BIT
AS
BEGIN
    DECLARE @days NVARCHAR(30), @skip BIT;
    SELECT @days = production_days, @skip = production_days_skip_bank_holidays FROM intellidoc.settings WHERE settings_id = 1;
    -- 1 January 1900 was a Monday, so the remainder is 0 for Monday to 6 for Sunday
    DECLARE @name NVARCHAR(3) = CASE DATEDIFF(DAY, '19000101', @d) % 7 WHEN 0 THEN N'Mon' WHEN 1 THEN N'Tue' WHEN 2 THEN N'Wed' WHEN 3 THEN N'Thu' WHEN 4 THEN N'Fri' WHEN 5 THEN N'Sat' ELSE N'Sun' END;
    IF CHARINDEX(N',' + @name + N',', N',' + REPLACE(ISNULL(@days, N''), N' ', N'') + N',') = 0 RETURN 0;
    IF @skip = 1 AND EXISTS (SELECT 1 FROM intellidoc.bank_holiday WHERE holiday_date = @d) RETURN 0;
    RETURN 1;
END;
GO

ALTER FUNCTION intellidoc.next_working_day (@from DATE) RETURNS DATE
AS
BEGIN
    DECLARE @d DATE = DATEADD(DAY, 1, @from), @n INT = 0;
    WHILE @n < 31 AND intellidoc.is_production_day(@d) = 0
        SELECT @d = DATEADD(DAY, 1, @d), @n = @n + 1;
    RETURN @d;
END;
GO

ALTER FUNCTION intellidoc.mailing_date (@at DATETIME2(0), @same_day BIT) RETURNS DATE
AS
BEGIN
    DECLARE @day DATE = CAST((@at AT TIME ZONE 'UTC') AT TIME ZONE 'GMT Standard Time' AS DATE);
    RETURN CASE WHEN @same_day = 1 AND intellidoc.is_production_day(@day) = 1 THEN @day ELSE intellidoc.next_working_day(@day) END;
END;
GO
