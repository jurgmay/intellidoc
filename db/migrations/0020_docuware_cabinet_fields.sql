/*
  Migration 0020 (plan 3.3, archiving in DocuWare): the field names settings follow the cabinet as it was built.

  The cabinet has Address 1 to 6, Mailpiece ID (batch code and sequence number together), Page Count, Postal Service, Postal Format, Weight Band, Customer, Mailing Date and Metadata (the passthrough
  values), and Document Type and Document Status, which are given fixed text. It has no fields for the archive tags, the batch code or sequence number on their own, the reference or the job, so those
  settings (0019) are removed. The field names are filled in as the cabinet has them.
*/
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_customertag;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_providertag;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_directorytag;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_batchcode;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_sequencenumber;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_reference;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_job;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_addressline1;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_dw_f_passthrough;
GO
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_customer_tag;
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_provider_tag;
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_directory_tag;
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_batch_code;
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_sequence_number;
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_reference;
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_job;
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_address_line1;
ALTER TABLE intellidoc.settings DROP COLUMN docuware_field_passthrough;
ALTER TABLE intellidoc.settings ADD docuware_field_document_type NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_documenttype DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_document_status NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_documentstatus DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_address1 NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_address1 DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_address2 NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_address2 DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_address3 NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_address3 DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_address4 NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_address4 DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_address5 NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_address5 DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_address6 NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_address6 DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_mailpiece_id NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_mailpieceid DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_page_count NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_pagecount DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_postal_service NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_postalservice DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_postal_format NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_postalformat DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_weight_band NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_weightband DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_field_metadata NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_f_metadata DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_document_type_value NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_dtype DEFAULT (N'Mailpiece');
ALTER TABLE intellidoc.settings ADD docuware_document_status_value NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_dstatus DEFAULT (N'Archived');
GO
-- The field names of the cabinet as it is now (its database names are the labels in capitals with underscores). Archiving stays switched off until it is turned on in Settings.
UPDATE intellidoc.settings SET
    docuware_field_document_type = N'DOCUMENT_TYPE',
    docuware_field_document_status = N'DOCUMENT_STATUS',
    docuware_field_recipient_name = N'RECIPIENT_NAME',
    docuware_field_address1 = N'ADDRESS_1',
    docuware_field_address2 = N'ADDRESS_2',
    docuware_field_address3 = N'ADDRESS_3',
    docuware_field_address4 = N'ADDRESS_4',
    docuware_field_address5 = N'ADDRESS_5',
    docuware_field_address6 = N'ADDRESS_6',
    docuware_field_country = N'COUNTRY',
    docuware_field_postcode = N'POSTCODE',
    docuware_field_mailpiece_id = N'MAILPIECE_ID',
    docuware_field_page_count = N'PAGE_COUNT',
    docuware_field_postal_service = N'POSTAL_SERVICE',
    docuware_field_postal_format = N'POSTAL_FORMAT',
    docuware_field_weight_band = N'WEIGHT_BAND',
    docuware_field_customer = N'CUSTOMER',
    docuware_field_mailing_date = N'MAILING_DATE',
    docuware_field_metadata = N'METADATA'
WHERE settings_id = 1;
GO
