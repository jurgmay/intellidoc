/*
  IntelliDoc web application - core schema (ingest -> pack -> mailpiece -> batch)
  Target: Microsoft SQL Server (T-SQL)

  Scope of this first cut
    * Reference / configuration (accounts, brands, stock, envelopes, postal)
    * Ingest of H-POD export v6 (job, source, address, pack, options, passthrough,
      identifiers, inserts)
    * Address matching -> mailpiece, with the one-recipient-per-envelope rule enforced
      by the database itself
    * Batch identity and enclosing route

  NOT in this cut (to follow): pricing/invoicing, run sheets, spoils/returns, stock allocation,
  docketing, archiving, MRDF, reports, users/roles.

  Items marked "CONFIRM" are inferred from the FileMaker DDR and need your sign-off.
*/

CREATE SCHEMA intellidoc;
GO

/* ===========================================================================
   1. SETTINGS (single row)
   =========================================================================== */
CREATE TABLE intellidoc.settings (
    settings_id                         TINYINT       NOT NULL CONSTRAINT pk_settings PRIMARY KEY,
    -- Weight / thickness constants (replace the hard-coded 90gsm = 5.625g in FileMaker)
    a4_sheet_weight_g                   DECIMAL(6, 3) NOT NULL CONSTRAINT df_settings_sheet_wt DEFAULT (5.625),
    a4_sheet_thickness_mm               DECIMAL(5, 3) NOT NULL CONSTRAINT df_settings_sheet_th DEFAULT (0.100),
    -- Machine enclosing (FileMaker: Settings::minimumMailpiecesMachineEnclosing / maxSheetsMachineEnclosing)
    machine_enclosing_min_mailpieces    INT           NOT NULL CONSTRAINT df_settings_mach_min DEFAULT (25),
    machine_enclosing_max_sheets        INT           NOT NULL CONSTRAINT df_settings_mach_sheets DEFAULT (12),
    machine_enclosing_envelope_code     NVARCHAR(20)  NOT NULL CONSTRAINT df_settings_mach_env DEFAULT (N'C5'),
    hand_enclosing_max_sheets           INT           NOT NULL CONSTRAINT df_settings_hand_sheets DEFAULT (125),
    small_batch_limit                   INT           NOT NULL CONSTRAINT df_settings_small_batch DEFAULT (20),   -- a batch of fewer mailpieces than this carries the small batch adjustment (pricing)
    -- XML-first import (the watcher reads these every minute, so a change applies without a restart)
    xml_first_enabled                   BIT           NOT NULL CONSTRAINT df_settings_xml_first DEFAULT (1),   -- import an XML without waiting for its PDF
    pdf_wait_minutes                    INT           NOT NULL CONSTRAINT df_settings_pdf_wait DEFAULT (30),   -- first "PDF missing" alert after this long
    pdf_reminder_minutes                INT           NOT NULL CONSTRAINT df_settings_pdf_remind DEFAULT (30), -- then a reminder this often
    alert_recipients                    NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_alert_to DEFAULT (N''), -- e-mail addresses, comma or semicolon separated
    email_run_sheets                    BIT           NOT NULL CONSTRAINT df_settings_email_rs DEFAULT (0),                    -- e-mail a job's run sheets when its print files are first made
    run_sheet_recipients                NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_rs_to DEFAULT (N''),      -- the first is the To, the rest are Cc (the customer's notification addresses are added to Cc)
    -- PDF composition (the print files). The marks are measured in millimetres from the top left of the trim box, the way FileMaker did it.
    -- The first-time values are placeholders: set them to the press / enclosing machine's real positions on the Settings page.
    auto_compose                        BIT           NOT NULL CONSTRAINT df_settings_auto_compose DEFAULT (0),               -- the watcher makes the print files itself when a job is Received (needs COMPOSE_OUT_DIR)
    max_pages_per_pdf                   INT           NOT NULL CONSTRAINT df_settings_max_pages DEFAULT (10000), -- a print file is closed after the mailpiece that takes it past this
    mark_seq_font_pt                    DECIMAL(6, 3) NOT NULL CONSTRAINT df_settings_seq_font DEFAULT (8),      -- the window sequence number, e.g. 1042/000123 (OCR-B)
    mark_seq_left_mm                    DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_seq_left DEFAULT (20),
    mark_seq_top_mm                     DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_seq_top DEFAULT (40),
    mark_seq_width_mm                   DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_seq_width DEFAULT (45),
    mark_seq_height_mm                  DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_seq_height DEFAULT (4),
    mark_dm_left_mm                     DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_dm_left DEFAULT (20),      -- the window Data Matrix
    mark_dm_top_mm                      DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_dm_top DEFAULT (30),
    mark_dm_width_mm                    DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_dm_width DEFAULT (8),
    mark_dm_height_mm                   DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_dm_height DEFAULT (8),
    mark_dot_x_mm                       DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_dot_x DEFAULT (205.5),     -- the pack start dot (centre); FileMaker's fixed position
    mark_dot_y_mm                       DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_dot_y DEFAULT (269),
    mark_dot_diameter_mm                DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_dot_d DEFAULT (2),
    -- The page the marks are measured on (A4 unless the work changes): the size of blank pages the composer adds, and of the marks preview.
    activity_keep_days                  INT           NOT NULL CONSTRAINT df_settings_act_days DEFAULT (7),     -- finished Activity rows are deleted after this many days (the watcher tidies hourly)
    activity_rows_shown                 INT           NOT NULL CONSTRAINT df_settings_act_rows DEFAULT (30),   -- how many finished tasks the Activity screen lists
    page_width_mm                       DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_page_width DEFAULT (210),
    page_height_mm                      DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_page_height DEFAULT (297),
    -- The address window of the envelope, as it lies over the letter (same units). Only the marks preview draws it; the print files do not use it.
    window_left_mm                      DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_win_left DEFAULT (15),
    window_top_mm                       DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_win_top DEFAULT (25),
    window_width_mm                     DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_win_width DEFAULT (90),
    window_height_mm                    DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_win_height DEFAULT (35),
    -- MRDF page codes (customers that use MRDF): on the front of every sheet, in the same units. Placeholders until set from a printed proof.
    mrdf_dm_left_mm                     DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_mrdf_dm_left DEFAULT (10),
    mrdf_dm_top_mm                      DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_mrdf_dm_top DEFAULT (10),
    mrdf_dm_width_mm                    DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_mrdf_dm_width DEFAULT (8),
    mrdf_dm_height_mm                   DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_mrdf_dm_height DEFAULT (8),
    mrdf_ocr_font_pt                    DECIMAL(6, 3) NOT NULL CONSTRAINT df_settings_mrdf_ocr_font DEFAULT (8.2),
    mrdf_ocr_left_mm                    DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_mrdf_ocr_left DEFAULT (20),
    mrdf_ocr_top_mm                     DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_mrdf_ocr_top DEFAULT (10),
    mrdf_ocr_width_mm                   DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_mrdf_ocr_width DEFAULT (30),
    mrdf_ocr_height_mm                  DECIMAL(7, 3) NOT NULL CONSTRAINT df_settings_mrdf_ocr_height DEFAULT (4),
    mrdf_ocr_rotation_deg               INT           NOT NULL CONSTRAINT df_settings_mrdf_ocr_rot DEFAULT (0),  -- clockwise about the centre of the OCR box: 0, 90, 180 or 270
    -- Network (Settings > Network). Stored for the apps that need them; the password is encrypted by the API (never plain text here).
    network_username                    NVARCHAR(500) NOT NULL CONSTRAINT df_settings_net_user DEFAULT (N''),
    network_password                    NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_net_pass DEFAULT (N''),
    workflow_network_path               NVARCHAR(500) NOT NULL CONSTRAINT df_settings_wf_path DEFAULT (N''),
    workflow_shared_folder              NVARCHAR(500) NOT NULL CONSTRAINT df_settings_wf_share DEFAULT (N''),
    folder_in                           NVARCHAR(500) NOT NULL CONSTRAINT df_settings_f_in DEFAULT (N''),
    folder_out                          NVARCHAR(500) NOT NULL CONSTRAINT df_settings_f_out DEFAULT (N''),
    folder_hold                         NVARCHAR(500) NOT NULL CONSTRAINT df_settings_f_hold DEFAULT (N''),
    folder_print_files                  NVARCHAR(500) NOT NULL CONSTRAINT df_settings_f_print DEFAULT (N''),
    folder_processed                    NVARCHAR(500) NOT NULL CONSTRAINT df_settings_f_proc DEFAULT (N''),
    bluecrest_network_path              NVARCHAR(500) NOT NULL CONSTRAINT df_settings_bc_path DEFAULT (N''),
    bluecrest_input_folder              NVARCHAR(500) NOT NULL CONSTRAINT df_settings_bc_in DEFAULT (N''),
    bluecrest_output_folder             NVARCHAR(500) NOT NULL CONSTRAINT df_settings_bc_out DEFAULT (N''),
    bluecrest_lock_folder               NVARCHAR(500) NOT NULL CONSTRAINT df_settings_bc_lock DEFAULT (N''),
    bluecrest_select_folder             NVARCHAR(500) NOT NULL CONSTRAINT df_settings_bc_sel DEFAULT (N''),
    bluecrest_archive_name              NVARCHAR(500) NOT NULL CONSTRAINT df_settings_bc_arch DEFAULT (N''),
    dockets_folder                      NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dockets DEFAULT (N''),
    dockets_signed_for_folder           NVARCHAR(500) NOT NULL CONSTRAINT df_settings_signed DEFAULT (N''),
    -- Connectivity (Settings > Connectivity). The passwords are encrypted by the API (never plain text here). Nothing reads these yet except the test buttons.
    email_enabled                       BIT           NOT NULL CONSTRAINT df_settings_email_on DEFAULT (0),
    smtp_from_name                      NVARCHAR(500) NOT NULL CONSTRAINT df_settings_smtp_fname DEFAULT (N''),
    smtp_from_address                   NVARCHAR(500) NOT NULL CONSTRAINT df_settings_smtp_faddr DEFAULT (N''),
    smtp_reply_to                       NVARCHAR(500) NOT NULL CONSTRAINT df_settings_smtp_reply DEFAULT (N''),
    smtp_server                         NVARCHAR(500) NOT NULL CONSTRAINT df_settings_smtp_server DEFAULT (N''),
    smtp_port                           INT           NOT NULL CONSTRAINT df_settings_smtp_port DEFAULT (587),
    smtp_username                       NVARCHAR(500) NOT NULL CONSTRAINT df_settings_smtp_user DEFAULT (N''),
    smtp_password                       NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_smtp_pass DEFAULT (N''),
    hpod_endpoint                       NVARCHAR(500) NOT NULL CONSTRAINT df_settings_hpod_end DEFAULT (N''),
    hpod_instance                       NVARCHAR(500) NOT NULL CONSTRAINT df_settings_hpod_inst DEFAULT (N''),
    hpod_account_code                   NVARCHAR(500) NOT NULL CONSTRAINT df_settings_hpod_acct DEFAULT (N''),
    hpod_username                       NVARCHAR(500) NOT NULL CONSTRAINT df_settings_hpod_user DEFAULT (N''),
    hpod_password                       NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_hpod_pass DEFAULT (N''),
    CONSTRAINT ck_settings_smtp_port CHECK (smtp_port BETWEEN 1 AND 65535),
    CONSTRAINT ck_settings_single_row CHECK (settings_id = 1),
    CONSTRAINT ck_settings_mrdf_rot CHECK (mrdf_ocr_rotation_deg IN (0, 90, 180, 270)),
    CONSTRAINT ck_settings_mrdf CHECK (mrdf_dm_width_mm > 0 AND mrdf_dm_height_mm > 0 AND mrdf_ocr_font_pt > 0 AND mrdf_ocr_width_mm > 0 AND mrdf_ocr_height_mm > 0
        AND mrdf_dm_left_mm >= 0 AND mrdf_dm_top_mm >= 0 AND mrdf_ocr_left_mm >= 0 AND mrdf_ocr_top_mm >= 0),
    CONSTRAINT ck_settings_marks CHECK (max_pages_per_pdf >= 2 AND mark_seq_font_pt > 0 AND mark_seq_width_mm > 0 AND mark_seq_height_mm > 0
        AND mark_dm_width_mm > 0 AND mark_dm_height_mm > 0 AND mark_dot_diameter_mm > 0
        AND mark_seq_left_mm >= 0 AND mark_seq_top_mm >= 0 AND mark_dm_left_mm >= 0 AND mark_dm_top_mm >= 0 AND mark_dot_x_mm >= 0 AND mark_dot_y_mm >= 0
        AND page_width_mm > 0 AND page_height_mm > 0 AND window_width_mm > 0 AND window_height_mm > 0 AND window_left_mm >= 0 AND window_top_mm >= 0),
    CONSTRAINT ck_settings_positive CHECK (a4_sheet_weight_g > 0 AND a4_sheet_thickness_mm > 0 AND machine_enclosing_min_mailpieces >= 0
        AND machine_enclosing_max_sheets > 0 AND hand_enclosing_max_sheets > 0 AND small_batch_limit >= 0 AND pdf_wait_minutes >= 1 AND pdf_reminder_minutes >= 1
        AND activity_keep_days BETWEEN 1 AND 365 AND activity_rows_shown BETWEEN 10 AND 500)
);
GO

/* Every change made to settings from the web app: who, when, what it was and what it became. */
CREATE TABLE intellidoc.settings_audit (
    audit_id     BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_settings_audit PRIMARY KEY,
    changed_at   DATETIME2(0)   NOT NULL CONSTRAINT df_settings_audit_at DEFAULT (SYSUTCDATETIME()),
    changed_by   NVARCHAR(200)  NOT NULL,
    setting_name NVARCHAR(100)  NOT NULL,
    old_value    NVARCHAR(1000) NULL,
    new_value    NVARCHAR(1000) NULL
);
GO

/* ===========================================================================
   2. PAPER, ENVELOPE SIZES, POSTAL
   =========================================================================== */
CREATE TABLE intellidoc.paper (
    paper_id        INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_paper PRIMARY KEY,
    name            NVARCHAR(100)      NOT NULL,  -- as received, e.g. 'A4 White'
    batch_name      NVARCHAR(100)      NOT NULL,  -- normalised for batching: 'A4 Plain' and 'A4 White' -> 'A4 WHITE'
    paper_code      NVARCHAR(50)       NULL,
    CONSTRAINT uq_paper_name UNIQUE (name)
);
GO

CREATE TABLE intellidoc.envelope_size (
    envelope_size_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_envelope_size PRIMARY KEY,
    code             NVARCHAR(20)       NOT NULL,  -- 'C5', 'C4', ...
    description      NVARCHAR(100)      NOT NULL,
    width_mm         DECIMAL(7, 2)      NULL,
    height_mm        DECIMAL(7, 2)      NULL,
    CONSTRAINT uq_envelope_size_code UNIQUE (code)
);
GO

CREATE TABLE intellidoc.postal_provider (
    postal_provider_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_postal_provider PRIMARY KEY,
    name               NVARCHAR(100)      NOT NULL,
    CONSTRAINT uq_postal_provider_name UNIQUE (name)
);
GO

CREATE TABLE intellidoc.postal_format (
    postal_format_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_postal_format PRIMARY KEY,
    name             NVARCHAR(50)       NOT NULL,  -- Letter, Large Letter, Small Parcel, Medium Parcel
    rank_order       TINYINT            NOT NULL,  -- smallest = 1; used to step up when limits are exceeded
    max_weight_g     INT                NOT NULL,
    max_thickness_mm DECIMAL(6, 2)      NULL,      -- FileMaker PostalFormats.maxDepth
    max_length_mm    DECIMAL(7, 2)      NOT NULL,  -- Royal Mail length: the longer side of the mailpiece, whichever way round it is held
    max_width_mm     DECIMAL(7, 2)      NOT NULL,  -- Royal Mail width: the shorter side; never more than max_length_mm
    max_sheets       INT                NULL,      -- FileMaker proxy limits: Letter 16, Large Letter 125
    CONSTRAINT uq_postal_format_name UNIQUE (name),
    CONSTRAINT uq_postal_format_rank UNIQUE (rank_order),
    CONSTRAINT ck_postal_format_size CHECK (max_length_mm > 0 AND max_width_mm > 0 AND max_width_mm <= max_length_mm)
);
GO

CREATE TABLE intellidoc.postal_service (
    postal_service_id  INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_postal_service PRIMARY KEY,
    postal_provider_id INT                NOT NULL CONSTRAINT fk_postal_service_provider REFERENCES intellidoc.postal_provider (postal_provider_id),
    postal_format_id   INT                NOT NULL CONSTRAINT fk_postal_service_format REFERENCES intellidoc.postal_format (postal_format_id),
    name               NVARCHAR(100)      NOT NULL,  -- e.g. '2nd Class', 'Signed For 1st Class'
    service_code       NVARCHAR(50)       NULL,
    is_signed_for      BIT                NOT NULL CONSTRAINT df_postal_service_signed DEFAULT (0),
    is_tracked         BIT                NOT NULL CONSTRAINT df_postal_service_tracked DEFAULT (0),
    is_recorded        BIT                NOT NULL CONSTRAINT df_postal_service_recorded DEFAULT (0),
    CONSTRAINT uq_postal_service UNIQUE (postal_provider_id, postal_format_id, name)
);
GO

-- One row per weight band of a service (FileMaker PostalServices rows). Prices belong to the pricing module.
CREATE TABLE intellidoc.postal_rate (
    postal_rate_id    INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_postal_rate PRIMARY KEY,
    postal_service_id INT                NOT NULL CONSTRAINT fk_postal_rate_service REFERENCES intellidoc.postal_service (postal_service_id),
    min_weight_g      INT                NOT NULL,
    max_weight_g      INT                NOT NULL,
    valid_from        DATE               NOT NULL,
    valid_to          DATE               NULL,
    cost              DECIMAL(10, 4)     NULL,
    sell_price        DECIMAL(10, 4)     NULL,
    CONSTRAINT ck_postal_rate_band CHECK (max_weight_g >= min_weight_g),
    CONSTRAINT uq_postal_rate UNIQUE (postal_service_id, min_weight_g, max_weight_g, valid_from)
);
GO

/* Changes made from the web app to customers (and, later, other records): one readable line each. */
CREATE TABLE intellidoc.audit_log (
    audit_id    BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_audit_log PRIMARY KEY,
    changed_at  DATETIME2(0)   NOT NULL CONSTRAINT df_audit_log_at DEFAULT (SYSUTCDATETIME()),
    changed_by  NVARCHAR(200)  NOT NULL,
    entity      NVARCHAR(50)   NOT NULL,   -- 'customer'
    entity_id   BIGINT         NOT NULL,   -- e.g. the customer's account_id
    summary     NVARCHAR(1000) NOT NULL
);
GO
CREATE INDEX ix_audit_log_entity ON intellidoc.audit_log (entity, entity_id, audit_id);
GO

/* ===========================================================================
   3. ACCOUNTS, BRANDS, STOCK
   =========================================================================== */
CREATE TABLE intellidoc.passthrough_key (
    passthrough_key_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_passthrough_key PRIMARY KEY,
    name               NVARCHAR(100)      NOT NULL,
    CONSTRAINT uq_passthrough_key_name UNIQUE (name)
);
GO

CREATE TABLE intellidoc.identifier_type (
    identifier_type_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_identifier_type PRIMARY KEY,
    name               NVARCHAR(200)      NOT NULL,  -- XML ExtractionZone, e.g. 'MPAN'
    CONSTRAINT uq_identifier_type_name UNIQUE (name)
);
GO

-- FileMaker 'Customers': both submitting accounts (match XML OwnerAccount) and the customers that hold the settings.
-- Accounts form ONE tree through parent_account_id. An account either holds its own settings (inherits_settings = 0, a 'customer')
-- or reads them from its parent (inherits_settings = 1); intellidoc.v_account_owner gives the account that holds the settings for each account.
CREATE TABLE intellidoc.account (
    account_id                  INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_account PRIMARY KEY,
    account_code               NVARCHAR(100)      NOT NULL,
    name                       NVARCHAR(200)      NOT NULL,
    parent_account_id          INT                NULL CONSTRAINT fk_account_parent REFERENCES intellidoc.account (account_id),
    inherits_settings          BIT                NOT NULL CONSTRAINT df_account_inherits DEFAULT (0), -- 1 = settings come from the parent (resolved up the tree)
    -- Where this account's envelope list comes from (only for accounts that hold their own settings; an inheriting account follows its parent):
    --   OWN = its own rows only, INHERIT = the parent's effective list, EXTEND = the parent's effective list plus its own rows. See intellidoc.v_account_envelope_source.
    envelopes_mode             NVARCHAR(10)       NOT NULL CONSTRAINT df_account_envmode DEFAULT (N'OWN'),
    -- The same choice for the other settings groups. brands = the brand list; matching = address matching on/off, batching key and matching rules;
    -- sequence = pack sequence key and rules; emails = notification addresses. For the single values (the on/off, the keys) INHERIT takes the
    -- parent's; OWN and EXTEND keep this account's own. Lists add up under EXTEND.
    brands_mode                NVARCHAR(10)       NOT NULL CONSTRAINT df_account_brandsmode DEFAULT (N'OWN'),
    matching_mode              NVARCHAR(10)       NOT NULL CONSTRAINT df_account_matchmode DEFAULT (N'OWN'),
    sequence_mode              NVARCHAR(10)       NOT NULL CONSTRAINT df_account_seqmode DEFAULT (N'OWN'),
    emails_mode                NVARCHAR(10)       NOT NULL CONSTRAINT df_account_emailsmode DEFAULT (N'OWN'),
    -- Which costing model prices this account's mail: its own (OWN) or the nearest ancestor's (INHERIT). No EXTEND: a price list is not merged.
    costing_mode               NVARCHAR(10)       NOT NULL CONSTRAINT df_account_costingmode DEFAULT (N'OWN'),
    -- Where this account's inserts (leaflets, reply envelopes, brochures: stock_item rows with is_insert = 1) come from: OWN, INHERIT (the parent's effective list) or EXTEND (both).
    inserts_mode               NVARCHAR(10)       NOT NULL CONSTRAINT df_account_insmode DEFAULT (N'OWN'),
    -- The account that is invoiced for this account's mail and whose job number is printed on the run sheet. Must be this account or an
    -- ancestor (checked by the API and the import). NULL = the account that holds the settings. See intellidoc.v_account_invoicing.
    invoicing_account_id       INT                NULL CONSTRAINT fk_account_invoicing REFERENCES intellidoc.account (account_id),
    -- Flags (read from the settings owner at ingest)
    is_address_matching        BIT                NOT NULL CONSTRAINT df_account_match DEFAULT (0),
    is_archive_mailpieces      BIT                NOT NULL CONSTRAINT df_account_archive DEFAULT (0),
    is_create_output_files     BIT                NOT NULL CONSTRAINT df_account_output DEFAULT (0),
    is_sso                     BIT                NOT NULL CONSTRAINT df_account_sso DEFAULT (0),
    is_same_day_service        BIT                NOT NULL CONSTRAINT df_account_sameday DEFAULT (0),
    is_use_mrdf                BIT                NOT NULL CONSTRAINT df_account_mrdf DEFAULT (0),
    is_testing                 BIT                NOT NULL CONSTRAINT df_account_testing DEFAULT (0),
    is_deleted                 BIT                NOT NULL CONSTRAINT df_account_deleted DEFAULT (0),
    -- How the PDF is composed for print (see ingest/src/costing/colour.ts); pricing bills the composed pages. Held by accounts that hold their own settings.
    colour_mode                NVARCHAR(25)       NOT NULL CONSTRAINT df_account_colour DEFAULT (N'ORIGINAL'),
    mis_job_number             NVARCHAR(50)       NULL,
    -- The next job number, set in advance. On pending_job_number_from (the 1st of a month) it replaces mis_job_number and is cleared.
    pending_mis_job_number     NVARCHAR(50)       NULL,
    pending_job_number_from    DATE               NULL,
    -- Day of the month (1-28) on which a pending job number takes over. Most customers use 1; one invoices mid-month and uses 21.
    job_number_rollover_day    TINYINT            NOT NULL CONSTRAINT df_account_rollday DEFAULT (1),
    return_address             NVARCHAR(500)      NULL,
    -- Written into the PDF keywords when is_archive_mailpieces is on: archiving_customer / archiving_provider / archiving_directory (the archive system's tags)
    archive_customer_tag       NVARCHAR(100)      NULL,
    archive_provider_tag       NVARCHAR(100)      NULL,
    archive_directory_tag      NVARCHAR(100)      NULL,
    -- The logo bitmaps the inserter prints, written into the MRDF (LogoBitmapSelect1/2, 8 characters)
    logo1                      NVARCHAR(8)        NULL,
    logo2                      NVARCHAR(8)        NULL,
    -- Passthrough keys that drive sequencing and batching (replace packSequenceJSON / batchingJSON)
    pack_sequence_key_id       INT                NULL CONSTRAINT fk_account_seqkey REFERENCES intellidoc.passthrough_key (passthrough_key_id),
    batching_key_id            INT                NULL CONSTRAINT fk_account_batchkey REFERENCES intellidoc.passthrough_key (passthrough_key_id),
    created_at                 DATETIME2(0)       NOT NULL CONSTRAINT df_account_created DEFAULT (SYSUTCDATETIME()),
    legacy_id                  UNIQUEIDENTIFIER   NULL,   -- FileMaker Customers.id (reference import only)
    CONSTRAINT uq_account_code UNIQUE (account_code),
    CONSTRAINT ck_account_colour CHECK (colour_mode IN (N'ORIGINAL', N'FIRST_PACK_PAGE', N'FIRST_MAILPIECE_PAGE', N'ALL_MONO')),
    CONSTRAINT ck_account_inherits CHECK (inherits_settings = 0 OR parent_account_id IS NOT NULL),
    CONSTRAINT ck_account_envmode CHECK (envelopes_mode IN (N'OWN', N'INHERIT', N'EXTEND') AND (envelopes_mode = N'OWN' OR parent_account_id IS NOT NULL)),
    CONSTRAINT ck_account_modes CHECK (brands_mode IN (N'OWN', N'INHERIT', N'EXTEND') AND matching_mode IN (N'OWN', N'INHERIT', N'EXTEND') AND sequence_mode IN (N'OWN', N'INHERIT', N'EXTEND') AND emails_mode IN (N'OWN', N'INHERIT', N'EXTEND')
        AND (parent_account_id IS NOT NULL OR (brands_mode = N'OWN' AND matching_mode = N'OWN' AND sequence_mode = N'OWN' AND emails_mode = N'OWN'))),
    CONSTRAINT ck_account_insmode CHECK (inserts_mode IN (N'OWN', N'INHERIT', N'EXTEND') AND (inserts_mode = N'OWN' OR parent_account_id IS NOT NULL)),
    CONSTRAINT ck_account_costing CHECK (costing_mode IN (N'OWN', N'INHERIT') AND (costing_mode = N'OWN' OR parent_account_id IS NOT NULL)),
    CONSTRAINT ck_account_rollday CHECK (job_number_rollover_day BETWEEN 1 AND 28),
    CONSTRAINT ck_account_pending CHECK ((pending_mis_job_number IS NULL AND pending_job_number_from IS NULL) OR (pending_mis_job_number IS NOT NULL AND pending_job_number_from IS NOT NULL))
);
GO
CREATE UNIQUE INDEX ux_account_legacy ON intellidoc.account (legacy_id) WHERE legacy_id IS NOT NULL;
GO

-- For every account, the account that holds its settings: itself, or the nearest ancestor that does not inherit.
-- (The API refuses any parent change that would make a loop; a loop would stop this view at the recursion limit.)
CREATE VIEW intellidoc.v_account_owner AS
WITH up AS (
    SELECT account_id, account_id AS node_id, inherits_settings AS inherits, parent_account_id AS next_id FROM intellidoc.account
    UNION ALL
    SELECT up.account_id, p.account_id, p.inherits_settings, p.parent_account_id
    FROM up INNER JOIN intellidoc.account AS p ON p.account_id = up.next_id WHERE up.inherits = 1)
SELECT account_id, node_id AS owner_account_id FROM up WHERE inherits = 0;
GO

-- For every account and settings group (envelopes, brands, matching, sequence, emails, costing, inserts), the accounts whose rows make up its effective settings, nearest first
-- (depth 0 = the account itself). An inheriting account passes straight through to its parent. Otherwise OWN stops here, INHERIT contributes nothing and
-- goes up, EXTEND contributes and goes up. The single values of a group (address matching, the keys) come from the nearest source.
CREATE VIEW intellidoc.v_account_setting_source AS
WITH node AS (
    SELECT a.account_id, a.parent_account_id, g.setting,
           CASE WHEN a.inherits_settings = 0 AND m.setting_mode <> N'INHERIT' THEN 1 ELSE 0 END AS adds_self,
           CASE WHEN a.inherits_settings = 1 OR m.setting_mode <> N'OWN' THEN 1 ELSE 0 END AS goes_up
    FROM intellidoc.account AS a
    CROSS JOIN (VALUES (N'envelopes'), (N'brands'), (N'matching'), (N'sequence'), (N'emails'), (N'costing'), (N'inserts')) AS g(setting)
    CROSS APPLY (SELECT CASE g.setting WHEN N'envelopes' THEN a.envelopes_mode WHEN N'brands' THEN a.brands_mode WHEN N'matching' THEN a.matching_mode
                                       WHEN N'sequence' THEN a.sequence_mode WHEN N'costing' THEN a.costing_mode WHEN N'inserts' THEN a.inserts_mode ELSE a.emails_mode END AS setting_mode) AS m),
walk AS (
    SELECT account_id AS origin, account_id AS node_id, parent_account_id AS next_id, setting, 0 AS depth, adds_self, goes_up FROM node
    UNION ALL
    SELECT w.origin, n.account_id, n.parent_account_id, w.setting, w.depth + 1, n.adds_self, n.goes_up
    FROM walk AS w INNER JOIN node AS n ON n.account_id = w.next_id AND n.setting = w.setting WHERE w.goes_up = 1)
SELECT origin AS account_id, setting, node_id AS source_account_id, depth FROM walk WHERE adds_self = 1;
GO

-- The envelope list's sources (kept under its old name).
CREATE VIEW intellidoc.v_account_envelope_source AS
SELECT account_id, source_account_id, depth FROM intellidoc.v_account_setting_source WHERE setting = N'envelopes';
GO

-- For every account, the account that is invoiced for its mail (its own choice, else the account that holds the settings).
CREATE VIEW intellidoc.v_account_invoicing AS
SELECT a.account_id, COALESCE(a.invoicing_account_id, o.owner_account_id) AS invoicing_account_id
FROM intellidoc.account AS a INNER JOIN intellidoc.v_account_owner AS o ON o.account_id = a.account_id;
GO

CREATE TABLE intellidoc.account_notification_email (
    account_id INT           NOT NULL CONSTRAINT fk_ane_account REFERENCES intellidoc.account (account_id),
    email      NVARCHAR(320) NOT NULL,
    CONSTRAINT pk_account_notification_email PRIMARY KEY (account_id, email)
);
GO

CREATE TABLE intellidoc.brand (
    brand_id   INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_brand PRIMARY KEY,
    account_id INT                NOT NULL CONSTRAINT fk_brand_account REFERENCES intellidoc.account (account_id),
    name       NVARCHAR(200)      NOT NULL,
    legacy_id  UNIQUEIDENTIFIER   NULL,
    CONSTRAINT uq_brand UNIQUE (account_id, name)
);
GO
CREATE UNIQUE INDEX ux_brand_legacy ON intellidoc.brand (legacy_id) WHERE legacy_id IS NOT NULL;
GO

-- Address-matching rules (FileMaker 'Address Match Rules'; replaces addressMatchJSON).
-- is_include = 1: the pack's passthrough value for this key is added to the match key.
-- is_include = 0: a pack with this key/value is EXCLUDED from matching and always gets its own envelope.
CREATE TABLE intellidoc.address_match_rule (
    address_match_rule_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_address_match_rule PRIMARY KEY,
    account_id            INT                NOT NULL CONSTRAINT fk_amr_account REFERENCES intellidoc.account (account_id),
    sequence_no           INT                NOT NULL,
    is_include            BIT                NOT NULL,
    passthrough_key_id    INT                NOT NULL CONSTRAINT fk_amr_key REFERENCES intellidoc.passthrough_key (passthrough_key_id),
    passthrough_value     NVARCHAR(400)      NULL,   -- required for exclude rules, NULL for include rules
    CONSTRAINT ck_amr_exclude_has_value CHECK (is_include = 1 OR passthrough_value IS NOT NULL)
);
GO

-- Order of packs inside a merged envelope (FileMaker 'PackSequenceRules'; replaces packSequenceJSON). CONFIRM mapping.
CREATE TABLE intellidoc.pack_sequence_rule (
    account_id        INT           NOT NULL CONSTRAINT fk_psr_account REFERENCES intellidoc.account (account_id),
    passthrough_value NVARCHAR(400) NOT NULL,   -- value of account.pack_sequence_key_id, e.g. 'Arrears'
    sequence_number   INT           NOT NULL,
    CONSTRAINT pk_pack_sequence_rule PRIMARY KEY (account_id, passthrough_value)
);
GO

-- Addressee texts that must never be merged because they do not identify one person: always their own envelope.
-- (Confirmed: anonymous addressees never merge. Global list; review the seed values at the bottom of this file.)
CREATE TABLE intellidoc.anonymous_addressee (
    normalised_text NVARCHAR(200) NOT NULL CONSTRAINT pk_anonymous_addressee PRIMARY KEY  -- upper case, punctuation stripped
);
GO

-- The sizes an insert can be shown as (A4, A3, DL, ...). A list kept in Settings. The width and height (mm, optional) fill in the insert's own
-- width and height when the size is chosen for it.
CREATE TABLE intellidoc.insert_size (
    insert_size_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_insert_size PRIMARY KEY,
    name           NVARCHAR(30)       NOT NULL CONSTRAINT uq_insert_size_name UNIQUE,
    width_mm       DECIMAL(7, 2)      NULL CONSTRAINT ck_insert_size_w CHECK (width_mm > 0),
    height_mm      DECIMAL(7, 2)      NULL CONSTRAINT ck_insert_size_h CHECK (height_mm > 0)
);
GO

CREATE TABLE intellidoc.stock_item (
    stock_item_id        INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_stock_item PRIMARY KEY,
    parent_stock_item_id INT                NULL CONSTRAINT fk_stock_parent REFERENCES intellidoc.stock_item (stock_item_id), -- linked items
    account_id           INT                NULL CONSTRAINT fk_stock_account REFERENCES intellidoc.account (account_id),
    brand_id             INT                NULL CONSTRAINT fk_stock_brand REFERENCES intellidoc.brand (brand_id),
    stock_code           NVARCHAR(50)       NULL,   -- NULL until the warehouse code is assigned; unique when present
    stock_type           NVARCHAR(50)       NULL,   -- 'Outer Envelope', 'Booklet', 'Leaflet', ...
    reference            NVARCHAR(200)      NULL,
    product_code         NVARCHAR(50)       NULL,
    max_sheets           INT                NULL,   -- most A4 90gsm sheets the envelope takes
    capacity_mm          DECIMAL(6, 2)      NULL,   -- envelope capacity (thickness) in mm
    legacy_id            UNIQUEIDENTIFIER   NULL,
    description          NVARCHAR(300)      NOT NULL,
    is_envelope          BIT                NOT NULL CONSTRAINT df_stock_env DEFAULT (0),
    is_insert            BIT                NOT NULL CONSTRAINT df_stock_ins DEFAULT (0),
    envelope_size_id     INT                NULL CONSTRAINT fk_stock_envsize REFERENCES intellidoc.envelope_size (envelope_size_id),
    weight_g             DECIMAL(8, 2)      NOT NULL CONSTRAINT df_stock_wt DEFAULT (0),
    thickness_mm         DECIMAL(6, 2)      NOT NULL CONSTRAINT df_stock_th DEFAULT (0),
    width_mm             DECIMAL(7, 2)      NULL,
    height_mm            DECIMAL(7, 2)      NULL,
    window_width_mm      DECIMAL(7, 2)      NULL,
    window_height_mm     DECIMAL(7, 2)      NULL,
    -- Inserts only (is_insert = 1): the size it is shown as, its H-POD id, whether the customer is charged for it, and what it costs and sells for (margin = sell - cost).
    insert_size_id       INT                NULL CONSTRAINT fk_stock_insize REFERENCES intellidoc.insert_size (insert_size_id),
    hpod_guid            UNIQUEIDENTIFIER   NULL,
    is_chargeable        BIT                NOT NULL CONSTRAINT df_stock_chargeable DEFAULT (0),
    cost_price           DECIMAL(10, 4)     NULL,
    sell_price           DECIMAL(10, 4)     NULL,
    is_stock_managed     BIT                NOT NULL CONSTRAINT df_stock_managed DEFAULT (0),
    is_active            BIT                NOT NULL CONSTRAINT df_stock_active DEFAULT (1),
    -- 'WH' codes are warehouse-managed stock; other codes are provisional until stock management assigns one
    is_warehouse_code    AS (CAST(CASE WHEN stock_code LIKE N'WH%' THEN 1 ELSE 0 END AS BIT)) PERSISTED
);
GO
CREATE UNIQUE INDEX uq_stock_code ON intellidoc.stock_item (stock_code) WHERE stock_code IS NOT NULL;
CREATE UNIQUE INDEX ux_stock_legacy ON intellidoc.stock_item (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX ux_stock_hpod ON intellidoc.stock_item (hpod_guid) WHERE hpod_guid IS NOT NULL;
GO

-- Customer envelope configuration (FileMaker 'Envelopes', replaces envelopesJSON).
-- Lookup: account + brand + delivery band + postal rate (which fixes format, service and weight band) -> outer envelope.
CREATE TABLE intellidoc.account_envelope (
    account_envelope_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_account_envelope PRIMARY KEY,
    account_id          INT                NOT NULL CONSTRAINT fk_ae_account REFERENCES intellidoc.account (account_id),
    brand_id            INT                NULL CONSTRAINT fk_ae_brand REFERENCES intellidoc.brand (brand_id),
    delivery_band       NVARCHAR(50)       NOT NULL,   -- customer-facing service, e.g. '1st Class'
    postal_rate_id      INT                NOT NULL CONSTRAINT fk_ae_rate REFERENCES intellidoc.postal_rate (postal_rate_id),
    outer_stock_item_id INT                NOT NULL CONSTRAINT fk_ae_stock REFERENCES intellidoc.stock_item (stock_item_id),
    external_name       NVARCHAR(200)      NULL,
    reference           NVARCHAR(100)      NULL,
    is_oversticker      BIT                NOT NULL CONSTRAINT df_ae_overs DEFAULT (0),
    is_deleted          BIT                NOT NULL CONSTRAINT df_ae_deleted DEFAULT (0),
    legacy_id           UNIQUEIDENTIFIER   NULL
);
GO
CREATE UNIQUE INDEX ux_account_envelope_legacy ON intellidoc.account_envelope (legacy_id) WHERE legacy_id IS NOT NULL;
GO
CREATE UNIQUE INDEX ux_account_envelope_lookup
    ON intellidoc.account_envelope (account_id, brand_id, delivery_band, postal_rate_id, reference)
    WHERE is_deleted = 0;
GO

/* ===========================================================================
   4. INGEST: JOB, SOURCE, ADDRESS, OPTIONS
   =========================================================================== */
CREATE TABLE intellidoc.job (
    job_id        BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_job PRIMARY KEY,
    account_id    INT                   NOT NULL CONSTRAINT fk_job_account REFERENCES intellidoc.account (account_id), -- the root of the account tree (the batching boundary)
    base_name     NVARCHAR(260)         NOT NULL,   -- shared file stem of the .xml / .pdf pair
    xml_file_name NVARCHAR(260)         NOT NULL,
    pdf_file_name NVARCHAR(260)         NOT NULL,
    export_date   DATETIME2(0)          NOT NULL,   -- ingest time (FileMaker stamps this in the XSLT)
    status        NVARCHAR(30)          NOT NULL CONSTRAINT df_job_status DEFAULT (N'Received'),
    pack_count    INT                   NULL,
    page_count    INT                   NULL,
    -- XML-first import: the job is saved from the XML alone with status 'Awaiting PDF'. When the PDF arrives it is checked against the
    -- pack page ranges and the status becomes 'Received' (or 'PDF Rejected' with pdf_error). An overdue PDF triggers an e-mail alert.
    pdf_received_at   DATETIME2(0)  NULL,
    pdf_last_alert_at DATETIME2(0)  NULL,
    pdf_alert_count   INT           NOT NULL CONSTRAINT df_job_alerts DEFAULT (0),
    pdf_error         NVARCHAR(2000) NULL,
    run_sheets_emailed_at DATETIME2(0) NULL,  -- when the run sheets were e-mailed to production (automatically once, or by the Resend button)
    CONSTRAINT uq_job_base UNIQUE (account_id, base_name),
    CONSTRAINT ck_job_status CHECK (status IN (N'Received', N'Awaiting PDF', N'PDF Rejected'))
);
GO
CREATE INDEX ix_job_awaiting_pdf ON intellidoc.job (status) WHERE status = N'Awaiting PDF';
GO

CREATE TABLE intellidoc.source (
    source_id     BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_source PRIMARY KEY,
    source_guid   UNIQUEIDENTIFIER      NOT NULL,
    owner_account NVARCHAR(100)         NOT NULL,
    owner_user    NVARCHAR(300)         NOT NULL,
    CONSTRAINT uq_source_guid UNIQUE (source_guid)
);
GO

/* One row per distinct printed addressee + address (FileMaker normalisation: upper case, spaces,
   hyphens, dots, commas and apostrophes removed, '&' = 'AND'). The addressee line(s) are INCLUDED,
   so two different people at one address never share an address row. */
CREATE TABLE intellidoc.address (
    address_id   BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_address PRIMARY KEY,
    address_hash CHAR(64)              NOT NULL,   -- SHA-256 of normalised lines (excluding the trailing postcode line)
    postcode     NVARCHAR(12)          NOT NULL,
    country_code NCHAR(2)              NULL,
    first_used   DATETIME2(0)          NOT NULL CONSTRAINT df_address_first DEFAULT (SYSUTCDATETIME()),
    last_used    DATETIME2(0)          NOT NULL CONSTRAINT df_address_last DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT uq_address_hash UNIQUE (address_hash)
);
GO

CREATE TABLE intellidoc.address_line (
    address_id BIGINT        NOT NULL CONSTRAINT fk_address_line_address REFERENCES intellidoc.address (address_id),
    line_no    TINYINT       NOT NULL,
    text       NVARCHAR(200) NOT NULL,
    CONSTRAINT pk_address_line PRIMARY KEY (address_id, line_no)
);
GO

-- Distinct combinations of print/delivery options seen in the XML (3 in the Fexco sample).
CREATE TABLE intellidoc.option_set (
    option_set_id    INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_option_set PRIMARY KEY,
    colour           NVARCHAR(30)       NOT NULL,
    delivery_method  NVARCHAR(50)       NOT NULL,   -- '1st Class' / '2nd Class' (customer's requested service)
    delivery_band    NVARCHAR(100)      NOT NULL,   -- 'Letter (Up to 100g)' as requested
    envelope_value   NVARCHAR(200)      NOT NULL,   -- as requested; advisory only - the envelope is derived
    envelope_code    NVARCHAR(50)       NULL,
    is_duplex        BIT                NOT NULL,
    paper_id         INT                NOT NULL CONSTRAINT fk_option_set_paper REFERENCES intellidoc.paper (paper_id),
    CONSTRAINT uq_option_set UNIQUE (colour, delivery_method, delivery_band, envelope_value, envelope_code, is_duplex, paper_id)
);
GO

CREATE TABLE intellidoc.passthrough_value (
    passthrough_value_id BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_passthrough_value PRIMARY KEY,
    value                NVARCHAR(400)         NOT NULL,
    CONSTRAINT uq_passthrough_value UNIQUE (value)
);
GO

/* ===========================================================================
   5. BATCH AND MAILPIECE
   =========================================================================== */
/* A batch = all mailpieces in ONE job that share the same production identity.
   Batches are never combined across different envelopes, brands etc. to reach the machine threshold. */
/* One global running number for batch codes (FileMaker: Settings::batchCode). Start it at FileMaker's current value:
   ALTER SEQUENCE intellidoc.batch_code_seq RESTART WITH <next number>; */
CREATE SEQUENCE intellidoc.batch_code_seq AS BIGINT START WITH 1 INCREMENT BY 1 NO CYCLE NO CACHE;  -- NO CACHE: no gaps after a server restart
GO
CREATE TABLE intellidoc.batch (
    batch_id                BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_batch PRIMARY KEY,
    job_id                  BIGINT                NOT NULL CONSTRAINT fk_batch_job REFERENCES intellidoc.job (job_id),
    account_id              INT                   NOT NULL CONSTRAINT fk_batch_account REFERENCES intellidoc.account (account_id),
    brand_id                INT                   NULL CONSTRAINT fk_batch_brand REFERENCES intellidoc.brand (brand_id),
    invoicing_account_id    INT                   NOT NULL CONSTRAINT fk_batch_invoicing REFERENCES intellidoc.account (account_id), -- part of the batch key: one run sheet, one job number
    outer_stock_item_id     INT                   NOT NULL CONSTRAINT fk_batch_envelope REFERENCES intellidoc.stock_item (stock_item_id),
    postal_service_id       INT                   NOT NULL CONSTRAINT fk_batch_service REFERENCES intellidoc.postal_service (postal_service_id),
    postal_format_id        INT                   NOT NULL CONSTRAINT fk_batch_format REFERENCES intellidoc.postal_format (postal_format_id),
    paper_id                INT                   NOT NULL CONSTRAINT fk_batch_paper REFERENCES intellidoc.paper (paper_id),
    batching_value          NVARCHAR(400)         NOT NULL CONSTRAINT df_batch_bval DEFAULT (N''), -- customer match key, e.g. tenant / property id
    enclosing_route         NVARCHAR(20)          NOT NULL,   -- RECEPTION | MACHINE_CANDIDATE | HAND  (part of the key)
    insert_set_hash         CHAR(64)              NOT NULL,   -- SHA-256 of the SORTED stock item ids ('NO INSERTS' when empty)
    batch_key               CHAR(64)              NOT NULL,   -- SHA-256 of all of the above, canonical form
    fulfilment_department   NVARCHAR(30)          NOT NULL,   -- Reception | Machine enclosing | Hand enclosing (set after counting)
    mailpiece_count         INT                   NOT NULL CONSTRAINT df_batch_count DEFAULT (0),
    batch_code              BIGINT                NOT NULL CONSTRAINT df_batch_code DEFAULT (NEXT VALUE FOR intellidoc.batch_code_seq), -- print file / run sheet name
    current_status          NVARCHAR(30)          NOT NULL CONSTRAINT df_batch_status DEFAULT (N'Created'),
    created_at              DATETIME2(0)          NOT NULL CONSTRAINT df_batch_created DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT uq_batch_key UNIQUE (job_id, batch_key),
    CONSTRAINT uq_batch_code UNIQUE (batch_code),
    CONSTRAINT ck_batch_status CHECK (current_status IN (N'Created', N'Printed', N'Enclosed', N'Despatched', N'Cancelled')),
    CONSTRAINT ck_batch_route CHECK (enclosing_route IN (N'RECEPTION', N'MACHINE_CANDIDATE', N'HAND')),
    CONSTRAINT ck_batch_department CHECK (fulfilment_department IN (N'Reception', N'Machine enclosing', N'Hand enclosing')),
    -- Only a MACHINE_CANDIDATE batch can ever be machine enclosed; the count threshold is checked in v_rule_violations
    CONSTRAINT ck_batch_machine_route CHECK (fulfilment_department <> N'Machine enclosing' OR enclosing_route = N'MACHINE_CANDIDATE'),
    CONSTRAINT ck_batch_reception_route CHECK (
        (enclosing_route = N'RECEPTION' AND fulfilment_department = N'Reception')
        OR (enclosing_route <> N'RECEPTION' AND fulfilment_department <> N'Reception')
    )
);
GO

-- One row per thing that happened to a batch, oldest first. batch.current_status always equals the latest event_type
-- (intellidoc.batch_event is written together with it, see MssqlRepository.recordBatchEvent). Rows are never updated or deleted.
CREATE TABLE intellidoc.batch_event (
    batch_event_id BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_batch_event PRIMARY KEY,
    batch_id       BIGINT        NOT NULL CONSTRAINT fk_batch_event_batch REFERENCES intellidoc.batch (batch_id),
    event_type     NVARCHAR(30)  NOT NULL,
    occurred_at    DATETIME2(0)  NOT NULL CONSTRAINT df_batch_event_at DEFAULT (SYSUTCDATETIME()),
    recorded_by    NVARCHAR(100) NULL,    -- user or system that recorded it (NULL = the ingest watcher)
    note           NVARCHAR(400) NULL,
    CONSTRAINT ck_batch_event_type CHECK (event_type IN (N'Created', N'Printed', N'Enclosed', N'Despatched', N'Cancelled'))
);
CREATE INDEX ix_batch_event_batch ON intellidoc.batch_event (batch_id, occurred_at, batch_event_id);
GO

CREATE TABLE intellidoc.batch_insert (
    batch_id      BIGINT NOT NULL CONSTRAINT fk_batch_insert_batch REFERENCES intellidoc.batch (batch_id),
    stock_item_id INT    NOT NULL CONSTRAINT fk_batch_insert_stock REFERENCES intellidoc.stock_item (stock_item_id),
    quantity      INT    NOT NULL CONSTRAINT df_batch_insert_qty DEFAULT (1),
    CONSTRAINT pk_batch_insert PRIMARY KEY (batch_id, stock_item_id)
);
GO

-- The print files made from a batch (PDF composition). A batch is one file unless it passes max_pages_per_pdf, then it is split into segments.
-- Composing again replaces the rows (and the files) while the batch is still Created.
-- What the watcher and the composer are doing now, and what they did lately, for the Activity screen. Rows are written by the programs as they go
-- (a Running row is touched as it progresses); Done and Failed rows are kept for a few days. Nothing here is business data: losing it loses nothing.
CREATE TABLE intellidoc.activity (
    activity_id  BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_activity PRIMARY KEY,
    kind         NVARCHAR(20)          NOT NULL,   -- Import (an XML, with or without its PDF) / PDF check (a PDF arriving for a waiting job) / Print files
    label        NVARCHAR(300)         NOT NULL,   -- the file name, or the job
    job_id       BIGINT                NULL,
    state        NVARCHAR(20)          NOT NULL,
    detail       NVARCHAR(500)         NULL,       -- what it is on now, or the outcome / error
    step_done    INT                   NULL,
    step_total   INT                   NULL,
    bytes        BIGINT                NULL,       -- size of the file the work is about (the PDF when one is read), for the queue's time estimate
    with_pdf     BIT                   NOT NULL CONSTRAINT df_activity_pdf DEFAULT (0),   -- a PDF is read as part of this work
    started_at   DATETIME2(0)          NOT NULL CONSTRAINT df_activity_started DEFAULT (SYSUTCDATETIME()),
    updated_at   DATETIME2(0)          NOT NULL CONSTRAINT df_activity_updated DEFAULT (SYSUTCDATETIME()),
    finished_at  DATETIME2(0)          NULL,
    CONSTRAINT ck_activity_kind CHECK (kind IN (N'Import', N'PDF check', N'Print files')),
    CONSTRAINT ck_activity_state CHECK (state IN (N'Running', N'Done', N'Failed', N'Abandoned'))
);
CREATE INDEX ix_activity_recent ON intellidoc.activity (activity_id DESC) INCLUDE (state);
GO

CREATE TABLE intellidoc.batch_file (
    batch_file_id    BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_batch_file PRIMARY KEY,
    batch_id         BIGINT        NOT NULL CONSTRAINT fk_batch_file_batch REFERENCES intellidoc.batch (batch_id),
    segment_number   INT           NOT NULL,
    file_name        NVARCHAR(260) NOT NULL,
    mailpiece_count  INT           NOT NULL,
    page_count       INT           NOT NULL,   -- every page of the file: run sheet (segment 1), blank padding pages and all
    first_sequence   INT           NULL,       -- sequence numbers of the first and last mailpiece in the file
    last_sequence    INT           NULL,
    created_at       DATETIME2(0)  NOT NULL CONSTRAINT df_batch_file_created DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT uq_batch_file_segment UNIQUE (batch_id, segment_number),
    CONSTRAINT ck_batch_file_segment CHECK (segment_number >= 1)
);
GO

CREATE TABLE intellidoc.mailpiece (
    mailpiece_id         BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_mailpiece PRIMARY KEY,
    job_id               BIGINT                NOT NULL CONSTRAINT fk_mp_job REFERENCES intellidoc.job (job_id),
    account_id           INT                   NOT NULL CONSTRAINT fk_mp_account REFERENCES intellidoc.account (account_id),
    address_id           BIGINT                NOT NULL CONSTRAINT fk_mp_address REFERENCES intellidoc.address (address_id),
    batch_id             BIGINT                NULL CONSTRAINT fk_mp_batch REFERENCES intellidoc.batch (batch_id),
    brand_id             INT                   NULL CONSTRAINT fk_mp_brand REFERENCES intellidoc.brand (brand_id),
    invoicing_account_id INT                   NOT NULL CONSTRAINT fk_mp_invoicing REFERENCES intellidoc.account (account_id), -- as at production
    account_envelope_id  INT                   NULL CONSTRAINT fk_mp_envelope REFERENCES intellidoc.account_envelope (account_envelope_id),
    -- Snapshot at production time, so later renaming or restructuring never changes past reports. The submitting account is the sub-account
    -- that sent every pack in the mailpiece (packs from different sub-accounts are never merged). The path runs from the top of the tree to it.
    submitting_account_id    INT               NOT NULL CONSTRAINT fk_mp_submitting REFERENCES intellidoc.account (account_id),
    submitting_account_code  NVARCHAR(100)     NOT NULL,
    submitting_account_name  NVARCHAR(200)     NOT NULL,
    submitting_account_path  NVARCHAR(1000)    NOT NULL,   -- account names, top of the tree first, separated by ' > '
    invoicing_account_code   NVARCHAR(100)     NOT NULL,
    invoicing_account_name   NVARCHAR(200)     NOT NULL,
    brand_name               NVARCHAR(200)     NULL,
    outer_stock_code         NVARCHAR(50)      NULL,       -- the outer envelope's stock code
    postal_format_id     INT                   NULL CONSTRAINT fk_mp_format REFERENCES intellidoc.postal_format (postal_format_id),
    postal_rate_id       INT                   NULL CONSTRAINT fk_mp_rate REFERENCES intellidoc.postal_rate (postal_rate_id),
    delivery_band        NVARCHAR(50)          NULL,   -- best (first alphabetically) of the merged packs' requested services
    pack_count           INT                   NOT NULL,
    page_count           INT                   NOT NULL,
    sheet_count          INT                   NOT NULL,
    sequence_number      INT                   NULL,   -- 1..n within the batch, in the order the mailpieces are printed; set when the batch is composed, then kept
    -- Physical derivation (see design notes): sheets x a4_sheet_weight_g + inserts + outer envelope
    weight_g             INT                   NULL,
    thickness_mm         DECIMAL(6, 2)         NULL,
    enclosing_route      NVARCHAR(20)          NULL,
    match_key            CHAR(64)              NULL,   -- job + recipient + configured passthrough values
    is_enclosed          BIT                   NOT NULL CONSTRAINT df_mp_enclosed DEFAULT (0),
    is_cancelled         BIT                   NOT NULL CONSTRAINT df_mp_cancelled DEFAULT (0),
    created_at           DATETIME2(0)          NOT NULL CONSTRAINT df_mp_created DEFAULT (SYSUTCDATETIME()),
    -- Target of the pack foreign key that makes a cross-recipient merge impossible
    CONSTRAINT uq_mailpiece_recipient UNIQUE (mailpiece_id, job_id, account_id, address_id),
    CONSTRAINT ck_mp_route CHECK (enclosing_route IS NULL OR enclosing_route IN (N'RECEPTION', N'MACHINE_CANDIDATE', N'HAND')),
    CONSTRAINT ck_mp_sequence CHECK (sequence_number IS NULL OR sequence_number >= 1)
);
GO
CREATE UNIQUE INDEX ux_mailpiece_sequence ON intellidoc.mailpiece (batch_id, sequence_number) WHERE sequence_number IS NOT NULL;
GO

/* ===========================================================================
   6. PACK
   =========================================================================== */
CREATE TABLE intellidoc.pack (
    pack_id               BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_pack PRIMARY KEY,
    pack_guid             UNIQUEIDENTIFIER      NOT NULL,   -- idempotency / duplicate key
    job_id                BIGINT                NOT NULL CONSTRAINT fk_pack_job REFERENCES intellidoc.job (job_id),
    account_id            INT                   NOT NULL CONSTRAINT fk_pack_account REFERENCES intellidoc.account (account_id),            -- the root of the account tree (the batching boundary)
    submitting_account_id INT                   NOT NULL CONSTRAINT fk_pack_submitting REFERENCES intellidoc.account (account_id),
    source_id             BIGINT                NOT NULL CONSTRAINT fk_pack_source REFERENCES intellidoc.source (source_id),
    address_id            BIGINT                NOT NULL CONSTRAINT fk_pack_address REFERENCES intellidoc.address (address_id),
    option_set_id         INT                   NOT NULL CONSTRAINT fk_pack_options REFERENCES intellidoc.option_set (option_set_id),
    brand_id              INT                   NULL CONSTRAINT fk_pack_brand REFERENCES intellidoc.brand (brand_id),
    mailpiece_id          BIGINT                NULL,
    -- Best-effort recipient name from H-POD (unreliable: guessed from line 1). NEVER used for matching.
    recipient_first_name  NVARCHAR(100)         NULL,
    recipient_surname     NVARCHAR(100)         NULL,
    page_count            INT                   NOT NULL,
    start_page            INT                   NOT NULL,
    end_page              INT                   NOT NULL,
    sheet_count           INT                   NOT NULL,
    colour_pages          INT                   NULL,       -- from PDF analysis
    mono_pages            INT                   NULL,
    blank_pages           INT                   NULL,
    -- Where the pack sits in the print file (PDF composition): its pages, including the blank page that makes it an even number of pages
    batch_file_id         BIGINT                NULL CONSTRAINT fk_pack_batch_file REFERENCES intellidoc.batch_file (batch_file_id),
    output_start_page     INT                   NULL,
    output_end_page       INT                   NULL,
    status                NVARCHAR(30)          NOT NULL,
    delivery_point_suffix NVARCHAR(10)          NULL,
    attachment_count      INT                   NOT NULL CONSTRAINT df_pack_attach DEFAULT (0),
    release_date          DATETIME2(0)          NOT NULL,
    document_sequence     INT                   NOT NULL CONSTRAINT df_pack_seq DEFAULT (99),   -- order inside a merged envelope; 99 = unlisted
    batching_reference    NVARCHAR(400)         NULL,
    -- Matching
    is_match_excluded     BIT                   NOT NULL CONSTRAINT df_pack_excluded DEFAULT (0), -- exclusion rule, anonymous addressee, or notice line removed
    match_exclusion_reason NVARCHAR(50)         NULL,
    match_key             CHAR(64)              NOT NULL,   -- SHA-256: job + normalised addressee/address + configured passthrough values; unique per pack when excluded
    created_at            DATETIME2(0)          NOT NULL CONSTRAINT df_pack_created DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT uq_pack_guid UNIQUE (pack_guid),
    CONSTRAINT ck_pack_pages CHECK (end_page >= start_page AND page_count = end_page - start_page + 1),
    CONSTRAINT ck_pack_excluded_reason CHECK (is_match_excluded = 0 OR match_exclusion_reason IS NOT NULL),
    /* RULE 1 (GDPR): a pack can only belong to a mailpiece that has the SAME job, account AND address row.
       The address row includes the addressee lines, so two different recipients can never share an envelope. */
    CONSTRAINT fk_pack_mailpiece_same_recipient FOREIGN KEY (mailpiece_id, job_id, account_id, address_id)
        REFERENCES intellidoc.mailpiece (mailpiece_id, job_id, account_id, address_id)
);
GO
CREATE INDEX ix_pack_job ON intellidoc.pack (job_id, start_page);
CREATE INDEX ix_pack_mailpiece ON intellidoc.pack (mailpiece_id);
CREATE INDEX ix_pack_match ON intellidoc.pack (job_id, match_key) INCLUDE (document_sequence);
CREATE INDEX ix_pack_address ON intellidoc.pack (address_id);
-- An excluded pack may never share an envelope with another excluded pack
CREATE UNIQUE INDEX ux_pack_excluded_alone ON intellidoc.pack (mailpiece_id)
    WHERE is_match_excluded = 1 AND mailpiece_id IS NOT NULL;
GO

CREATE TABLE intellidoc.pack_passthrough (
    pack_id              BIGINT NOT NULL CONSTRAINT fk_pp_pack REFERENCES intellidoc.pack (pack_id),
    passthrough_key_id   INT    NOT NULL CONSTRAINT fk_pp_key REFERENCES intellidoc.passthrough_key (passthrough_key_id),
    passthrough_value_id BIGINT NOT NULL CONSTRAINT fk_pp_value REFERENCES intellidoc.passthrough_value (passthrough_value_id),
    CONSTRAINT pk_pack_passthrough PRIMARY KEY (pack_id, passthrough_key_id)
);
GO
CREATE INDEX ix_pack_passthrough_value ON intellidoc.pack_passthrough (passthrough_key_id, passthrough_value_id) INCLUDE (pack_id);
GO

CREATE TABLE intellidoc.pack_identifier (
    pack_id            BIGINT        NOT NULL CONSTRAINT fk_pi_pack REFERENCES intellidoc.pack (pack_id),
    identifier_type_id INT           NOT NULL CONSTRAINT fk_pi_type REFERENCES intellidoc.identifier_type (identifier_type_id),
    value              NVARCHAR(200) NOT NULL,
    CONSTRAINT pk_pack_identifier PRIMARY KEY (pack_id, identifier_type_id, value)
);
GO
CREATE INDEX ix_pack_identifier_value ON intellidoc.pack_identifier (identifier_type_id, value);
GO

CREATE TABLE intellidoc.pack_insert (
    pack_id          BIGINT       NOT NULL CONSTRAINT fk_pins_pack REFERENCES intellidoc.pack (pack_id),
    stock_item_id    INT          NOT NULL CONSTRAINT fk_pins_stock REFERENCES intellidoc.stock_item (stock_item_id),
    quantity         INT          NOT NULL CONSTRAINT df_pins_qty DEFAULT (1),
    publication_date NVARCHAR(30) NULL,   -- XML Insert@PublicationDate (discarded by FileMaker; kept here)
    CONSTRAINT pk_pack_insert PRIMARY KEY (pack_id, stock_item_id)
);
GO

/* ===========================================================================
   7. VIEWS
   =========================================================================== */
-- Inserts physically in a mailpiece = union of its packs' inserts, plus linked child stock items.
CREATE VIEW intellidoc.v_mailpiece_insert AS
SELECT u.mailpiece_id,
       u.stock_item_id,
       SUM(u.quantity) AS quantity
FROM (
    -- the inserts named in the XML
    SELECT p.mailpiece_id, pi.stock_item_id, pi.quantity
    FROM intellidoc.pack AS p
    INNER JOIN intellidoc.pack_insert AS pi ON pi.pack_id = p.pack_id
    WHERE p.mailpiece_id IS NOT NULL
    UNION ALL
    -- plus the stock items linked to them (FileMaker 'Linked Stock Codes'), resolved at query time
    SELECT p.mailpiece_id, c.stock_item_id, pi.quantity
    FROM intellidoc.pack AS p
    INNER JOIN intellidoc.pack_insert AS pi ON pi.pack_id = p.pack_id
    INNER JOIN intellidoc.stock_item AS c ON c.parent_stock_item_id = pi.stock_item_id
    WHERE p.mailpiece_id IS NOT NULL
) AS u
GROUP BY u.mailpiece_id, u.stock_item_id;
GO

-- Audit view: any row returned is a business-rule breach that must be investigated.
CREATE VIEW intellidoc.v_rule_violations AS
-- Rule 1: more than one distinct recipient in one mailpiece (cannot occur while the FK exists - belt and braces)
SELECT N'MULTIPLE_RECIPIENTS_IN_ENVELOPE' AS rule_name, CAST(p.mailpiece_id AS BIGINT) AS entity_id
FROM intellidoc.pack AS p
WHERE p.mailpiece_id IS NOT NULL
GROUP BY p.mailpiece_id
HAVING COUNT(DISTINCT p.address_id) > 1
UNION ALL
-- Excluded pack merged with any other pack
SELECT N'EXCLUDED_PACK_MERGED', p.mailpiece_id
FROM intellidoc.pack AS p
WHERE p.is_match_excluded = 1 AND p.mailpiece_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM intellidoc.pack AS o WHERE o.mailpiece_id = p.mailpiece_id AND o.pack_id <> p.pack_id)
UNION ALL
-- Machine enclosing needs MORE than the minimum number of mailpieces in the same batch AND the C5 envelope
SELECT N'MACHINE_ENCLOSING_RULE', b.batch_id
FROM intellidoc.batch AS b
CROSS JOIN intellidoc.settings AS s
INNER JOIN intellidoc.stock_item AS e ON e.stock_item_id = b.outer_stock_item_id
INNER JOIN intellidoc.envelope_size AS z ON z.envelope_size_id = e.envelope_size_id
WHERE b.fulfilment_department = N'Machine enclosing'
  AND (b.mailpiece_count <= s.machine_enclosing_min_mailpieces OR z.code <> s.machine_enclosing_envelope_code)
UNION ALL
-- Every mailpiece in a batch must match the batch's envelope, brand and paper inputs
SELECT N'MAILPIECE_BATCH_MISMATCH', m.mailpiece_id
FROM intellidoc.mailpiece AS m
INNER JOIN intellidoc.batch AS b ON b.batch_id = m.batch_id
INNER JOIN intellidoc.account_envelope AS ae ON ae.account_envelope_id = m.account_envelope_id
WHERE ae.outer_stock_item_id <> b.outer_stock_item_id
   OR COALESCE(m.brand_id, 0) <> COALESCE(b.brand_id, 0)
   OR m.job_id <> b.job_id;
GO

/* ===========================================================================
   8. SEED DATA
   =========================================================================== */
INSERT INTO intellidoc.settings (settings_id) VALUES (1);
INSERT INTO intellidoc.insert_size (name, width_mm, height_mm) VALUES (N'A3', 297, 420), (N'A4', 210, 297), (N'A5', 148, 210), (N'A6', 105, 148), (N'DL', 99, 210);

INSERT INTO intellidoc.postal_format (name, rank_order, max_weight_g, max_thickness_mm, max_sheets, max_length_mm, max_width_mm) VALUES
    (N'Letter',        1,  100,  5.00,   16, 240, 165),
    (N'Large Letter',  2,  750, 25.00,  125, 353, 250),
    (N'Small Parcel',  3, 2000, 160.00, NULL, 450, 350),
    (N'Medium Parcel', 4, 20000, 460.00, NULL, 610, 460);   -- Royal Mail's maximums: weight, length x width x thickness (depth); sheets have no limit

-- CONFIRM list with production before go-live
INSERT INTO intellidoc.anonymous_addressee (normalised_text) VALUES
    (N'THEOCCUPIER'), (N'THERESIDENT'), (N'THEOWNER'), (N'THEHOMEOWNER'), (N'THEHOUSEHOLDER'), (N'THETENANT');
GO

/* ===========================================================================
   9. REQUESTED vs ACTUAL
   The XML settings (service, delivery band, envelope text and code) are kept as received on intellidoc.option_set; the mailpiece
   holds what was actually chosen from the real weight. This view lines them up and flags every difference.
   =========================================================================== */
GO
CREATE VIEW intellidoc.v_pack_requested_vs_actual AS
SELECT p.pack_id, p.pack_guid, p.job_id, p.mailpiece_id,
       os.delivery_method                 AS requested_service,
       os.delivery_band                   AS requested_band,
       CASE WHEN CHARINDEX(N' (', os.delivery_band) > 0 THEN LEFT(os.delivery_band, CHARINDEX(N' (', os.delivery_band) - 1) ELSE os.delivery_band END AS requested_format,
       os.envelope_value                  AS requested_envelope_text,
       os.envelope_code                   AS requested_envelope_code,
       pf.name                            AS actual_format,
       si.stock_code                      AS actual_envelope_code,
       es.code                            AS actual_envelope_size,
       m.weight_g                         AS actual_weight_g,
       m.enclosing_route                  AS actual_route,
       CAST(CASE WHEN pf.name <> CASE WHEN CHARINDEX(N' (', os.delivery_band) > 0 THEN LEFT(os.delivery_band, CHARINDEX(N' (', os.delivery_band) - 1) ELSE os.delivery_band END
                 THEN 1 ELSE 0 END AS BIT) AS format_changed,
       CAST(CASE WHEN si.stock_code <> os.envelope_code THEN 1 ELSE 0 END AS BIT) AS envelope_changed
FROM intellidoc.pack AS p
INNER JOIN intellidoc.option_set AS os ON os.option_set_id = p.option_set_id
LEFT JOIN intellidoc.mailpiece AS m ON m.mailpiece_id = p.mailpiece_id
LEFT JOIN intellidoc.postal_format AS pf ON pf.postal_format_id = m.postal_format_id
LEFT JOIN intellidoc.account_envelope AS ae ON ae.account_envelope_id = m.account_envelope_id
LEFT JOIN intellidoc.stock_item AS si ON si.stock_item_id = ae.outer_stock_item_id
LEFT JOIN intellidoc.envelope_size AS es ON es.envelope_size_id = si.envelope_size_id;
GO

/* ===========================================================================
   11. PRODUCTION GATE
   A batch can only be printed, enclosed or despatched once the PDF of its job has arrived and been checked (job.status =
   'Received'). A job that is 'Awaiting PDF' or 'PDF Rejected' holds all of its batches. Cancelling is always allowed.
   MssqlRepository.recordBatchEvent checks this first and gives a readable message; the triggers are the backstop for any
   other writer (they stop a direct insert into batch_event or a direct update of batch.current_status).
   =========================================================================== */
CREATE VIEW intellidoc.v_batch_production AS
SELECT b.batch_id,
       b.batch_code,
       b.job_id,
       j.base_name AS job_name,
       j.status    AS job_status,
       b.current_status,
       CASE WHEN j.status = N'Received' THEN NULL
            WHEN j.status = N'Awaiting PDF' THEN N'Waiting for the PDF'
            ELSE N'PDF rejected' + COALESCE(N': ' + j.pdf_error, N'') END AS hold_reason,
       CAST(CASE WHEN j.status = N'Received' AND b.current_status = N'Created' THEN 1 ELSE 0 END AS BIT) AS can_print
FROM intellidoc.batch AS b
INNER JOIN intellidoc.job AS j ON j.job_id = b.job_id;
GO

CREATE TRIGGER intellidoc.trg_batch_event_gate ON intellidoc.batch_event AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 FROM inserted AS i
               INNER JOIN intellidoc.batch AS b ON b.batch_id = i.batch_id
               INNER JOIN intellidoc.job AS j ON j.job_id = b.job_id
               WHERE i.event_type IN (N'Printed', N'Enclosed', N'Despatched') AND j.status <> N'Received')
        THROW 50001, N'Production gate: a batch cannot be printed, enclosed or despatched until the PDF of its job has been received.', 1;
END;
GO

CREATE TRIGGER intellidoc.trg_batch_status_gate ON intellidoc.batch AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF UPDATE(current_status)
       AND EXISTS (SELECT 1 FROM inserted AS i
                   INNER JOIN deleted AS d ON d.batch_id = i.batch_id
                   INNER JOIN intellidoc.job AS j ON j.job_id = i.job_id
                   WHERE i.current_status <> d.current_status AND i.current_status IN (N'Printed', N'Enclosed', N'Despatched') AND j.status <> N'Received')
        THROW 50001, N'Production gate: a batch cannot be printed, enclosed or despatched until the PDF of its job has been received.', 1;
END;
GO

/* ===========================================================================
   12. COSTING MODELS
   A costing model is a named price list that belongs to a customer (the account that holds the settings) and applies between two
   dates. A model with no first day is a draft (the FileMaker import creates them): it is switched off and prices nothing until it is given a
   first day and switched on. A customer can have several over time; the one in force on the production date prices the mailpiece. A sub-account that
   inherits (costing_mode INHERIT, or inherits_settings = 1) uses the nearest ancestor's model (intellidoc.v_account_setting_source,
   setting 'costing'). Every charge has a cost (what it costs Latcham), a sell price (what the customer pays) and an adjustment
   (a per-customer change added to the sell price). Postage rates and their suggested sell price live on intellidoc.postal_rate.
   =========================================================================== */
CREATE TABLE intellidoc.costing_model (
    costing_model_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_costing_model PRIMARY KEY,
    account_id       INT                NOT NULL CONSTRAINT fk_costing_model_account REFERENCES intellidoc.account (account_id),
    name             NVARCHAR(200)      NOT NULL,
    valid_from       DATE               NULL,       -- NULL = a draft with no dates yet (never in force)
    valid_to         DATE               NULL,       -- NULL = until replaced
    is_active        BIT                NOT NULL CONSTRAINT df_costing_model_active DEFAULT (1),
    copied_from_id   INT                NULL CONSTRAINT fk_costing_model_copy REFERENCES intellidoc.costing_model (costing_model_id),
    comments         NVARCHAR(1000)     NULL,
    created_at       DATETIME2(0)       NOT NULL CONSTRAINT df_costing_model_created DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT ck_costing_model_dates CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT ck_costing_model_draft CHECK (valid_from IS NOT NULL OR (is_active = 0 AND valid_to IS NULL))
);
CREATE UNIQUE INDEX ux_costing_model_start ON intellidoc.costing_model (account_id, valid_from) WHERE valid_from IS NOT NULL;
GO

CREATE TABLE intellidoc.costing_model_rate (
    costing_model_id INT           NOT NULL CONSTRAINT fk_cmr_model REFERENCES intellidoc.costing_model (costing_model_id),
    charge_code      NVARCHAR(40)  NOT NULL,
    cost             DECIMAL(12, 4) NOT NULL CONSTRAINT df_cmr_cost DEFAULT (0),
    sell_price       DECIMAL(12, 4) NOT NULL CONSTRAINT df_cmr_sell DEFAULT (0),
    adjustment       DECIMAL(12, 4) NOT NULL CONSTRAINT df_cmr_adj DEFAULT (0),
    CONSTRAINT pk_costing_model_rate PRIMARY KEY (costing_model_id, charge_code),
    CONSTRAINT ck_cmr_code CHECK (charge_code IN (
        N'HPOD', N'PROCESSING', N'ADDRESS_MATCHING', N'PAPER_SHEET', N'COLOUR_PAGE', N'MONO_PAGE', N'BLANK_PAGE', N'INSERT',
        N'MACHINE_ENCLOSING_SETUP', N'MACHINE_ENCLOSING_SHEET', N'HAND_ENCLOSING_SETUP', N'HAND_ENCLOSING_SHEET', N'BAGGING', N'OVERSTICKERING',
        N'ADJUSTMENT', N'HAND_SMALL_BATCH_ADJUSTMENT', N'HAND_LETTER_ADJUSTMENT', N'HAND_LARGE_LETTER_ADJUSTMENT'))
);
GO

-- Price of each outer envelope for this model (the sell price can be adjusted per customer)
CREATE TABLE intellidoc.costing_model_envelope (
    costing_model_id INT            NOT NULL CONSTRAINT fk_cme_model REFERENCES intellidoc.costing_model (costing_model_id),
    stock_item_id    INT            NOT NULL CONSTRAINT fk_cme_stock REFERENCES intellidoc.stock_item (stock_item_id),
    cost             DECIMAL(12, 4) NOT NULL CONSTRAINT df_cme_cost DEFAULT (0),
    sell_price       DECIMAL(12, 4) NOT NULL CONSTRAINT df_cme_sell DEFAULT (0),
    adjustment       DECIMAL(12, 4) NOT NULL CONSTRAINT df_cme_adj DEFAULT (0),
    CONSTRAINT pk_costing_model_envelope PRIMARY KEY (costing_model_id, stock_item_id)
);
GO

-- Per-customer adjustment to a postage rate's suggested sell price
CREATE TABLE intellidoc.costing_model_postage (
    costing_model_id INT            NOT NULL CONSTRAINT fk_cmp_model REFERENCES intellidoc.costing_model (costing_model_id),
    postal_rate_id   INT            NOT NULL CONSTRAINT fk_cmp_rate REFERENCES intellidoc.postal_rate (postal_rate_id),
    adjustment       DECIMAL(12, 4) NOT NULL CONSTRAINT df_cmp_adj DEFAULT (0),
    CONSTRAINT pk_costing_model_postage PRIMARY KEY (costing_model_id, postal_rate_id)
);
GO

/* ===========================================================================
   13. PRICE AT PRODUCTION
   When a job is Received (its PDF has been read, so the page colours are known), every mailpiece in it is priced from the costing model in
   force on the production day. The model, the totals and every line are kept on the mailpiece, so a later change to a price list never
   changes what was charged. A mailpiece is left unpriced (priced_at NULL) when the customer has no costing model that day or a pack's page
   colours are unknown. price_warnings says what part of the price is missing (for example no postage rate).
   =========================================================================== */
ALTER TABLE intellidoc.mailpiece ADD
    costing_model_id INT            NULL CONSTRAINT fk_mp_costing_model REFERENCES intellidoc.costing_model (costing_model_id),
    production_cost  DECIMAL(12, 4) NULL,
    production_sell  DECIMAL(12, 4) NULL,
    postage_cost     DECIMAL(12, 4) NULL,
    postage_sell     DECIMAL(12, 4) NULL,
    priced_at        DATETIME2(0)   NULL,
    price_warnings   NVARCHAR(500)  NULL;
GO

/* ===========================================================================
   14. USAGE (after section 13, whose price columns it sums)
   One row per invoicing account, brand, UK calendar day, postal format and service, counted from the production snapshot on the
   mailpiece. The day is the date the mailpiece was produced (created_at is UTC, the day is the UK day). Mailpieces that are
   cancelled, or in a cancelled batch, are left out. Brand and invoicing account are as at production.
   =========================================================================== */
CREATE VIEW intellidoc.v_usage_daily AS
SELECT m.invoicing_account_id,
       m.invoicing_account_code,
       m.invoicing_account_name,
       COALESCE(m.brand_name, N'(no brand)')                                           AS brand,
       CAST(m.created_at AT TIME ZONE N'UTC' AT TIME ZONE N'GMT Standard Time' AS DATE) AS usage_day,
       COALESCE(pf.name, N'Unknown')                                                   AS postal_format,
       COALESCE(sv.name, m.delivery_band, N'Unknown')                                  AS postal_service,
       COUNT(*)                                                                        AS mailpieces,
       SUM(m.pack_count)                                                               AS packs,
       SUM(m.sheet_count)                                                              AS sheets,
       COUNT(m.priced_at)                                                              AS priced,            -- mailpieces that have a price
       COALESCE(SUM(m.production_sell), 0)                                             AS production_sell,   -- what would be invoiced (unpriced mail adds nothing)
       COALESCE(SUM(m.postage_sell), 0)                                                AS postage_sell,
       COALESCE(SUM(m.production_cost), 0)                                             AS production_cost,   -- internal: only the margin report reads the costs
       COALESCE(SUM(m.postage_cost), 0)                                                AS postage_cost
FROM intellidoc.mailpiece AS m
LEFT JOIN intellidoc.batch          AS b  ON b.batch_id = m.batch_id
LEFT JOIN intellidoc.postal_format  AS pf ON pf.postal_format_id = m.postal_format_id
LEFT JOIN intellidoc.postal_rate    AS r  ON r.postal_rate_id = m.postal_rate_id
LEFT JOIN intellidoc.postal_service AS sv ON sv.postal_service_id = r.postal_service_id
WHERE m.is_cancelled = 0 AND COALESCE(b.current_status, N'') <> N'Cancelled'
GROUP BY m.invoicing_account_id, m.invoicing_account_code, m.invoicing_account_name, COALESCE(m.brand_name, N'(no brand)'),
         CAST(m.created_at AT TIME ZONE N'UTC' AT TIME ZONE N'GMT Standard Time' AS DATE),
         COALESCE(pf.name, N'Unknown'), COALESCE(sv.name, m.delivery_band, N'Unknown');
GO

CREATE TABLE intellidoc.mailpiece_price_line (
    mailpiece_id BIGINT         NOT NULL CONSTRAINT fk_mpl_mailpiece REFERENCES intellidoc.mailpiece (mailpiece_id),
    line_no      INT            NOT NULL,
    charge_code  NVARCHAR(50)   NOT NULL,   -- a costing charge code, or ENVELOPE
    label        NVARCHAR(100)  NOT NULL,
    quantity     INT            NOT NULL,
    unit_cost    DECIMAL(12, 4) NOT NULL,
    unit_sell    DECIMAL(12, 4) NOT NULL,
    cost         DECIMAL(12, 4) NOT NULL,
    sell         DECIMAL(12, 4) NOT NULL,
    CONSTRAINT pk_mailpiece_price_line PRIMARY KEY (mailpiece_id, line_no)
);
GO

/* ===========================================================================
   SCHEMA VERSION. Which migrations (db/migrations) this database has had. A database built from this file alone has no rows here:
   run `npm run db:migrate -- --adopt <latest version>` to record them. (The migration runner creates this table itself on a new database.)
   =========================================================================== */
CREATE TABLE intellidoc.schema_version (
    version    INT           NOT NULL CONSTRAINT pk_schema_version PRIMARY KEY,
    name       NVARCHAR(200) NOT NULL,
    checksum   CHAR(64)      NOT NULL,   -- SHA-256 of the script when it was applied: an applied script that is edited afterwards is refused
    applied_at DATETIME2(0)  NOT NULL CONSTRAINT df_schema_version_at DEFAULT (SYSUTCDATETIME()),
    applied_by NVARCHAR(256) NOT NULL CONSTRAINT df_schema_version_by DEFAULT (SUSER_SNAME())
);
GO

/* ===========================================================================
   APP ROLE (migration 0002). The role the services run as; see db/security/create_login.sql.
   =========================================================================== */
IF DATABASE_PRINCIPAL_ID(N'intellidoc_app') IS NULL CREATE ROLE intellidoc_app;
GO
GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON SCHEMA::intellidoc TO intellidoc_app;
-- The Settings page sets the next batch code with ALTER SEQUENCE ... RESTART, which needs ALTER on that one sequence.
GRANT ALTER ON OBJECT::intellidoc.batch_code_seq TO intellidoc_app;
DENY INSERT, UPDATE, DELETE ON OBJECT::intellidoc.schema_version TO intellidoc_app;
GO

/* ===========================================================================
   15. FOREIGN KEY INDEXES (migration 0003)
   An index that starts with each foreign key column that has none, so joins to the parent, per-customer lists and parent deletes do not scan the child table.
   =========================================================================== */
CREATE INDEX ix_postal_service_postal_format ON intellidoc.postal_service (postal_format_id);
CREATE INDEX ix_account_parent_account ON intellidoc.account (parent_account_id);
CREATE INDEX ix_account_invoicing_account ON intellidoc.account (invoicing_account_id);
CREATE INDEX ix_account_pack_sequence_key ON intellidoc.account (pack_sequence_key_id);
CREATE INDEX ix_account_batching_key ON intellidoc.account (batching_key_id);
CREATE INDEX ix_address_match_rule_account ON intellidoc.address_match_rule (account_id);
CREATE INDEX ix_address_match_rule_passthrough_key ON intellidoc.address_match_rule (passthrough_key_id);
CREATE INDEX ix_stock_item_parent_stock_item ON intellidoc.stock_item (parent_stock_item_id);
CREATE INDEX ix_stock_item_account ON intellidoc.stock_item (account_id);
CREATE INDEX ix_stock_item_brand ON intellidoc.stock_item (brand_id);
CREATE INDEX ix_stock_item_envelope_size ON intellidoc.stock_item (envelope_size_id);
CREATE INDEX ix_stock_item_insert_size ON intellidoc.stock_item (insert_size_id);
CREATE INDEX ix_account_envelope_account ON intellidoc.account_envelope (account_id);
CREATE INDEX ix_account_envelope_brand ON intellidoc.account_envelope (brand_id);
CREATE INDEX ix_account_envelope_postal_rate ON intellidoc.account_envelope (postal_rate_id);
CREATE INDEX ix_account_envelope_outer_stock_item ON intellidoc.account_envelope (outer_stock_item_id);
CREATE INDEX ix_option_set_paper ON intellidoc.option_set (paper_id);
CREATE INDEX ix_batch_account ON intellidoc.batch (account_id);
CREATE INDEX ix_batch_brand ON intellidoc.batch (brand_id);
CREATE INDEX ix_batch_invoicing_account ON intellidoc.batch (invoicing_account_id);
CREATE INDEX ix_batch_outer_stock_item ON intellidoc.batch (outer_stock_item_id);
CREATE INDEX ix_batch_postal_service ON intellidoc.batch (postal_service_id);
CREATE INDEX ix_batch_postal_format ON intellidoc.batch (postal_format_id);
CREATE INDEX ix_batch_paper ON intellidoc.batch (paper_id);
CREATE INDEX ix_batch_insert_stock_item ON intellidoc.batch_insert (stock_item_id);
CREATE INDEX ix_mailpiece_job ON intellidoc.mailpiece (job_id);
CREATE INDEX ix_mailpiece_account ON intellidoc.mailpiece (account_id);
CREATE INDEX ix_mailpiece_address ON intellidoc.mailpiece (address_id);
CREATE INDEX ix_mailpiece_brand ON intellidoc.mailpiece (brand_id);
CREATE INDEX ix_mailpiece_invoicing_account ON intellidoc.mailpiece (invoicing_account_id);
CREATE INDEX ix_mailpiece_account_envelope ON intellidoc.mailpiece (account_envelope_id);
CREATE INDEX ix_mailpiece_submitting_account ON intellidoc.mailpiece (submitting_account_id);
CREATE INDEX ix_mailpiece_postal_format ON intellidoc.mailpiece (postal_format_id);
CREATE INDEX ix_mailpiece_postal_rate ON intellidoc.mailpiece (postal_rate_id);
CREATE INDEX ix_pack_account ON intellidoc.pack (account_id);
CREATE INDEX ix_pack_submitting_account ON intellidoc.pack (submitting_account_id);
CREATE INDEX ix_pack_source ON intellidoc.pack (source_id);
CREATE INDEX ix_pack_option_set ON intellidoc.pack (option_set_id);
CREATE INDEX ix_pack_brand ON intellidoc.pack (brand_id);
CREATE INDEX ix_pack_batch_file ON intellidoc.pack (batch_file_id);
CREATE INDEX ix_pack_passthrough_passthrough_value ON intellidoc.pack_passthrough (passthrough_value_id);
CREATE INDEX ix_pack_insert_stock_item ON intellidoc.pack_insert (stock_item_id);
CREATE INDEX ix_costing_model_copied_from ON intellidoc.costing_model (copied_from_id);
CREATE INDEX ix_costing_model_envelope_stock_item ON intellidoc.costing_model_envelope (stock_item_id);
CREATE INDEX ix_costing_model_postage_postal_rate ON intellidoc.costing_model_postage (postal_rate_id);
CREATE INDEX ix_mailpiece_costing_model ON intellidoc.mailpiece (costing_model_id);
GO

/* ===========================================================================
   16. AUDIT COLUMNS AND ROW VERSION (migration 0004)
   Who made and changed each row, when, and a row version for the API's concurrency check. See the migration for the details.
   =========================================================================== */
ALTER TABLE intellidoc.account ADD
    created_by NVARCHAR(200) NULL CONSTRAINT df_account_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.brand ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_brand_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_brand_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.stock_item ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_stock_item_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_stock_item_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.account_envelope ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_account_envelope_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_account_envelope_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.costing_model ADD
    created_by NVARCHAR(200) NULL CONSTRAINT df_costing_model_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.postal_rate ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_postal_rate_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_postal_rate_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.paper ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_paper_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_paper_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.envelope_size ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_envelope_size_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_envelope_size_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.insert_size ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_insert_size_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_insert_size_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())),
    updated_at DATETIME2(0) NULL,
    updated_by NVARCHAR(200) NULL,
    row_version ROWVERSION NOT NULL;
