/*
  Migration 0019 (plan 3.3, archiving in DocuWare): where the DocuWare cabinet is and which of its index fields each piece of information goes in.

  The sign-in (a DocuWare service user's name and password) is NOT stored here: the watcher, which does the archiving, cannot read the encrypted settings, so it takes them from its environment
  (DOCUWARE_USERNAME, DOCUWARE_PASSWORD). A field whose name is left empty is not sent to DocuWare.
*/
ALTER TABLE intellidoc.settings ADD docuware_enabled BIT NOT NULL CONSTRAINT df_settings_dw_enabled DEFAULT (0);
ALTER TABLE intellidoc.settings ADD docuware_url NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_url DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_cabinet_id NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_cabinet DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_customer NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_customer DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_customer_tag NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_customertag DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_provider_tag NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_providertag DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_directory_tag NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_directorytag DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_batch_code NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_batchcode DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_sequence_number NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_sequencenumber DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_reference NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_reference DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_job NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_job DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_mailing_date NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_mailingdate DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_recipient_name NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_recipientname DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_address_line1 NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_addressline1 DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_postcode NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_postcode DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_country NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_country DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_passthrough NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_passthrough DEFAULT (N'');
GO
