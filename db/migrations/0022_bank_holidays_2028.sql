/*
  Migration 0022: England and Wales bank holidays for 2028 (2026 and 2027 came with migration 0013).

  1 January 2028 is a Saturday, so New Year's Day is taken on Monday 3 January; Christmas Day and Boxing Day are the Monday and Tuesday.
  A day that is already in the table (added on the Settings page, Bank holidays) is left as it is. Check the days against your carriers' collection days.
*/
INSERT INTO intellidoc.bank_holiday (holiday_date, name)
SELECT v.holiday_date, v.name
FROM (VALUES
    (CAST('2028-01-03' AS DATE), N'New Year''s Day (substitute day)'), (CAST('2028-04-14' AS DATE), N'Good Friday'), (CAST('2028-04-17' AS DATE), N'Easter Monday'),
    (CAST('2028-05-01' AS DATE), N'Early May bank holiday'), (CAST('2028-05-29' AS DATE), N'Spring bank holiday'), (CAST('2028-08-28' AS DATE), N'Summer bank holiday'),
    (CAST('2028-12-25' AS DATE), N'Christmas Day'), (CAST('2028-12-26' AS DATE), N'Boxing Day')
) AS v (holiday_date, name)
WHERE NOT EXISTS (SELECT 1 FROM intellidoc.bank_holiday b WHERE b.holiday_date = v.holiday_date);
GO
