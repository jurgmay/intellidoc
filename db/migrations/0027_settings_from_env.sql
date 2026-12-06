/*
  Migration 0027: settings that used to be in the watcher's / API's .env file.

  check_postcodes     was CHECK_POSTCODES: the watcher checks each postcode against the PDF's address block.
  ghostscript_path    was GS_PATH: the Ghostscript program (blank = the default name on the PATH).
  docuware_username   was DOCUWARE_USERNAME: the DocuWare service user.
  docuware_password   was DOCUWARE_PASSWORD: stored encrypted (INTELLIDOC_SECRET_KEY), like the other passwords.
*/
ALTER TABLE intellidoc.settings ADD check_postcodes    BIT           NOT NULL CONSTRAINT df_settings_check_postcodes DEFAULT (0);
ALTER TABLE intellidoc.settings ADD ghostscript_path   NVARCHAR(500) NOT NULL CONSTRAINT df_settings_gs_path DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_username  NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_user DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_password  NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_dw_pass DEFAULT (N'');
GO
