/*
  Migration 0022: a postcode can be up to 50 characters.

  Mail to some countries has no postcode, and the XML then carries the country name in the Postcode attribute (for example "UNITED ARAB EMIRATES", 20 characters).
  The column held 12, and a longer value made the import fail.
*/
ALTER TABLE intellidoc.address ALTER COLUMN postcode NVARCHAR(50) NOT NULL;
GO