GO
ALTER TABLE intellidoc.costing_model_rate ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_costing_model_rate_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_costing_model_rate_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME()));
GO
ALTER TABLE intellidoc.costing_model_envelope ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_costing_model_envelope_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_costing_model_envelope_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME()));
GO
ALTER TABLE intellidoc.costing_model_postage ADD
    created_at DATETIME2(0) NOT NULL CONSTRAINT df_costing_model_postage_created DEFAULT (SYSUTCDATETIME()),
    created_by NVARCHAR(200) NULL CONSTRAINT df_costing_model_postage_created_by DEFAULT (COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME()));
GO
ALTER TABLE intellidoc.job ADD created_at DATETIME2(0) NULL;
GO
UPDATE intellidoc.job SET created_at = export_date;
GO
ALTER TABLE intellidoc.job ALTER COLUMN created_at DATETIME2(0) NOT NULL;
ALTER TABLE intellidoc.job ADD CONSTRAINT df_job_created DEFAULT (SYSUTCDATETIME()) FOR created_at;
GO
CREATE TRIGGER intellidoc.tr_account_touch ON intellidoc.account AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.account x JOIN inserted i ON i.account_id = x.account_id;
END;
GO
CREATE TRIGGER intellidoc.tr_brand_touch ON intellidoc.brand AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.brand x JOIN inserted i ON i.brand_id = x.brand_id;
END;
GO
CREATE TRIGGER intellidoc.tr_stock_item_touch ON intellidoc.stock_item AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.stock_item x JOIN inserted i ON i.stock_item_id = x.stock_item_id;
END;
GO
CREATE TRIGGER intellidoc.tr_account_envelope_touch ON intellidoc.account_envelope AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.account_envelope x JOIN inserted i ON i.account_envelope_id = x.account_envelope_id;
END;
GO
CREATE TRIGGER intellidoc.tr_costing_model_touch ON intellidoc.costing_model AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.costing_model x JOIN inserted i ON i.costing_model_id = x.costing_model_id;
END;
GO
CREATE TRIGGER intellidoc.tr_postal_rate_touch ON intellidoc.postal_rate AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.postal_rate x JOIN inserted i ON i.postal_rate_id = x.postal_rate_id;
END;
GO
CREATE TRIGGER intellidoc.tr_paper_touch ON intellidoc.paper AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.paper x JOIN inserted i ON i.paper_id = x.paper_id;
END;
GO
CREATE TRIGGER intellidoc.tr_envelope_size_touch ON intellidoc.envelope_size AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.envelope_size x JOIN inserted i ON i.envelope_size_id = x.envelope_size_id;
END;
GO
CREATE TRIGGER intellidoc.tr_insert_size_touch ON intellidoc.insert_size AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1 RETURN;
    UPDATE x SET updated_at = SYSUTCDATETIME(), updated_by = COALESCE(CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')), SUSER_SNAME())
    FROM intellidoc.insert_size x JOIN inserted i ON i.insert_size_id = x.insert_size_id;
END;
GO

/* ===========================================================================
   17. NEVER-NULL COLUMNS AND RANGE CHECKS (migration 0005)
   Plan 1.4. See the migration for what was reviewed and why.
   =========================================================================== */
-- job.pack_count and page_count are always written by the import (the only thing that creates a job), so they are never null.
-- A job that somehow has none gets what its packs say.
UPDATE j SET pack_count = (SELECT COUNT(*) FROM intellidoc.pack p WHERE p.job_id = j.job_id)
FROM intellidoc.job j WHERE j.pack_count IS NULL;
UPDATE j SET page_count = COALESCE((SELECT SUM(p.page_count) FROM intellidoc.pack p WHERE p.job_id = j.job_id), 0)
FROM intellidoc.job j WHERE j.page_count IS NULL;
GO
ALTER TABLE intellidoc.job ALTER COLUMN pack_count INT NOT NULL;
ALTER TABLE intellidoc.job ALTER COLUMN page_count INT NOT NULL;
GO

-- Values with a fixed range. Prices, weights, sizes and counts are never negative, and a "from"/"to" pair is the right way round.
-- The ranges are the ones the API already enforces, so they only matter for a change made around the API (or a bug in it).
ALTER TABLE intellidoc.postal_format ADD CONSTRAINT ck_postal_format_limits CHECK (
    rank_order >= 1 AND max_weight_g >= 0 AND (max_thickness_mm IS NULL OR max_thickness_mm > 0) AND (max_sheets IS NULL OR max_sheets >= 0));
ALTER TABLE intellidoc.postal_rate ADD CONSTRAINT ck_postal_rate_values CHECK (
    min_weight_g >= 0 AND (cost IS NULL OR cost >= 0) AND (sell_price IS NULL OR sell_price >= 0));
ALTER TABLE intellidoc.stock_item ADD CONSTRAINT ck_stock_item_values CHECK (
    weight_g >= 0 AND thickness_mm >= 0
    AND (max_sheets IS NULL OR max_sheets >= 0) AND (capacity_mm IS NULL OR capacity_mm >= 0)
    AND (width_mm IS NULL OR width_mm >= 0) AND (height_mm IS NULL OR height_mm >= 0)
    AND (window_width_mm IS NULL OR window_width_mm >= 0) AND (window_height_mm IS NULL OR window_height_mm >= 0)
    AND (cost_price IS NULL OR cost_price >= 0) AND (sell_price IS NULL OR sell_price >= 0));
ALTER TABLE intellidoc.job ADD CONSTRAINT ck_job_counts CHECK (pack_count >= 0 AND page_count >= 0 AND pdf_alert_count >= 0);
ALTER TABLE intellidoc.address_line ADD CONSTRAINT ck_address_line_no CHECK (line_no >= 1);
ALTER TABLE intellidoc.batch ADD CONSTRAINT ck_batch_count CHECK (mailpiece_count >= 0);
ALTER TABLE intellidoc.batch_insert ADD CONSTRAINT ck_batch_insert_qty CHECK (quantity >= 0);
ALTER TABLE intellidoc.batch_file ADD CONSTRAINT ck_batch_file_counts CHECK (
    mailpiece_count >= 0 AND page_count >= 0 AND (first_sequence IS NULL OR first_sequence >= 1)
    AND (last_sequence IS NULL OR last_sequence >= 1) AND (first_sequence IS NULL OR last_sequence IS NULL OR last_sequence >= first_sequence));
ALTER TABLE intellidoc.mailpiece ADD CONSTRAINT ck_mailpiece_counts CHECK (
    pack_count >= 0 AND page_count >= 0 AND sheet_count >= 0 AND (weight_g IS NULL OR weight_g >= 0) AND (thickness_mm IS NULL OR thickness_mm >= 0));
ALTER TABLE intellidoc.pack ADD CONSTRAINT ck_pack_counts CHECK (
    start_page >= 1 AND sheet_count >= 0 AND attachment_count >= 0
    AND (colour_pages IS NULL OR colour_pages >= 0) AND (mono_pages IS NULL OR mono_pages >= 0) AND (blank_pages IS NULL OR blank_pages >= 0)
    AND (output_start_page IS NULL OR output_start_page >= 1)
    AND (output_end_page IS NULL OR output_start_page IS NULL OR output_end_page >= output_start_page));
ALTER TABLE intellidoc.pack_insert ADD CONSTRAINT ck_pack_insert_qty CHECK (quantity >= 0);
ALTER TABLE intellidoc.activity ADD CONSTRAINT ck_activity_counts CHECK (
    (step_done IS NULL OR step_done >= 0) AND (step_total IS NULL OR step_total >= 0) AND (bytes IS NULL OR bytes >= 0));
-- Costs and sell prices of a costing model are never negative; the adjustment columns may be (a discount), and so may a price line's amounts (an adjustment line).
ALTER TABLE intellidoc.costing_model_rate ADD CONSTRAINT ck_cmr_prices CHECK (cost >= 0 AND sell_price >= 0);
ALTER TABLE intellidoc.costing_model_envelope ADD CONSTRAINT ck_cme_prices CHECK (cost >= 0 AND sell_price >= 0);
ALTER TABLE intellidoc.mailpiece_price_line ADD CONSTRAINT ck_mpl_quantity CHECK (quantity >= 0);
GO

/* ===========================================================================
   18. CHARGE LIST (migration 0006)
   Plan 1.5. The charge codes as a table that costing and price lines point at.
   =========================================================================== */
-- The charges a costing model can carry. Until now the list lived in a CHECK on costing_model_rate and nowhere else (mailpiece_price_line had none), so adding
-- a charge meant changing a constraint; and the labels and groups reports show were only in the application. One table now holds all of it.
CREATE TABLE intellidoc.charge (
    charge_code  NVARCHAR(50)  NOT NULL CONSTRAINT pk_charge PRIMARY KEY,
    label        NVARCHAR(100) NOT NULL,
    charge_group NVARCHAR(50)  NOT NULL,
    sort_order   INT           NOT NULL,
    is_sell_only BIT           NOT NULL CONSTRAINT df_charge_sell_only DEFAULT (0),   -- adjustments: no cost, and not themselves adjusted
    CONSTRAINT uq_charge_order UNIQUE (sort_order)
);
GO
INSERT INTO intellidoc.charge (charge_code, label, charge_group, sort_order, is_sell_only) VALUES
    (N'HPOD',                          N'H-POD processing',                                   N'Print', 1, 0),
    (N'PROCESSING',                    N'Processing',                                         N'Print', 2, 0),
    (N'ADDRESS_MATCHING',              N'Address matching (per merged pack)',                 N'Print', 3, 0),
    (N'PAPER_SHEET',                   N'Paper (per sheet)',                                  N'Print', 4, 0),
    (N'COLOUR_PAGE',                   N'Colour page',                                        N'Print', 5, 0),
    (N'MONO_PAGE',                     N'Mono page',                                          N'Print', 6, 0),
    (N'BLANK_PAGE',                    N'Blank page',                                         N'Print', 7, 0),
    (N'INSERT',                        N'Insert (each)',                                      N'Enclosing and inserts', 8, 0),
    (N'MACHINE_ENCLOSING_SETUP',       N'Machine enclosing: setup',                           N'Enclosing and inserts', 9, 0),
    (N'MACHINE_ENCLOSING_SHEET',       N'Machine enclosing: each extra sheet',                N'Enclosing and inserts', 10, 0),
    (N'HAND_ENCLOSING_SETUP',          N'Hand enclosing: setup',                              N'Enclosing and inserts', 11, 0),
    (N'HAND_ENCLOSING_SHEET',          N'Hand enclosing: each extra sheet',                   N'Enclosing and inserts', 12, 0),
    (N'BAGGING',                       N'Bagging',                                            N'Enclosing and inserts', 13, 0),
    (N'OVERSTICKERING',                N'Overstickering',                                     N'Enclosing and inserts', 14, 0),
    (N'ADJUSTMENT',                    N'General adjustment (sell price only)',               N'Adjustments', 15, 1),
    (N'HAND_SMALL_BATCH_ADJUSTMENT',   N'Small batch adjustment (sell price only)',           N'Adjustments', 16, 1),
    (N'HAND_LETTER_ADJUSTMENT',        N'Letter format adjustment (sell price only)',         N'Adjustments', 17, 1),
    (N'HAND_LARGE_LETTER_ADJUSTMENT',  N'Large letter format adjustment (sell price only)',   N'Adjustments', 18, 1),
    -- on a mailpiece's price lines only: the outer envelope's price comes from the model's envelope rows, not from a charge a model carries
    (N'ENVELOPE',                      N'Outer envelope',                                     N'Enclosing and inserts', 19, 0);
GO
-- Price lines already stored with a code that is not in the list (there should be none) are added rather than lost.
INSERT INTO intellidoc.charge (charge_code, label, charge_group, sort_order)
SELECT l.charge_code, MIN(l.label), N'Other', 1000 + ROW_NUMBER() OVER (ORDER BY l.charge_code)
FROM intellidoc.mailpiece_price_line l
WHERE NOT EXISTS (SELECT 1 FROM intellidoc.charge c WHERE c.charge_code = l.charge_code)
GROUP BY l.charge_code;
GO
ALTER TABLE intellidoc.costing_model_rate DROP CONSTRAINT ck_cmr_code;
-- A foreign key needs both columns the same length (SQL Server error 1753), and this one was NVARCHAR(40); widen it to match the charge table. It is part of the primary key, so the key is dropped and put back.
ALTER TABLE intellidoc.costing_model_rate DROP CONSTRAINT pk_costing_model_rate;
ALTER TABLE intellidoc.costing_model_rate ALTER COLUMN charge_code NVARCHAR(50) NOT NULL;
ALTER TABLE intellidoc.costing_model_rate ADD CONSTRAINT pk_costing_model_rate PRIMARY KEY (costing_model_id, charge_code);
ALTER TABLE intellidoc.costing_model_rate ADD CONSTRAINT fk_cmr_charge FOREIGN KEY (charge_code) REFERENCES intellidoc.charge (charge_code);
ALTER TABLE intellidoc.mailpiece_price_line ADD CONSTRAINT fk_mpl_charge FOREIGN KEY (charge_code) REFERENCES intellidoc.charge (charge_code);
GO
-- (Price lines get an index of their own here, as migration 0003 does for the others; costing_model_rate gets one in 0010, because charge_code is the second column of its primary key.)
CREATE INDEX ix_mailpiece_price_line_charge ON intellidoc.mailpiece_price_line (charge_code);
GO

/* ===========================================================================
   19. RECIPIENT SEARCH INDEXES (migration 0007)
   Plan 1.6. See the migration for what was reviewed and why.
   =========================================================================== */
-- Recipient search (the Recipients page and the batch screens).
-- Reviewed against the queries in api/src/recipients/mssqlStore.ts:
--  * Looking at one batch (m.batch_id = @batch) had no usable index: the only one starting with batch_id is the unique one on (batch_id, sequence_number),
--    which is filtered to rows that have a sequence number, so the optimiser cannot use it for a plain batch_id test.
--  * "Released since" and the newest-first order read pack.release_date for every pack of each mailpiece; the index on pack.mailpiece_id did not carry it.
-- Not changed, deliberately: name and address matching is "contains" (LIKE '%text%'), which no ordinary index can serve. The search is already narrowed by the
-- customer tree, batch, date, GUID or reference first, and address_line's primary key (address_id, line_no) makes each per-address lookup a seek. Making a bare
-- "contains" search fast would take full-text search, which is an open question in the build plan (it also changes what matches).
CREATE INDEX ix_mailpiece_batch ON intellidoc.mailpiece (batch_id);
GO
DROP INDEX ix_pack_mailpiece ON intellidoc.pack;
CREATE INDEX ix_pack_mailpiece ON intellidoc.pack (mailpiece_id) INCLUDE (release_date);
GO

/* ===========================================================================
   20. USERS (migration 0008)
   Plan 2.1. See the migration for the details.
   =========================================================================== */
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

/* ===========================================================================
   21. HISTORY OF CONFIGURATION (migration 0009)
   Plan 2.2. System-versioned tables; see the migration for the details.
   =========================================================================== */
DECLARE @tables TABLE (n SYSNAME NOT NULL);
INSERT INTO @tables (n) VALUES (N'account'),(N'stock_item'),(N'account_envelope'),(N'costing_model'),(N'costing_model_rate'),(N'costing_model_envelope'),(N'costing_model_postage'),(N'postal_rate'),(N'settings');

-- How long history is kept. SQL Server 2017 and later (database compatibility 140 or higher) can delete old history itself; on 2016 there is no such setting
-- and history is kept until someone removes it by hand (see db/README.md).
DECLARE @retention NVARCHAR(100) = N'';
IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) >= 14
    EXEC sys.sp_executesql
        N'SELECT @r = CASE WHEN compatibility_level >= 140 AND is_temporal_history_retention_enabled = 1 THEN N'', HISTORY_RETENTION_PERIOD = 7 YEARS'' ELSE N'''' END FROM sys.databases WHERE database_id = DB_ID()',
        N'@r NVARCHAR(100) OUTPUT', @r = @retention OUTPUT;

DECLARE @n SYSNAME, @sql NVARCHAR(MAX);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT n FROM @tables ORDER BY n;
OPEN c; FETCH NEXT FROM c INTO @n;
WHILE @@FETCH_STATUS = 0
BEGIN
    -- hidden period columns: SELECT * and INSERT without a column list behave as before
    SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@n) + N' ADD
        sys_start DATETIME2(7) GENERATED ALWAYS AS ROW START HIDDEN NOT NULL CONSTRAINT ' + QUOTENAME(N'df_' + @n + N'_sys_start') + N' DEFAULT (SYSUTCDATETIME()),
        sys_end   DATETIME2(7) GENERATED ALWAYS AS ROW END   HIDDEN NOT NULL CONSTRAINT ' + QUOTENAME(N'df_' + @n + N'_sys_end') + N' DEFAULT (CONVERT(DATETIME2(7), ''9999-12-31 23:59:59.9999999'')),
        PERIOD FOR SYSTEM_TIME (sys_start, sys_end);';
    EXEC sys.sp_executesql @sql;
    SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@n) + N' SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = intellidoc.' + QUOTENAME(@n + N'_history') + @retention + N'));';
    EXEC sys.sp_executesql @sql;
    FETCH NEXT FROM c INTO @n;
END;
CLOSE c; DEALLOCATE c;
GO

/* ===========================================================================
   22. CHARGE FOREIGN KEY INDEX (migration 0010)
   =========================================================================== */
CREATE INDEX ix_costing_model_rate_charge ON intellidoc.costing_model_rate (charge_code);
GO

/* ===========================================================================
   23. RETENTION SETTINGS (migration 0011)
   =========================================================================== */
ALTER TABLE intellidoc.settings ADD
    history_retention_years   INT NOT NULL CONSTRAINT df_settings_hist_years DEFAULT (7),
    recipient_retention_years INT NOT NULL CONSTRAINT df_settings_recip_years DEFAULT (7);
GO
ALTER TABLE intellidoc.settings ADD CONSTRAINT ck_settings_retention CHECK (history_retention_years BETWEEN 1 AND 50 AND recipient_retention_years BETWEEN 1 AND 50);
GO
CREATE PROCEDURE intellidoc.apply_history_retention @years INT
WITH EXECUTE AS OWNER
AS
BEGIN
    SET NOCOUNT ON;
    IF @years IS NULL OR @years < 1 OR @years > 50 THROW 50001, N'History retention must be a whole number of years from 1 to 50.', 1;
    DECLARE @supported BIT = 0;
    IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) >= 14
        EXEC sys.sp_executesql
            N'SELECT @r = CASE WHEN compatibility_level >= 140 AND is_temporal_history_retention_enabled = 1 THEN 1 ELSE 0 END FROM sys.databases WHERE database_id = DB_ID()',
            N'@r BIT OUTPUT', @r = @supported OUTPUT;
    IF @supported = 1
    BEGIN
        DECLARE @sql NVARCHAR(MAX) = N'';
        SELECT @sql += N'ALTER TABLE intellidoc.' + QUOTENAME(name) + N' SET (SYSTEM_VERSIONING = ON (HISTORY_RETENTION_PERIOD = ' + CAST(@years AS NVARCHAR(10)) + N' YEARS));'
        FROM sys.tables WHERE schema_id = SCHEMA_ID(N'intellidoc') AND temporal_type = 2 ORDER BY name;
        EXEC sys.sp_executesql @sql;
    END;
    SELECT @supported AS applied;   -- 1 = the tables now keep history for @years; 0 = this server cannot do that
END;
GO

/* ===========================================================================
   24. RECIPIENT PURGE (migration 0012)
   Plan 2.3. See the migration for the details.
   =========================================================================== */
ALTER TABLE intellidoc.account ADD recipient_retention_years INT NULL;
ALTER TABLE intellidoc.address ADD purged_at DATETIME2(0) NULL;
GO
ALTER TABLE intellidoc.account ADD CONSTRAINT ck_account_retention CHECK (recipient_retention_years IS NULL OR recipient_retention_years BETWEEN 1 AND 50);
GO
-- Addresses that are due: not yet purged, and nothing that uses them is still inside its retention period.
CREATE VIEW intellidoc.v_address_expired AS
SELECT a.address_id
FROM intellidoc.address a
WHERE a.purged_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM intellidoc.mailpiece m
                  JOIN intellidoc.job j ON j.job_id = m.job_id
                  JOIN intellidoc.account c ON c.account_id = m.account_id
                  CROSS JOIN intellidoc.settings s
                  WHERE m.address_id = a.address_id
                    AND DATEADD(YEAR, COALESCE(c.recipient_retention_years, s.recipient_retention_years), j.export_date) >= SYSUTCDATETIME())
  AND NOT EXISTS (SELECT 1 FROM intellidoc.pack p
                  JOIN intellidoc.job j ON j.job_id = p.job_id
                  JOIN intellidoc.account c ON c.account_id = p.account_id
                  CROSS JOIN intellidoc.settings s
                  WHERE p.address_id = a.address_id
                    AND DATEADD(YEAR, COALESCE(c.recipient_retention_years, s.recipient_retention_years), j.export_date) >= SYSUTCDATETIME());
GO
CREATE PROCEDURE intellidoc.purge_recipient_data @batch INT = 5000, @preview BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    IF @batch IS NULL OR @batch < 1 THROW 50002, N'The batch size must be 1 or more.', 1;
    CREATE TABLE #due (address_id BIGINT NOT NULL PRIMARY KEY);
    INSERT INTO #due (address_id) SELECT TOP (CASE WHEN @preview = 1 THEN 2147483647 ELSE @batch END) address_id FROM intellidoc.v_address_expired;
    IF @preview = 1
    BEGIN
        SELECT (SELECT COUNT(*) FROM #due) AS addresses,
               (SELECT COUNT(*) FROM intellidoc.address_line l JOIN #due d ON d.address_id = l.address_id WHERE l.line_no > 1) AS lines_removed;
        RETURN;
    END;
    DECLARE @addresses INT = 0, @lines INT = 0;
    BEGIN TRANSACTION;
    CREATE TABLE #done (address_id BIGINT NOT NULL PRIMARY KEY);
    -- the test is made again on each row as it is changed, so an address a job has just started to use is left alone
    UPDATE a SET purged_at = SYSUTCDATETIME(),
                 address_hash = LOWER(CONVERT(CHAR(64), HASHBYTES('SHA2_256', CONCAT(CONVERT(NVARCHAR(36), NEWID()), a.address_id)), 2))
    OUTPUT inserted.address_id INTO #done (address_id)
    FROM intellidoc.address a JOIN #due d ON d.address_id = a.address_id
    WHERE a.purged_at IS NULL AND EXISTS (SELECT 1 FROM intellidoc.v_address_expired v WHERE v.address_id = a.address_id);
    SET @addresses = @@ROWCOUNT;
    DELETE l FROM intellidoc.address_line l JOIN #done x ON x.address_id = l.address_id WHERE l.line_no > 1;
    SET @lines = @@ROWCOUNT;
    IF @addresses > 0
        INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary)
        VALUES (N'system', N'recipient_purge', 0, CONCAT(N'Removed the address lines after the name from ', @addresses, N' address(es) past their retention period (', @lines, N' line(s))'));
    COMMIT TRANSACTION;
    SELECT @addresses AS addresses, @lines AS lines_removed;
END;
GO

/* ===========================================================================
   25. DOCKETING (migration 0013)
   =========================================================================== */
-- 1. Docketed replaces Despatched -----------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.batch DROP CONSTRAINT ck_batch_status;
ALTER TABLE intellidoc.batch_event DROP CONSTRAINT ck_batch_event_type;
GO
DISABLE TRIGGER intellidoc.trg_batch_status_gate ON intellidoc.batch;
UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE current_status = N'Despatched';
ENABLE TRIGGER intellidoc.trg_batch_status_gate ON intellidoc.batch;
UPDATE intellidoc.batch_event SET event_type = N'Docketed' WHERE event_type = N'Despatched';
GO
ALTER TABLE intellidoc.batch ADD CONSTRAINT ck_batch_status CHECK (current_status IN (N'Created', N'Printed', N'Enclosed', N'Docketed', N'Cancelled'));
ALTER TABLE intellidoc.batch_event ADD CONSTRAINT ck_batch_event_type CHECK (event_type IN (N'Created', N'Printed', N'Enclosed', N'Docketed', N'Cancelled'));
GO
ALTER TRIGGER intellidoc.trg_batch_event_gate ON intellidoc.batch_event AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 FROM inserted AS i
               INNER JOIN intellidoc.batch AS b ON b.batch_id = i.batch_id
               INNER JOIN intellidoc.job AS j ON j.job_id = b.job_id
               WHERE i.event_type IN (N'Printed', N'Enclosed', N'Docketed') AND j.status <> N'Received')
        THROW 50001, N'Production gate: a batch cannot be printed, enclosed or docketed until the PDF of its job has been received.', 1;
END;
GO
ALTER TRIGGER intellidoc.trg_batch_status_gate ON intellidoc.batch AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF UPDATE(current_status)
       AND EXISTS (SELECT 1 FROM inserted AS i
                   INNER JOIN deleted AS d ON d.batch_id = i.batch_id
                   INNER JOIN intellidoc.job AS j ON j.job_id = i.job_id
                   WHERE i.current_status <> d.current_status AND i.current_status IN (N'Printed', N'Enclosed', N'Docketed') AND j.status <> N'Received')
        THROW 50001, N'Production gate: a batch cannot be printed, enclosed or docketed until the PDF of its job has been received.', 1;
END;
GO

-- 2. Bank holidays --------------------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE intellidoc.bank_holiday (
    holiday_date DATE          NOT NULL CONSTRAINT pk_bank_holiday PRIMARY KEY,
    name         NVARCHAR(100) NOT NULL
);
GO
INSERT INTO intellidoc.bank_holiday (holiday_date, name) VALUES
    ('2026-01-01', N'New Year''s Day'), ('2026-04-03', N'Good Friday'), ('2026-04-06', N'Easter Monday'), ('2026-05-04', N'Early May bank holiday'),
    ('2026-05-25', N'Spring bank holiday'), ('2026-08-31', N'Summer bank holiday'), ('2026-12-25', N'Christmas Day'), ('2026-12-28', N'Boxing Day (substitute day)'),
    ('2027-01-01', N'New Year''s Day'), ('2027-03-26', N'Good Friday'), ('2027-03-29', N'Easter Monday'), ('2027-05-03', N'Early May bank holiday'),
    ('2027-05-31', N'Spring bank holiday'), ('2027-08-30', N'Summer bank holiday'), ('2027-12-27', N'Christmas Day (substitute day)'), ('2027-12-28', N'Boxing Day (substitute day)');
GO

-- The next day after @from that is a Monday to Friday and not a bank holiday. (1 January 1900 was a Monday, so the remainder is 0 for Monday and 5 and 6 for the weekend.)
CREATE FUNCTION intellidoc.next_working_day (@from DATE) RETURNS DATE
AS
BEGIN
    DECLARE @d DATE = DATEADD(DAY, 1, @from), @n INT = 0;
    WHILE @n < 31 AND (DATEDIFF(DAY, '19000101', @d) % 7 >= 5 OR EXISTS (SELECT 1 FROM intellidoc.bank_holiday WHERE holiday_date = @d))
        SELECT @d = DATEADD(DAY, 1, @d), @n = @n + 1;
    RETURN @d;
END;
GO

-- The posting day of a batch made at @at (UTC): that day in UK time for a same-day service, else the next working day.
CREATE FUNCTION intellidoc.mailing_date (@at DATETIME2(0), @same_day BIT) RETURNS DATE
AS
BEGIN
    DECLARE @day DATE = CAST((@at AT TIME ZONE 'UTC') AT TIME ZONE 'GMT Standard Time' AS DATE);
    RETURN CASE WHEN @same_day = 1 THEN @day ELSE intellidoc.next_working_day(@day) END;
END;
GO

-- 3. batch.mailing_date ---------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.batch ADD mailing_date DATE NULL;
GO
UPDATE b SET mailing_date = intellidoc.mailing_date(j.export_date, a.is_same_day_service)
FROM intellidoc.batch b
INNER JOIN intellidoc.job j ON j.job_id = b.job_id
INNER JOIN intellidoc.account a ON a.account_id = b.account_id;
GO
ALTER TABLE intellidoc.batch ALTER COLUMN mailing_date DATE NOT NULL;
ALTER TABLE intellidoc.batch ADD CONSTRAINT df_batch_mailing DEFAULT (CAST(SYSUTCDATETIME() AS DATE)) FOR mailing_date;
GO
CREATE INDEX ix_batch_mailing ON intellidoc.batch (mailing_date, current_status);
GO

-- 4. Files the docketing makes --------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE intellidoc.docket_file (
    docket_file_id    BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_docket_file PRIMARY KEY,
    kind              NVARCHAR(30)  NOT NULL,      -- what the file is
    posting_date      DATE          NOT NULL,
    postal_provider_id INT          NULL CONSTRAINT fk_docket_file_provider REFERENCES intellidoc.postal_provider (postal_provider_id),
    postal_service_id INT           NULL CONSTRAINT fk_docket_file_service REFERENCES intellidoc.postal_service (postal_service_id),
    batch_id          BIGINT        NULL CONSTRAINT fk_docket_file_batch REFERENCES intellidoc.batch (batch_id),
    file_name         NVARCHAR(260) NOT NULL,      -- the name inside the folder for its kind
    created_at        DATETIME2(0)  NOT NULL CONSTRAINT df_docket_file_at DEFAULT (SYSUTCDATETIME()),
    created_by        NVARCHAR(100) NULL,          -- NULL = the watcher
    emailed_at        DATETIME2(0)  NULL,
    CONSTRAINT ck_docket_file_kind CHECK (kind IN (N'MailingSummary', N'InternationalDocket', N'SignedForData', N'TrackedData', N'RecordedData'))
);
GO
CREATE INDEX ix_docket_file_date ON intellidoc.docket_file (posting_date, kind);
CREATE INDEX ix_docket_file_provider ON intellidoc.docket_file (postal_provider_id);
CREATE INDEX ix_docket_file_service ON intellidoc.docket_file (postal_service_id);
CREATE INDEX ix_docket_file_batch ON intellidoc.docket_file (batch_id);
GO

-- 5. Who the docket e-mails go to -----------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.settings ADD dockets_recipients NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_dockets_to DEFAULT (N'');
GO

/* ===========================================================================
   26. DOCKET SCHEDULE (migration 0014)
   =========================================================================== */
ALTER TABLE intellidoc.settings ADD dockets_automatic BIT NOT NULL CONSTRAINT df_settings_dockets_auto DEFAULT (0);
ALTER TABLE intellidoc.settings ADD dockets_send_hour TINYINT NOT NULL CONSTRAINT df_settings_dockets_hour DEFAULT (17);
GO
ALTER TABLE intellidoc.settings ADD CONSTRAINT ck_settings_dockets_hour CHECK (dockets_send_hour BETWEEN 0 AND 23);
GO

/* ===========================================================================
   27. DOCKET DATA FOLDERS (migration 0015)
   =========================================================================== */
ALTER TABLE intellidoc.settings ADD dockets_tracked_folder  NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dockets_tracked  DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD dockets_recorded_folder NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dockets_recorded DEFAULT (N'');
GO

/* ===========================================================================
   28. MRDF READ-BACK (migration 0016)
   =========================================================================== */
CREATE TABLE intellidoc.mrdf_file (
    mrdf_file_id  BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_mrdf_file PRIMARY KEY,
    batch_id      BIGINT        NOT NULL CONSTRAINT fk_mrdf_file_batch REFERENCES intellidoc.batch (batch_id),
    kind          NVARCHAR(10)  NOT NULL,
    file_name     NVARCHAR(260) NOT NULL,
    file_modified DATETIME2(0)  NULL,          -- when the file was last written (UTC)
    record_count  INT           NOT NULL CONSTRAINT df_mrdf_file_count DEFAULT (0),
    read_at       DATETIME2(0)  NOT NULL CONSTRAINT df_mrdf_file_read DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT uq_mrdf_file UNIQUE (batch_id, kind),
    CONSTRAINT ck_mrdf_file_kind CHECK (kind IN (N'Lock', N'Output', N'Select'))
);
GO
CREATE TABLE intellidoc.mrdf_output_record (
    mrdf_output_record_id BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_mrdf_output_record PRIMARY KEY,
    mrdf_file_id          BIGINT        NOT NULL CONSTRAINT fk_mrdf_out_file REFERENCES intellidoc.mrdf_file (mrdf_file_id) ON DELETE CASCADE,
    batch_id              BIGINT        NOT NULL CONSTRAINT fk_mrdf_out_batch REFERENCES intellidoc.batch (batch_id),
    mailpiece_id          BIGINT        NULL CONSTRAINT fk_mrdf_out_mailpiece REFERENCES intellidoc.mailpiece (mailpiece_id),
    sequence_number       INT           NOT NULL,    -- PieceID
    account_identifier    NVARCHAR(20)  NOT NULL,
    machine_id            NVARCHAR(10)  NOT NULL,
    operator_id           NVARCHAR(10)  NOT NULL,
    mailpiece_status      NVARCHAR(10)  NOT NULL,    -- Good | Bad
    disposition           NVARCHAR(1)   NOT NULL,
    disposition_text      NVARCHAR(25)  NOT NULL,
    cause_bin             NVARCHAR(4)   NOT NULL,
    cause_bin_text        NVARCHAR(20)  NOT NULL,
    status_source         NVARCHAR(25)  NOT NULL,
    exit_location         NVARCHAR(25)  NOT NULL,
    inserted_at           DATETIME2(0)  NULL,        -- as the inserter wrote it (local time, no zone)
    mode                  NVARCHAR(20)  NOT NULL,
    CONSTRAINT uq_mrdf_out_piece UNIQUE (mrdf_file_id, sequence_number)
);
GO
CREATE INDEX ix_mrdf_out_batch ON intellidoc.mrdf_output_record (batch_id, sequence_number);
CREATE INDEX ix_mrdf_out_mailpiece ON intellidoc.mrdf_output_record (mailpiece_id) WHERE mailpiece_id IS NOT NULL;
GO
CREATE TABLE intellidoc.mrdf_select_record (
    mrdf_select_record_id BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_mrdf_select_record PRIMARY KEY,
    mrdf_file_id          BIGINT        NOT NULL CONSTRAINT fk_mrdf_sel_file REFERENCES intellidoc.mrdf_file (mrdf_file_id) ON DELETE CASCADE,
    batch_id              BIGINT        NOT NULL CONSTRAINT fk_mrdf_sel_batch REFERENCES intellidoc.batch (batch_id),
    mailpiece_id          BIGINT        NULL CONSTRAINT fk_mrdf_sel_mailpiece REFERENCES intellidoc.mailpiece (mailpiece_id),
    sequence_number       INT           NOT NULL,    -- PieceID
    account_identifier    NVARCHAR(20)  NOT NULL,
    mailpiece_status      NVARCHAR(10)  NOT NULL,
    disposition           NVARCHAR(1)   NOT NULL,
    disposition_text      NVARCHAR(25)  NOT NULL,
    cause_bin             NVARCHAR(4)   NOT NULL,
    cause_bin_text        NVARCHAR(20)  NOT NULL,
    reprint_index         NVARCHAR(20)  NOT NULL,
    mrdf_name             NVARCHAR(15)  NOT NULL,
    CONSTRAINT uq_mrdf_sel_piece UNIQUE (mrdf_file_id, sequence_number)
);
GO
CREATE INDEX ix_mrdf_sel_batch ON intellidoc.mrdf_select_record (batch_id, sequence_number);
CREATE INDEX ix_mrdf_sel_mailpiece ON intellidoc.mrdf_select_record (mailpiece_id) WHERE mailpiece_id IS NOT NULL;
GO

/* ===========================================================================
   29. SPOILS RUNS (migration 0017)
   =========================================================================== */
CREATE TABLE intellidoc.spoils_run (
    spoils_run_id   BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_spoils_run PRIMARY KEY,
    batch_id        BIGINT        NOT NULL CONSTRAINT fk_spoils_run_batch REFERENCES intellidoc.batch (batch_id),
    run_number      INT           NOT NULL,           -- 1, 2, ... for the batch
    mailpiece_count INT           NOT NULL,
    page_count      INT           NOT NULL,
    created_at      DATETIME2(0)  NOT NULL CONSTRAINT df_spoils_run_created DEFAULT (SYSUTCDATETIME()),
    created_by      NVARCHAR(100) NULL,               -- NULL = the watcher
    CONSTRAINT uq_spoils_run UNIQUE (batch_id, run_number),
    CONSTRAINT ck_spoils_run_number CHECK (run_number >= 1)
);
GO
CREATE TABLE intellidoc.spoils_run_file (
    spoils_run_id  BIGINT        NOT NULL CONSTRAINT fk_spoils_file_run REFERENCES intellidoc.spoils_run (spoils_run_id) ON DELETE CASCADE,
    segment_number INT           NOT NULL,
    file_name      NVARCHAR(260) NOT NULL,
    CONSTRAINT pk_spoils_run_file PRIMARY KEY (spoils_run_id, segment_number)
);
GO
CREATE TABLE intellidoc.spoils_run_mailpiece (
    spoils_run_id   BIGINT NOT NULL CONSTRAINT fk_spoils_mp_run REFERENCES intellidoc.spoils_run (spoils_run_id) ON DELETE CASCADE,
    mailpiece_id    BIGINT NOT NULL CONSTRAINT fk_spoils_mp_mailpiece REFERENCES intellidoc.mailpiece (mailpiece_id),
    batch_id        BIGINT NOT NULL CONSTRAINT fk_spoils_mp_batch REFERENCES intellidoc.batch (batch_id),
    sequence_number INT    NOT NULL,
    CONSTRAINT pk_spoils_run_mailpiece PRIMARY KEY (spoils_run_id, mailpiece_id),
    CONSTRAINT uq_spoils_mailpiece UNIQUE (mailpiece_id)   -- a mailpiece is reprinted once; a second spoil of the reprint is made by hand
);
GO
CREATE INDEX ix_spoils_mp_batch ON intellidoc.spoils_run_mailpiece (batch_id);
GO

/* ===========================================================================
   30. SPOILS DOCKETING (migration 0018)
   =========================================================================== */
ALTER TABLE intellidoc.spoils_run ADD docketed_at DATETIME2(0) NULL;
ALTER TABLE intellidoc.spoils_run ADD docketed_by NVARCHAR(100) NULL;
GO
CREATE INDEX ix_spoils_run_docketed ON intellidoc.spoils_run (docketed_at) WHERE docketed_at IS NOT NULL;
GO

/* ===========================================================================
   31. DOCUWARE ARCHIVE SETTINGS (migration 0019)
   =========================================================================== */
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

/* ===========================================================================
   32. DOCUWARE CABINET FIELDS (migration 0020)
   =========================================================================== */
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

/* ===========================================================================
   33. MAILPIECE ARCHIVE (migration 0021)
   =========================================================================== */
CREATE TABLE intellidoc.mailpiece_archive (
    mailpiece_id         BIGINT        NOT NULL CONSTRAINT pk_mailpiece_archive PRIMARY KEY CONSTRAINT fk_mailpiece_archive_mp REFERENCES intellidoc.mailpiece (mailpiece_id),
    docuware_document_id NVARCHAR(50)  NULL,
    archived_at          DATETIME2(0)  NULL,
    attempts             INT           NOT NULL CONSTRAINT df_mailpiece_archive_attempts DEFAULT (0),
    last_attempt_at      DATETIME2(0)  NULL,
    last_error           NVARCHAR(1000) NULL,
    CONSTRAINT ck_mailpiece_archive_done CHECK (archived_at IS NULL OR docuware_document_id IS NOT NULL)
);
GO

/* ===========================================================================
   34. BANK HOLIDAYS 2028 (migration 0022)
   =========================================================================== */
INSERT INTO intellidoc.bank_holiday (holiday_date, name)
SELECT v.holiday_date, v.name
FROM (VALUES
    (CAST('2028-01-03' AS DATE), N'New Year''s Day (substitute day)'), (CAST('2028-04-14' AS DATE), N'Good Friday'), (CAST('2028-04-17' AS DATE), N'Easter Monday'),
    (CAST('2028-05-01' AS DATE), N'Early May bank holiday'), (CAST('2028-05-29' AS DATE), N'Spring bank holiday'), (CAST('2028-08-28' AS DATE), N'Summer bank holiday'),
    (CAST('2028-12-25' AS DATE), N'Christmas Day'), (CAST('2028-12-26' AS DATE), N'Boxing Day')
) AS v (holiday_date, name)
WHERE NOT EXISTS (SELECT 1 FROM intellidoc.bank_holiday b WHERE b.holiday_date = v.holiday_date);
GO

/* ===========================================================================
   35. PURGE OLD HISTORY (migration 0023)
   =========================================================================== */
CREATE PROCEDURE intellidoc.purge_old_history @preview BIT = 0
WITH EXECUTE AS OWNER
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @years INT = (SELECT history_retention_years FROM intellidoc.settings WHERE settings_id = 1);
    IF @years IS NULL OR @years < 1 THROW 50001, N'The history retention setting is missing.', 1;

    DECLARE @builtIn BIT = 0;
    IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) >= 14
        EXEC sys.sp_executesql
            N'SELECT @r = CASE WHEN compatibility_level >= 140 AND is_temporal_history_retention_enabled = 1 THEN 1 ELSE 0 END FROM sys.databases WHERE database_id = DB_ID()',
            N'@r BIT OUTPUT', @r = @builtIn OUTPUT;
    DECLARE @done TABLE (table_name SYSNAME NOT NULL, rows_removed BIGINT NOT NULL);
    IF @builtIn = 1 BEGIN SELECT table_name, rows_removed FROM @done; RETURN; END;

    DECLARE @cutoff DATETIME2(7) = DATEADD(YEAR, -@years, SYSUTCDATETIME());
    DECLARE @t SYSNAME, @h SYSNAME, @sql NVARCHAR(MAX), @n BIGINT;
    DECLARE c CURSOR LOCAL FAST_FORWARD FOR
        SELECT t.name, h.name FROM sys.tables t JOIN sys.tables h ON h.object_id = t.history_table_id
        WHERE t.schema_id = SCHEMA_ID(N'intellidoc') AND t.temporal_type = 2 ORDER BY t.name;
    OPEN c; FETCH NEXT FROM c INTO @t, @h;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        SET @sql = N'SELECT @n = COUNT_BIG(*) FROM intellidoc.' + QUOTENAME(@h) + N' WHERE sys_end < @cutoff';
        EXEC sys.sp_executesql @sql, N'@n BIGINT OUTPUT, @cutoff DATETIME2(7)', @n = @n OUTPUT, @cutoff = @cutoff;
        IF @n > 0
        BEGIN
            IF @preview = 0
            BEGIN
                BEGIN TRANSACTION;
                SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@t) + N' SET (SYSTEM_VERSIONING = OFF);'
                         + N'DELETE FROM intellidoc.' + QUOTENAME(@h) + N' WHERE sys_end < @cutoff;'
                         + N'ALTER TABLE intellidoc.' + QUOTENAME(@t) + N' SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = intellidoc.' + QUOTENAME(@h) + N'));';
                EXEC sys.sp_executesql @sql, N'@cutoff DATETIME2(7)', @cutoff = @cutoff;
                COMMIT TRANSACTION;
            END;
            INSERT INTO @done (table_name, rows_removed) VALUES (@t, @n);
        END;
        FETCH NEXT FROM c INTO @t, @h;
    END;
    CLOSE c; DEALLOCATE c;

    IF @preview = 0 AND EXISTS (SELECT 1 FROM @done)
        INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary)
        SELECT N'system', N'history_purge', 0, CONCAT(N'Removed ', SUM(rows_removed), N' old version(s) of rows from ', COUNT(*), N' history table(s), older than ', @years, N' year(s)') FROM @done;
    SELECT table_name, rows_removed FROM @done ORDER BY table_name;
END;
GO

/* ===========================================================================
   36. RETENTION IN MONTHS, AND NAMES AND POSTCODES (migration 0024)
   =========================================================================== */
-- settings ---------------------------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.settings ADD
    recipient_retention_months INT NOT NULL CONSTRAINT df_settings_recip_months DEFAULT (18),
    identity_retention_months  INT NOT NULL CONSTRAINT df_settings_ident_months DEFAULT (36);
GO
ALTER TABLE intellidoc.settings DROP CONSTRAINT ck_settings_retention;
ALTER TABLE intellidoc.settings DROP CONSTRAINT df_settings_recip_years;
ALTER TABLE intellidoc.settings DROP COLUMN recipient_retention_years;
GO
ALTER TABLE intellidoc.settings ADD CONSTRAINT ck_settings_retention CHECK (history_retention_years BETWEEN 1 AND 50 AND recipient_retention_months BETWEEN 1 AND 600 AND identity_retention_months BETWEEN 1 AND 600);
GO
-- accounts ---------------------------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.account ADD recipient_retention_months INT NULL;
GO
UPDATE intellidoc.account SET recipient_retention_months = recipient_retention_years * 12 WHERE recipient_retention_years IS NOT NULL;
ALTER TABLE intellidoc.account DROP CONSTRAINT ck_account_retention;
ALTER TABLE intellidoc.account DROP COLUMN recipient_retention_years;
GO
ALTER TABLE intellidoc.account ADD CONSTRAINT ck_account_retention CHECK (recipient_retention_months IS NULL OR recipient_retention_months BETWEEN 1 AND 600);
GO
-- addresses whose lines are due to go ----------------------------------------------------------------------------------------------------------------------------------
ALTER VIEW intellidoc.v_address_expired AS
SELECT a.address_id
FROM intellidoc.address a
WHERE a.purged_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM intellidoc.mailpiece m
                  JOIN intellidoc.job j ON j.job_id = m.job_id
                  JOIN intellidoc.account c ON c.account_id = m.account_id
                  CROSS JOIN intellidoc.settings s
                  WHERE m.address_id = a.address_id
                    AND DATEADD(MONTH, COALESCE(c.recipient_retention_months, s.recipient_retention_months), j.export_date) >= SYSUTCDATETIME())
  AND NOT EXISTS (SELECT 1 FROM intellidoc.pack p
                  JOIN intellidoc.job j ON j.job_id = p.job_id
                  JOIN intellidoc.account c ON c.account_id = p.account_id
                  CROSS JOIN intellidoc.settings s
                  WHERE p.address_id = a.address_id
                    AND DATEADD(MONTH, COALESCE(c.recipient_retention_months, s.recipient_retention_months), j.export_date) >= SYSUTCDATETIME());
GO
-- names and postcodes -------------------------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE intellidoc.address ADD identity_purged_at DATETIME2(0) NULL;
GO
-- Addresses whose lines have gone and whose name and postcode are now due: nothing that uses them is still inside the company's identity period.
CREATE VIEW intellidoc.v_address_identity_due AS
SELECT a.address_id
FROM intellidoc.address a
WHERE a.purged_at IS NOT NULL AND a.identity_purged_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM intellidoc.mailpiece m
                  JOIN intellidoc.job j ON j.job_id = m.job_id
                  CROSS JOIN intellidoc.settings s
                  WHERE m.address_id = a.address_id AND DATEADD(MONTH, s.identity_retention_months, j.export_date) >= SYSUTCDATETIME())
  AND NOT EXISTS (SELECT 1 FROM intellidoc.pack p
                  JOIN intellidoc.job j ON j.job_id = p.job_id
                  CROSS JOIN intellidoc.settings s
                  WHERE p.address_id = a.address_id AND DATEADD(MONTH, s.identity_retention_months, j.export_date) >= SYSUTCDATETIME());
GO
CREATE PROCEDURE intellidoc.purge_identity_data @batch INT = 5000, @preview BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    IF @batch IS NULL OR @batch < 1 THROW 50002, N'The batch size must be 1 or more.', 1;
    CREATE TABLE #due (address_id BIGINT NOT NULL PRIMARY KEY);
    INSERT INTO #due (address_id) SELECT TOP (CASE WHEN @preview = 1 THEN 2147483647 ELSE @batch END) address_id FROM intellidoc.v_address_identity_due;
    IF @preview = 1
    BEGIN
        SELECT (SELECT COUNT(*) FROM #due) AS addresses,
               (SELECT COUNT(*) FROM intellidoc.pack p JOIN #due d ON d.address_id = p.address_id WHERE p.recipient_first_name IS NOT NULL OR p.recipient_surname IS NOT NULL) AS packs_cleared;
        RETURN;
    END;
    DECLARE @addresses INT = 0, @packs INT = 0;
    BEGIN TRANSACTION;
    CREATE TABLE #done (address_id BIGINT NOT NULL PRIMARY KEY);
    -- the test is made again on each row as it is changed, so an address a job has just started to use is left alone
    UPDATE a SET identity_purged_at = SYSUTCDATETIME(), postcode = N''
    OUTPUT inserted.address_id INTO #done (address_id)
    FROM intellidoc.address a JOIN #due d ON d.address_id = a.address_id
    WHERE a.identity_purged_at IS NULL AND EXISTS (SELECT 1 FROM intellidoc.v_address_identity_due v WHERE v.address_id = a.address_id);
    SET @addresses = @@ROWCOUNT;
    UPDATE l SET text = N'' FROM intellidoc.address_line l JOIN #done x ON x.address_id = l.address_id WHERE l.line_no = 1;
    UPDATE p SET recipient_first_name = NULL, recipient_surname = NULL FROM intellidoc.pack p JOIN #done x ON x.address_id = p.address_id
    WHERE p.recipient_first_name IS NOT NULL OR p.recipient_surname IS NOT NULL;
    SET @packs = @@ROWCOUNT;
    IF @addresses > 0
        INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary)
        VALUES (N'system', N'identity_purge', 0, CONCAT(N'Removed the name and postcode of ', @addresses, N' address(es) past their retention period (', @packs, N' pack name(s) cleared)'));
    COMMIT TRANSACTION;
    SELECT @addresses AS addresses, @packs AS packs_cleared;
END;
GO

/* ===========================================================================
   37. FIX TO PURGE OLD HISTORY (migration 0025)
   =========================================================================== */
ALTER PROCEDURE intellidoc.purge_old_history @preview BIT = 0
WITH EXECUTE AS OWNER
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @years INT = (SELECT history_retention_years FROM intellidoc.settings WHERE settings_id = 1);
    IF @years IS NULL OR @years < 1 THROW 50001, N'The history retention setting is missing.', 1;

    DECLARE @builtIn BIT = 0;
    IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) >= 14
        EXEC sys.sp_executesql
            N'SELECT @r = CASE WHEN compatibility_level >= 140 AND is_temporal_history_retention_enabled = 1 THEN 1 ELSE 0 END FROM sys.databases WHERE database_id = DB_ID()',
            N'@r BIT OUTPUT', @r = @builtIn OUTPUT;
    DECLARE @done TABLE (table_name SYSNAME NOT NULL, rows_removed BIGINT NOT NULL);
    IF @builtIn = 1 BEGIN SELECT table_name, rows_removed FROM @done; RETURN; END;

    DECLARE @cutoff DATETIME2(7) = DATEADD(YEAR, -@years, SYSUTCDATETIME());
    DECLARE @t SYSNAME, @h SYSNAME, @sql NVARCHAR(MAX), @n BIGINT;
    DECLARE c CURSOR LOCAL FAST_FORWARD FOR
        SELECT t.name, h.name FROM sys.tables t JOIN sys.tables h ON h.object_id = t.history_table_id
        WHERE t.schema_id = SCHEMA_ID(N'intellidoc') AND t.temporal_type = 2 ORDER BY t.name;
    OPEN c; FETCH NEXT FROM c INTO @t, @h;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        SET @sql = N'SELECT @n = COUNT_BIG(*) FROM intellidoc.' + QUOTENAME(@h) + N' WHERE sys_end < @cutoff';
        EXEC sys.sp_executesql @sql, N'@n BIGINT OUTPUT, @cutoff DATETIME2(7)', @n = @n OUTPUT, @cutoff = @cutoff;
        IF @n > 0
        BEGIN
            IF @preview = 0
            BEGIN
                BEGIN TRANSACTION;
                -- Three separate batches: SQL Server will not compile a DELETE on a history table while versioning is still on.
                SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@t) + N' SET (SYSTEM_VERSIONING = OFF);';
                EXEC sys.sp_executesql @sql;
                SET @sql = N'DELETE FROM intellidoc.' + QUOTENAME(@h) + N' WHERE sys_end < @cutoff;';
                EXEC sys.sp_executesql @sql, N'@cutoff DATETIME2(7)', @cutoff = @cutoff;
                SET @sql = N'ALTER TABLE intellidoc.' + QUOTENAME(@t) + N' SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = intellidoc.' + QUOTENAME(@h) + N'));';
                EXEC sys.sp_executesql @sql;
                COMMIT TRANSACTION;
            END;
            INSERT INTO @done (table_name, rows_removed) VALUES (@t, @n);
        END;
        FETCH NEXT FROM c INTO @t, @h;
    END;
    CLOSE c; DEALLOCATE c;

    IF @preview = 0 AND EXISTS (SELECT 1 FROM @done)
        INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary)
        SELECT N'system', N'history_purge', 0, CONCAT(N'Removed ', SUM(rows_removed), N' old version(s) of rows from ', COUNT(*), N' history table(s), older than ', @years, N' year(s)') FROM @done;
    SELECT table_name, rows_removed FROM @done ORDER BY table_name;
END;
GO

/* ===========================================================================
   38. KEY FOR FULL-TEXT SEARCH ON ADDRESS LINES (migration 0026)
   =========================================================================== */
ALTER TABLE intellidoc.address_line ADD address_line_id BIGINT IDENTITY(1, 1) NOT NULL;
GO
CREATE UNIQUE INDEX ux_address_line_id ON intellidoc.address_line (address_line_id);
GO

/* ===========================================================================
   39. SETTINGS THAT WERE IN .env (migration 0027)
   =========================================================================== */
ALTER TABLE intellidoc.settings ADD check_postcodes    BIT           NOT NULL CONSTRAINT df_settings_check_postcodes DEFAULT (0);
ALTER TABLE intellidoc.settings ADD ghostscript_path   NVARCHAR(500) NOT NULL CONSTRAINT df_settings_gs_path DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_username  NVARCHAR(500) NOT NULL CONSTRAINT df_settings_dw_user DEFAULT (N'');
ALTER TABLE intellidoc.settings ADD docuware_password  NVARCHAR(1000) NOT NULL CONSTRAINT df_settings_dw_pass DEFAULT (N'');
GO

/* ===========================================================================
   40. MAILPIECES LEFT OFF A DOCKET (migration 0028)
   =========================================================================== */
ALTER TABLE intellidoc.spoils_run ADD kind NVARCHAR(10) NOT NULL CONSTRAINT df_spoils_run_kind DEFAULT (N'Reprint');
GO
ALTER TABLE intellidoc.spoils_run ADD CONSTRAINT ck_spoils_run_kind CHECK (kind IN (N'Reprint', N'Held'));
ALTER TABLE intellidoc.spoils_run DROP CONSTRAINT uq_spoils_run;
ALTER TABLE intellidoc.spoils_run ADD CONSTRAINT uq_spoils_run UNIQUE (batch_id, kind, run_number);
GO

/* ===========================================================================
   41. POSTAGE CHANGED FOR CHOSEN MAILPIECES (migration 0029)
   =========================================================================== */
ALTER TABLE intellidoc.mailpiece ADD postal_service_id INT NULL CONSTRAINT fk_mp_postal_service REFERENCES intellidoc.postal_service (postal_service_id);
GO
CREATE INDEX ix_mailpiece_postal_service ON intellidoc.mailpiece (postal_service_id);   -- migration 0036
GO

/* ===========================================================================
   41A. THE CUSTOMER OF A FILE IN THE INBOX (migration 0030)
   The watcher reads the submitting account from each XML as soon as it has finished copying and records the customer's name here, so the Activity screen can show it
   while the file is still waiting or being imported. file_name is the XML's name, lower case.
   =========================================================================== */
CREATE TABLE intellidoc.inbox_customer (
    file_name      NVARCHAR(260) NOT NULL CONSTRAINT pk_inbox_customer PRIMARY KEY,
    customer_name  NVARCHAR(200) NOT NULL,
    named_at       DATETIME2(0)  NOT NULL CONSTRAINT df_inbox_customer_named DEFAULT (SYSUTCDATETIME())
);
GO

/* ===========================================================================
   42. PRODUCTION SUMMARY REPORT AND ITS SCHEDULE (migration 0031)
   =========================================================================== */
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

/* ===========================================================================
   43. PRODUCTION DAYS (migration 0032)
   =========================================================================== */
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

/* ===========================================================================
   44. PRIORITY WORK (migration 0033)
   =========================================================================== */
CREATE TABLE intellidoc.priority_work (
    base_name     NVARCHAR(260) NOT NULL CONSTRAINT pk_priority_work PRIMARY KEY,   -- file stem, lower case
    requested_at  DATETIME2(3)  NOT NULL CONSTRAINT df_priority_work_requested DEFAULT (SYSUTCDATETIME())
);
GO

/* ===========================================================================
   45. JOBS SUPPLIED AS CHUNKS (migration 0034)
   =========================================================================== */
CREATE TABLE intellidoc.job_chunk (
    chunk_id      BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_job_chunk PRIMARY KEY,
    job_id        BIGINT                NOT NULL CONSTRAINT fk_job_chunk_job REFERENCES intellidoc.job (job_id),
    chunk_number  INT                   NOT NULL,   -- 1, 2, ... in the order the chunks arrived
    chunk_guid    UNIQUEIDENTIFIER      NOT NULL,   -- a chunk is only ever imported once
    base_name     NVARCHAR(260)         NOT NULL,   -- file stem of the chunk's .xml / .pdf pair
    pdf_file_name NVARCHAR(260)         NOT NULL,
    pack_count    INT                   NOT NULL,
    page_count    INT                   NOT NULL,
    page_offset   INT                   NOT NULL,
    CONSTRAINT uq_job_chunk_guid UNIQUE (chunk_guid),
    CONSTRAINT uq_job_chunk_number UNIQUE (job_id, chunk_number),
    CONSTRAINT ck_job_chunk_counts CHECK (chunk_number >= 1 AND pack_count >= 1 AND page_count >= 1 AND page_offset >= 0)
);
GO
CREATE INDEX ix_job_chunk_job ON intellidoc.job_chunk (job_id);
GO
ALTER TABLE intellidoc.pack ADD chunk_id BIGINT NULL CONSTRAINT fk_pack_chunk REFERENCES intellidoc.job_chunk (chunk_id);
GO
CREATE INDEX ix_pack_chunk ON intellidoc.pack (chunk_id);
GO

/*
  job_collecting: the jobs the watcher is holding while it waits for more chunks of them. Every complete XML+PDF pair of a customer starts (or joins) that customer's waiting job and
  restarts its wait (5 minutes); when the wait ends the chunks are imported as ONE job. The watcher keeps this table in step with what it is holding, for the Activity screen's countdown.
  The files themselves are the real state (the watcher's collecting folder), so a restart carries on where it was.
*/
CREATE TABLE intellidoc.job_collecting (
    collect_key   NVARCHAR(60)  NOT NULL CONSTRAINT pk_job_collecting PRIMARY KEY,   -- the customer's key in the watcher
    label         NVARCHAR(200) NOT NULL,   -- the customer's name
    chunk_count   INT           NOT NULL,   -- chunks (XML+PDF pairs) received so far
    last_chunk_at DATETIME2(0)  NOT NULL,   -- UTC
    closes_at     DATETIME2(0)  NOT NULL,   -- UTC: the job is complete (and imported) at this time unless another chunk arrives first
    pdf_bytes     BIGINT        NULL        -- total size of the PDFs of the chunks received so far (migration 0035)
);
GO

/* ===========================================================================
   46. START NOW FOR A JOB WAITING FOR CHUNKS (migration 0035)
   A person pressed Start now: the watcher imports that job at its next pass instead of waiting for the wait to end, then removes the row.
   No foreign key: the watcher replaces job_collecting wholesale each time its list changes.
   =========================================================================== */
CREATE TABLE intellidoc.collecting_start (
    collect_key   NVARCHAR(60) NOT NULL CONSTRAINT pk_collecting_start PRIMARY KEY,   -- the same key as job_collecting.collect_key
    requested_at  DATETIME2(3) NOT NULL CONSTRAINT df_collecting_start_requested DEFAULT (SYSUTCDATETIME())
);
GO

/* ===========================================================================
   47. COSTING MODULE (migration 0037)
   =========================================================================== */
CREATE TABLE intellidoc.charge_group (
    charge_group_id INT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_charge_group PRIMARY KEY,
    name            NVARCHAR(50) NOT NULL CONSTRAINT uq_charge_group_name UNIQUE,
    sort_order      INT          NOT NULL,
    version         INT          NOT NULL CONSTRAINT df_charge_group_version DEFAULT (1)
);
GO
INSERT INTO intellidoc.charge_group (name, sort_order)
SELECT charge_group, ROW_NUMBER() OVER (ORDER BY MIN(sort_order)) FROM intellidoc.charge WHERE charge_code <> N'ENVELOPE' GROUP BY charge_group;
GO
ALTER TABLE intellidoc.charge ADD
    charge_group_id    INT            NULL CONSTRAINT fk_charge_group REFERENCES intellidoc.charge_group (charge_group_id),
    basis              NVARCHAR(20)   NOT NULL CONSTRAINT df_charge_basis DEFAULT (N'MAILPIECE'),
    applies_when       NVARCHAR(20)   NOT NULL CONSTRAINT df_charge_applies DEFAULT (N'ALWAYS'),
    is_built_in        BIT            NOT NULL CONSTRAINT df_charge_built_in DEFAULT (0),
    default_cost       DECIMAL(12, 4) NOT NULL CONSTRAINT df_charge_default_cost DEFAULT (0),
    default_sell_price DECIMAL(12, 4) NOT NULL CONSTRAINT df_charge_default_sell DEFAULT (0),
    default_adjustment DECIMAL(12, 4) NOT NULL CONSTRAINT df_charge_default_adj DEFAULT (0),
    version            INT            NOT NULL CONSTRAINT df_charge_version DEFAULT (1);
GO
UPDATE c SET charge_group_id = g.charge_group_id
FROM intellidoc.charge c JOIN intellidoc.charge_group g ON g.name = c.charge_group
WHERE c.charge_code <> N'ENVELOPE';
UPDATE intellidoc.charge SET is_built_in = 1;
UPDATE c SET basis = r.basis, applies_when = r.applies_when
FROM intellidoc.charge c JOIN (VALUES
    (N'ADDRESS_MATCHING',             N'MERGED_PACK', N'ADDRESS_MATCHING'),
    (N'PAPER_SHEET',                  N'SHEET',       N'ALWAYS'),
    (N'COLOUR_PAGE',                  N'COLOUR_PAGE', N'ALWAYS'),
    (N'MONO_PAGE',                    N'MONO_PAGE',   N'ALWAYS'),
    (N'BLANK_PAGE',                   N'BLANK_PAGE',  N'ALWAYS'),
    (N'INSERT',                       N'INSERT',      N'ALWAYS'),
    (N'MACHINE_ENCLOSING_SETUP',      N'MAILPIECE',   N'MACHINE_ENCLOSED'),
    (N'MACHINE_ENCLOSING_SHEET',      N'EXTRA_SHEET', N'MACHINE_ENCLOSED'),
    (N'HAND_ENCLOSING_SETUP',         N'MAILPIECE',   N'HAND_ENCLOSED'),
    (N'HAND_ENCLOSING_SHEET',         N'EXTRA_SHEET', N'HAND_ENCLOSED'),
    (N'OVERSTICKERING',               N'MAILPIECE',   N'OVERSTICKER'),
    (N'HAND_SMALL_BATCH_ADJUSTMENT',  N'MAILPIECE',   N'SMALL_BATCH'),
    (N'HAND_LETTER_ADJUSTMENT',       N'MAILPIECE',   N'LETTER'),
    (N'HAND_LARGE_LETTER_ADJUSTMENT', N'MAILPIECE',   N'LARGE_LETTER')
) AS r (charge_code, basis, applies_when) ON r.charge_code = c.charge_code;
GO
ALTER TABLE intellidoc.charge DROP CONSTRAINT uq_charge_order;
ALTER TABLE intellidoc.charge DROP COLUMN charge_group;
ALTER TABLE intellidoc.charge ADD CONSTRAINT ck_charge_basis CHECK (basis IN
    (N'MAILPIECE', N'PACK', N'MERGED_PACK', N'SHEET', N'EXTRA_SHEET', N'PAGE', N'COLOUR_PAGE', N'MONO_PAGE', N'BLANK_PAGE', N'INSERT'));
ALTER TABLE intellidoc.charge ADD CONSTRAINT ck_charge_applies CHECK (applies_when IN
    (N'ALWAYS', N'MACHINE_ENCLOSED', N'HAND_ENCLOSED', N'SMALL_BATCH', N'LETTER', N'LARGE_LETTER', N'OVERSTICKER', N'ADDRESS_MATCHING'));
ALTER TABLE intellidoc.charge ADD CONSTRAINT ck_charge_defaults CHECK (default_cost >= 0 AND default_sell_price >= 0);
GO
CREATE INDEX ix_charge_charge_group ON intellidoc.charge (charge_group_id);
GO

/* ===========================================================================
   47. ALLOW CHUNKS OF MORE THAN 500 PACKS (migration 0038)
   =========================================================================== */
ALTER TABLE intellidoc.settings ADD allow_large_chunks BIT NOT NULL CONSTRAINT df_settings_allow_large_chunks DEFAULT (0);
GO

/* ===========================================================================
   48. OUTER ENVELOPE CHARGEABLE ON A PRICE LIST (migration 0039)
   =========================================================================== */
ALTER TABLE intellidoc.costing_model_envelope ADD
    is_chargeable BIT NOT NULL CONSTRAINT df_cme_chargeable DEFAULT (1);
GO
