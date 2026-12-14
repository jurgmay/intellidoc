/**
 * Every setting in intellidoc.settings, with what it means and where the app uses it.
 * The web page is generated from this list, so the explanation shown next to a setting is the one that lives next to the code.
 */
import { formatDays, parseDays, parseTime } from '../../../ingest/src/productionSummary/days.js';

export type SettingValue = number | boolean | string;
export type SettingType = 'number' | 'integer' | 'boolean' | 'select' | 'emails' | 'text' | 'email' | 'url' | 'secret' | 'time' | 'weekdays';

export interface SettingDef {
  key: string;
  column: string;
  group: string;
  label: string;
  type: SettingType;
  unit?: string;
  min?: number;
  max?: number;
  /** A number that may only be one of these (shown as a drop-down). */
  allowed?: number[];
  step?: number;
  /** A folder path: the Settings screen offers a Browse button that picks a folder on the server. */
  folder?: boolean;
  /** A text setting that is long (an ID), so the Settings screen shows it as wide as an address. */
  wide?: boolean;
  description: string;
  /** Where the app uses it, in plain words. */
  usedBy: string;
  /** What "applies" means: when a change takes effect. */
  appliesTo: string;
}

export const GROUPS = ['Weights and sizes', 'Enclosing', 'PDF and alerts', 'Print production settings', 'Page size', 'Envelope window', 'Sequence number', 'Data Matrix', 'Pack start dot', 'MRDF OCR code', 'MRDF Data Matrix', 'Network access', 'Workflow server', 'IntelliDoc folders', 'Bluecrest File-Based folders', 'Postal docketing', 'Production days', 'Production summary', 'Email settings', 'H-POD API settings', 'DocuWare archive', 'Data retention'] as const;


/** The information archived with each mailpiece, and the DocuWare index field it can go in (Settings, DocuWare archive). The ingest side maps these keys to ArchiveFields. */
export const DOCUWARE_FIELDS: { key: string; label: string; what: string }[] = [
  { key: 'documentType', label: 'Document Type', what: 'the document type text below' },
  { key: 'documentStatus', label: 'Document Status', what: 'the document status text below' },
  { key: 'recipientName', label: 'Recipient Name', what: 'the first address line, the name of the recipient as addressed' },
  { key: 'address1', label: 'Address 1', what: 'the second address line (the first after the recipient name)' },
  { key: 'address2', label: 'Address 2', what: 'the third address line' },
  { key: 'address3', label: 'Address 3', what: 'the fourth address line' },
  { key: 'address4', label: 'Address 4', what: 'the fifth address line' },
  { key: 'address5', label: 'Address 5', what: 'the sixth address line' },
  { key: 'address6', label: 'Address 6', what: 'the seventh address line' },
  { key: 'country', label: 'Country', what: 'the country (the country code, for example GB)' },
  { key: 'postcode', label: 'Postcode', what: 'the postcode' },
  { key: 'mailpieceId', label: 'Mailpiece ID', what: 'the batch code and the sequence number in the batch, joined, for example 1234-000007' },
  { key: 'pageCount', label: 'Page Count', what: 'the number of pages of the archived file' },
  { key: 'postalService', label: 'Postal Service', what: 'the postal service of the batch' },
  { key: 'postalFormat', label: 'Postal Format', what: 'the postal format of the mailpiece' },
  { key: 'weightBand', label: 'Weight Band', what: 'the weight band of the mailpiece, for example 0-100g' },
  { key: 'customer', label: 'Customer', what: 'the name of the customer (the top account)' },
  { key: 'mailingDate', label: 'Mailing Date', what: 'the mailing date of the batch' },
  { key: 'metadata', label: 'Metadata', what: 'the passthrough values, one key=value pair per line' },
];
const camelToSnake = (k: string): string => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const DOCUWARE_FIELD_SETTINGS: SettingDef[] = DOCUWARE_FIELDS.map((f) => ({
  key: `docuwareField${f.key.charAt(0).toUpperCase()}${f.key.slice(1)}`, column: `docuware_field_${camelToSnake(f.key)}`, group: 'DocuWare archive', label: f.label, type: 'text' as const,
  description: `The name of the DocuWare index field that takes ${f.what}, exactly as the cabinet names it (the database name, not the label). Leave it empty to not send this to DocuWare.`,
  usedBy: 'The watcher, when it archives a mailpiece in DocuWare.',
  appliesTo: 'Within a minute.',
}));

export const SETTINGS: SettingDef[] = [
  {
    key: 'a4SheetWeightG', column: 'a4_sheet_weight_g', group: 'Weights and sizes', label: 'Weight of one A4 sheet', type: 'number', unit: 'g', min: 0.1, max: 50, step: 0.001,
    description: 'Weight of one sheet of A4 90gsm paper (5.625 g). Every letter is assumed to be printed on this paper.',
    usedBy: 'Import: the weight of each mailpiece is sheets x this value plus inserts plus the envelope. That weight decides the postal format, weight band and envelope.',
    appliesTo: 'Next file imported. Mailpieces already imported keep their weight.',
  },
  {
    key: 'a4SheetThicknessMm', column: 'a4_sheet_thickness_mm', group: 'Weights and sizes', label: 'Thickness of one A4 sheet', type: 'number', unit: 'mm', min: 0.01, max: 5, step: 0.001,
    description: 'Thickness of one sheet of A4 paper.',
    usedBy: 'Import: the thickness of a mailpiece is checked against the postal format limit (Letter: 5 mm, Large Letter: 25 mm).',
    appliesTo: 'Next file imported.',
  },
  {
    key: 'machineEnclosingMinMailpieces', column: 'machine_enclosing_min_mailpieces', group: 'Enclosing', label: 'Machine enclosing: more than this many mailpieces', type: 'integer', unit: 'mailpieces', min: 0, max: 100000,
    description: 'A batch goes to the enclosing machine only when it has MORE than this many mailpieces; 25 or fewer are enclosed by hand.',
    usedBy: 'Import: decides the fulfilment department (Machine enclosing or Hand enclosing) of each batch, which is printed on the run sheet.',
    appliesTo: 'Next file imported.',
  },
  {
    key: 'machineEnclosingMaxSheets', column: 'machine_enclosing_max_sheets', group: 'Enclosing', label: 'Machine enclosing: maximum sheets per letter', type: 'integer', unit: 'sheets', min: 1, max: 500,
    description: 'The machine can enclose letters of up to this many sheets. Longer letters are enclosed by hand whatever the batch size.',
    usedBy: 'Import: a mailpiece with more sheets than this can never be in a machine batch.',
    appliesTo: 'Next file imported.',
  },
  {
    key: 'machineEnclosingEnvelopeSize', column: 'machine_enclosing_envelope_code', group: 'Enclosing', label: 'Machine enclosing: envelope size', type: 'select',
    description: 'The only envelope size the machine takes.',
    usedBy: 'Import: a batch can only go to the machine when its envelope is this size.',
    appliesTo: 'Next file imported.',
  },
  {
    key: 'handEnclosingMaxSheets', column: 'hand_enclosing_max_sheets', group: 'Enclosing', label: 'Hand enclosing: maximum sheets per letter', type: 'integer', unit: 'sheets', min: 1, max: 5000,
    description: 'Letters with more sheets than this go to Reception instead of the enclosing departments.',
    usedBy: 'Import: sets the Reception route; Reception batches never merge with other work.',
    appliesTo: 'Next file imported.',
  },
  {
    key: 'smallBatchLimit', column: 'small_batch_limit', group: 'Enclosing', label: 'Small batch adjustment: batches of fewer than', type: 'integer', unit: 'mailpieces', min: 0, max: 100000,
    description: 'A batch with fewer mailpieces than this carries the customer\'s small batch adjustment (a sell price only). 0 turns the adjustment off.',
    usedBy: 'Pricing: each mailpiece in a small batch gets the small batch adjustment line.',
    appliesTo: 'Mail priced from now on; mail already priced keeps its price until "Price mail again".',
  },
  {
    key: 'xmlFirstEnabled', column: 'xml_first_enabled', group: 'PDF and alerts', label: 'Import an XML without waiting for its PDF', type: 'boolean',
    description: 'When on, an XML is imported as soon as it arrives (the job waits as "Awaiting PDF"). When off, the watcher waits until the XML and PDF are both there.',
    usedBy: 'Folder watcher: whether a lone XML is imported, and whether a late PDF is matched to a waiting job.',
    appliesTo: 'The watcher re-reads this every minute; no restart needed.',
  },
  {
    key: 'pdfWaitMinutes', column: 'pdf_wait_minutes', group: 'PDF and alerts', label: 'Alert if the PDF has not arrived after', type: 'integer', unit: 'minutes', min: 1, max: 10080,
    description: 'How long a job may wait for its PDF before the first alert e-mail.',
    usedBy: 'Folder watcher: the once-a-minute check for jobs that are still "Awaiting PDF".',
    appliesTo: 'The watcher re-reads this every minute; no restart needed.',
  },
  {
    key: 'pdfReminderMinutes', column: 'pdf_reminder_minutes', group: 'PDF and alerts', label: 'Then remind every', type: 'integer', unit: 'minutes', min: 1, max: 10080,
    description: 'After the first alert, how often a reminder is sent until the PDF arrives.',
    usedBy: 'Folder watcher: the same once-a-minute check.',
    appliesTo: 'The watcher re-reads this every minute; no restart needed.',
  },
  {
    key: 'alertRecipients', column: 'alert_recipients', group: 'PDF and alerts', label: 'Alert e-mail recipients', type: 'emails',
    description: 'Who is told when a PDF is missing, rejected, or arrives after an alert. Separate addresses with commas. With direct send, use addresses on your own domain.',
    usedBy: 'Folder watcher: the To line of the alert e-mails. The mail server is set under Email settings, and nothing is sent while Send e-mail is off.',
    appliesTo: 'The watcher re-reads this every minute; no restart needed.',
  },
  {
    key: 'emailRunSheets', column: 'email_run_sheets', group: 'PDF and alerts', label: 'E-mail run sheets when print files are made', type: 'boolean',
    description: 'When on, the first time the print files of a job are made, one e-mail goes to the run sheet recipients (below) with the job\'s run sheets in one PDF and a summary of the job. The customer\'s notification addresses are copied in. A customer marked as Testing sends it to the alert recipients only. A job is e-mailed once; use Resend on the Jobs page to send it again.',
    usedBy: 'Making print files (the watcher and the Jobs page). The mail server is set under Email settings, and nothing is sent while Send e-mail is off.',
    appliesTo: 'Next job whose print files are made.',
  },
  {
    key: 'runSheetRecipients', column: 'run_sheet_recipients', group: 'PDF and alerts', label: 'Run sheet e-mail recipients', type: 'emails',
    description: 'Who gets the run sheets, usually production. The first address is the To; the others are Cc. Separate addresses with commas.',
    usedBy: 'The run sheet e-mail, and the Resend button on the Jobs page.',
    appliesTo: 'Next run sheet e-mail.',
  },
  {
    key: 'checkPostcodes', column: 'check_postcodes', group: 'PDF and alerts', label: 'Check postcodes against the PDF', type: 'boolean',
    description: 'When on, the watcher checks that each mailpiece\u2019s postcode appears on its first PDF page and gives a warning on the job when it does not. It needs the qpdf and pdftotext programs on the watcher\u2019s computer.',
    usedBy: 'Folder watcher, when it imports a job.',
    appliesTo: 'The watcher finishes its current file and restarts itself within a minute (when it runs as a service; if you run it by hand, restart it).',
  },
  {
    key: 'ghostscriptPath', column: 'ghostscript_path', group: 'PDF and alerts', label: 'Ghostscript program', type: 'text',
    description: 'The Ghostscript program used for greyscale pages and for the page previews, e.g. C:\\Program Files\\gs\\gs10.03.1\\bin\\gswin64c.exe. Leave blank to use gswin64c (Windows) or gs from the PATH.',
    usedBy: 'The watcher (print files, greyscale pages) and the API (page previews on the Audit page, Make print files button).',
    appliesTo: 'The API uses it within seconds. The watcher finishes its current file and restarts itself within a minute (when it runs as a service; if you run it by hand, restart it). A folder that does not exist yet is not switched to: the watcher says so in its log and keeps the old one.',
  },
  {
    key: 'allowLargeChunks', column: 'allow_large_chunks', group: 'Print production settings', label: 'Allow chunks of more than 500 packs', type: 'boolean',
    description: 'Normally a chunk of a job that arrives in several chunks may hold at most 500 packs, and a bigger one fails the whole job. When on, that limit is lifted. Switch it on only for as long as you need it: a very big chunk makes the import use a lot of memory, and the watcher can run out of it.',
    usedBy: 'Folder watcher, when it imports a job that arrived as several chunks.',
    appliesTo: 'The next job the watcher imports (no restart). A job that has already failed for this reason needs Retry once the switch is on.',
  },
  {
    key: 'autoCompose', column: 'auto_compose', group: 'Print production settings', label: 'Make print files automatically', type: 'boolean',
    description: 'When on, the folder watcher makes the print PDFs of a job as soon as it is Received, and again for any job it could not do. When off, print files are made only by running the compose command. Off until the marks below have been checked on a printed proof.',
    usedBy: 'Folder watcher: after each job is Received. It also needs the COMPOSE_OUT_DIR folder in the watcher .env file; without it nothing is made, whatever this says.',
    appliesTo: 'The watcher re-reads this every minute; no restart needed. Print files already made are not changed.',
  },
  {
    key: 'maxPagesPerPdf', column: 'max_pages_per_pdf', group: 'Print production settings', label: 'Maximum pages in one print file', type: 'integer', unit: 'pages', min: 2, max: 1000000,
    description: 'A batch is printed from one PDF. When a file passes this many pages it is closed after the mailpiece that took it over, and the batch continues in a new file, so a file can run over by up to one mailpiece. The run sheet and blank padding pages count.',
    usedBy: 'Print file composition: where a batch is split into files.',
    appliesTo: 'Next print file composed.',
  },
  {
    key: 'activityKeepDays', column: 'activity_keep_days', group: 'Print production settings', label: 'Keep finished Activity tasks for', type: 'integer', unit: 'days', min: 1, max: 365,
    description: 'How long a finished task (done, failed or abandoned) stays in the Activity record before it is deleted. Tasks still running are never deleted.',
    usedBy: 'Folder watcher: it clears old finished tasks when it starts and then every hour.',
    appliesTo: 'The watcher re-reads this every minute; the next hourly clean-up uses it. Nothing is deleted at the moment you save.',
  },
  {
    key: 'activityRowsShown', column: 'activity_rows_shown', group: 'Print production settings', label: 'Finished tasks shown on the Activity screen', type: 'integer', unit: 'tasks', min: 10, max: 500,
    description: 'How many of the most recent finished tasks the Activity screen lists. Older ones are still kept until the number of days above has passed.',
    usedBy: 'The Activity screen.',
    appliesTo: 'The next time the Activity screen refreshes (every few seconds).',
  },
  {
    key: 'pageWidthMm', column: 'page_width_mm', group: 'Page size', label: 'Width', type: 'number', unit: 'mm', min: 50, max: 1000, step: 0.1,
    description: 'Width of the page the marks are measured on. A4 is 210 mm. Rarely needs to change.',
    usedBy: 'Marks preview: the size of the page drawn. Print file composition: the size of a blank page when there is no page before it to copy a size from (normally a blank copies the page before it). Pages copied from the customer PDF keep their own size.',
    appliesTo: 'Next print file composed, and the next preview.',
  },
  {
    key: 'pageHeightMm', column: 'page_height_mm', group: 'Page size', label: 'Height', type: 'number', unit: 'mm', min: 50, max: 1000, step: 0.1,
    description: 'Height of the page the marks are measured on. A4 is 297 mm. Rarely needs to change.',
    usedBy: 'Marks preview: the size of the page drawn. Print file composition: the size of a blank page when there is no page before it to copy a size from (normally a blank copies the page before it). Pages copied from the customer PDF keep their own size.',
    appliesTo: 'Next print file composed, and the next preview.',
  },
  {
    key: 'windowLeftMm', column: 'window_left_mm', group: 'Envelope window', label: 'Left', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Left edge of the address window, where it lies over the letter once folded and enclosed. Measured from the top left of the trim box.',
    usedBy: 'Marks preview on the Control marks tab: the window is drawn so you can see the marks sit inside it. The print files do not use it.',
    appliesTo: 'Immediately, in the next preview. Print files are not affected.',
  },
  {
    key: 'windowTopMm', column: 'window_top_mm', group: 'Envelope window', label: 'Top', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Top edge of the address window. Measured from the top left of the trim box.',
    usedBy: 'Marks preview on the Control marks tab: the window is drawn so you can see the marks sit inside it. The print files do not use it.',
    appliesTo: 'Immediately, in the next preview. Print files are not affected.',
  },
  {
    key: 'windowWidthMm', column: 'window_width_mm', group: 'Envelope window', label: 'Width', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'Width of the address window.',
    usedBy: 'Marks preview on the Control marks tab: the window is drawn so you can see the marks sit inside it. The print files do not use it.',
    appliesTo: 'Immediately, in the next preview. Print files are not affected.',
  },
  {
    key: 'windowHeightMm', column: 'window_height_mm', group: 'Envelope window', label: 'Height', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'Height of the address window.',
    usedBy: 'Marks preview on the Control marks tab: the window is drawn so you can see the marks sit inside it. The print files do not use it.',
    appliesTo: 'Immediately, in the next preview. Print files are not affected.',
  },
  {
    key: 'markSeqFontPt', column: 'mark_seq_font_pt', group: 'Sequence number', label: 'Font size', type: 'number', unit: 'pt', min: 1, max: 72, step: 0.1,
    description: 'Size of the sequence number text (OCR-B), e.g. 1042/000123.',
    usedBy: 'Print file composition: the sequence number printed on the first page of each mailpiece, for the enclosing machine camera.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markSeqLeftMm', column: 'mark_seq_left_mm', group: 'Sequence number', label: 'Left', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Left edge of the box the sequence number is centred in. Measured from the top left of the trim box.',
    usedBy: 'Print file composition: the sequence number printed on the first page of each mailpiece, for the enclosing machine camera.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markSeqTopMm', column: 'mark_seq_top_mm', group: 'Sequence number', label: 'Top', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Top edge of the box the sequence number is centred in. Measured from the top left of the trim box.',
    usedBy: 'Print file composition: the sequence number printed on the first page of each mailpiece, for the enclosing machine camera.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markSeqWidthMm', column: 'mark_seq_width_mm', group: 'Sequence number', label: 'Box width', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'Width of the box the sequence number is centred in.',
    usedBy: 'Print file composition: the sequence number printed on the first page of each mailpiece, for the enclosing machine camera.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markSeqHeightMm', column: 'mark_seq_height_mm', group: 'Sequence number', label: 'Box height', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'Height of the box the sequence number is centred in.',
    usedBy: 'Print file composition: the sequence number printed on the first page of each mailpiece, for the enclosing machine camera.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markDmLeftMm', column: 'mark_dm_left_mm', group: 'Data Matrix', label: 'Left', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Left edge of the Data Matrix. Measured from the top left of the trim box.',
    usedBy: 'Print file composition: the Data Matrix printed on the first page of each mailpiece.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markDmTopMm', column: 'mark_dm_top_mm', group: 'Data Matrix', label: 'Top', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Top edge of the Data Matrix. Measured from the top left of the trim box.',
    usedBy: 'Print file composition: the Data Matrix printed on the first page of each mailpiece.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markDmWidthMm', column: 'mark_dm_width_mm', group: 'Data Matrix', label: 'Width', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'The code is square and is fitted inside the smaller of its width and height.',
    usedBy: 'Print file composition: the Data Matrix printed on the first page of each mailpiece.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markDmHeightMm', column: 'mark_dm_height_mm', group: 'Data Matrix', label: 'Height', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'The code is square and is fitted inside the smaller of its width and height.',
    usedBy: 'Print file composition: the Data Matrix printed on the first page of each mailpiece.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markDotXMm', column: 'mark_dot_x_mm', group: 'Pack start dot', label: 'Centre across', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Distance of the dot centre from the left of the trim box.',
    usedBy: 'Print file composition: the dot printed on the first page of each mailpiece that marks where a pack starts.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markDotYMm', column: 'mark_dot_y_mm', group: 'Pack start dot', label: 'Centre down', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Distance of the dot centre from the top of the trim box.',
    usedBy: 'Print file composition: the dot printed on the first page of each mailpiece that marks where a pack starts.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'markDotDiameterMm', column: 'mark_dot_diameter_mm', group: 'Pack start dot', label: 'Diameter', type: 'number', unit: 'mm', min: 0.1, max: 50, step: 0.1,
    description: 'Diameter of the dot. It is red, or black when the page is printed mono.',
    usedBy: 'Print file composition: the dot printed on the first page of each mailpiece that marks where a pack starts.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfDmLeftMm', column: 'mrdf_dm_left_mm', group: 'MRDF Data Matrix', label: 'Left', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Left edge of the MRDF Data Matrix. Measured from the top left of the trim box.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfDmTopMm', column: 'mrdf_dm_top_mm', group: 'MRDF Data Matrix', label: 'Top', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Top edge of the MRDF Data Matrix. Measured from the top left of the trim box.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfDmWidthMm', column: 'mrdf_dm_width_mm', group: 'MRDF Data Matrix', label: 'Width', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'Width of the box the MRDF Data Matrix is fitted in (the code is square, so the smaller of width and height is used).',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfDmHeightMm', column: 'mrdf_dm_height_mm', group: 'MRDF Data Matrix', label: 'Height', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'Height of the box the MRDF Data Matrix is fitted in.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfOcrFontPt', column: 'mrdf_ocr_font_pt', group: 'MRDF OCR code', label: 'Font size', type: 'number', unit: 'pt', min: 1, max: 72, step: 0.1,
    description: 'Size of the MRDF OCR code text (OCR-B), e.g. 01020001234. FileMaker used 8.2.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfOcrLeftMm', column: 'mrdf_ocr_left_mm', group: 'MRDF OCR code', label: 'Left', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Left edge of the box the OCR code is centred in. Measured from the top left of the trim box.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfOcrTopMm', column: 'mrdf_ocr_top_mm', group: 'MRDF OCR code', label: 'Top', type: 'number', unit: 'mm', min: 0, max: 400, step: 0.1,
    description: 'Top edge of the box the OCR code is centred in.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfOcrWidthMm', column: 'mrdf_ocr_width_mm', group: 'MRDF OCR code', label: 'Box width', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'Width of the box the OCR code is centred in.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfOcrHeightMm', column: 'mrdf_ocr_height_mm', group: 'MRDF OCR code', label: 'Box height', type: 'number', unit: 'mm', min: 0.1, max: 400, step: 0.1,
    description: 'Height of the box the OCR code is centred in.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'mrdfOcrRotationDeg', column: 'mrdf_ocr_rotation_deg', group: 'MRDF OCR code', label: 'Rotation', type: 'integer', unit: '°', allowed: [0, 90, 180, 270],
    description: 'Turns the OCR code, and its box, clockwise about the box\'s top left corner (Left, Top): 0 reads left to right, 90 reads downwards, 180 upside down, 270 upwards. Left and Top stay where the box is pinned, so at 90 the box hangs below and to the left of that point, at 180 above and to the left, at 270 above and to the right. Width and Height are the box\'s own size before it is turned; the text is centred in it.',
    usedBy: 'Print file composition: the MRDF codes printed on the front of every sheet for customers that use MRDF, read by the Bluecrest inserter.',
    appliesTo: 'Next print file composed. Files already made are not changed.',
  },
  {
    key: 'networkUsername', column: 'network_username', group: 'Network access', label: 'Username', type: 'text', wide: true,
    description: 'The account the app signs in to the network shares with.',
    usedBy: 'Nothing reads it yet: it is kept here so the watcher and the app can take it from one place.',
    appliesTo: 'Saved immediately. Nothing changes until a part of the app starts reading it.',
  },
  {
    key: 'networkPassword', column: 'network_password', group: 'Network access', label: 'Password', type: 'secret',
    description: 'The password for the username above. It is stored encrypted and is never shown again: type a new one to replace it, or use Remove to clear it.',
    usedBy: 'Nothing reads it yet. When something does, it reads it on the server; it is never sent to a browser.',
    appliesTo: 'Saved immediately. Needs INTELLIDOC_SECRET_KEY in the API\'s .env file.',
  },
  {
    key: 'workflowNetworkPath', column: 'workflow_network_path', group: 'Workflow server', label: 'Network path', type: 'text', wide: true,
    description: 'Network path of the workflow server, e.g. \\\\server.',
    usedBy: 'Nothing reads it yet: it is kept here so the watcher and the app can take it from one place.',
    appliesTo: 'Saved immediately. Nothing changes until a part of the app starts reading it.',
  },
  {
    key: 'workflowSharedFolder', column: 'workflow_shared_folder', group: 'Workflow server', label: 'Shared folder', type: 'text', wide: true,
    description: 'The shared folder on the workflow server.',
    usedBy: 'Nothing reads it yet: it is kept here so the watcher and the app can take it from one place.',
    appliesTo: 'Saved immediately. Nothing changes until a part of the app starts reading it.',
  },
  {
    key: 'folderIn', column: 'folder_in', group: 'IntelliDoc folders', label: '\'In\' folder', type: 'text', folder: true,
    description: 'Folder the customers\' files arrive in (XML and PDF): where the Switch workflow software drops them. Give the full path, e.g. D:\\IntelliDoc\\In or \\\\server\\share\\In. The folder is made if it does not exist.',
    usedBy: 'The folder watcher: it takes each customer\'s XML and PDF from here. The API shows what is in it (Activity page). Used instead of WATCH_DIR\\inbox in the .env file.',
    appliesTo: 'The API uses it within seconds. The watcher finishes its current file and restarts itself within a minute (when it runs as a service; if you run it by hand, restart it). A folder that does not exist yet is not switched to: the watcher says so in its log and keeps the old one.',
  },
  {
    key: 'folderOut', column: 'folder_out', group: 'IntelliDoc folders', label: '\'Out\' folder', type: 'text', folder: true,
    description: 'Folder the finished print files are written to. Give the full path. It must exist and the watcher and the API must be able to write to it.',
    usedBy: 'The folder watcher and the Make print files button: the finished print files are written here (the batch\'s PDFs and, with them, the run sheets). Used instead of COMPOSE_OUT_DIR in the .env file. If it is empty, the watcher makes no print files.',
    appliesTo: 'The API uses it within seconds. The watcher finishes its current file and restarts itself within a minute (when it runs as a service; if you run it by hand, restart it). A folder that does not exist yet is not switched to: the watcher says so in its log and keeps the old one.',
  },
  {
    key: 'folderHold', column: 'folder_hold', group: 'IntelliDoc folders', label: '\'Hold\' folder', type: 'text', folder: true,
    description: 'Folder files are moved to when they cannot be imported. They are never deleted: fix the problem and restore the file from the Activity page. The folder is made if it does not exist.',
    usedBy: 'The folder watcher: a file it cannot import (a \'failed\' file) is moved here, and the Activity page\'s restore button takes it from here. Used instead of WATCH_DIR\\failed in the .env file.',
    appliesTo: 'The API uses it within seconds. The watcher finishes its current file and restarts itself within a minute (when it runs as a service; if you run it by hand, restart it). A folder that does not exist yet is not switched to: the watcher says so in its log and keeps the old one.',
  },
  {
    key: 'folderPrintFiles', column: 'folder_print_files', group: 'IntelliDoc folders', label: 'Print files folder', type: 'text', folder: true,
    description: 'Folder the composed print PDFs are written to.',
    usedBy: 'Nothing reads it yet: \'Print files to S3\' is not built, so this is kept for it. The print files go to the \'Out\' folder.',
    appliesTo: 'Saved immediately. Nothing changes until a part of the app starts reading it.',
  },
  {
    key: 'folderProcessed', column: 'folder_processed', group: 'IntelliDoc folders', label: 'Processed files folder', type: 'text', folder: true,
    description: 'Folder the imported files are moved to. The customers\' PDFs stay here (for a limited time) because the print files and the audit page previews are made from them. The folder is made if it does not exist.',
    usedBy: 'The folder watcher moves each imported XML and PDF here, keeping the customer\'s PDFs the print files are made from; the Audit page\'s page previews read them from here. The watcher also keeps its \'processing\' and \'duplicates\' folders inside it. Used instead of WATCH_DIR\\processed in the .env file.',
    appliesTo: 'The API uses it within seconds. The watcher finishes its current file and restarts itself within a minute (when it runs as a service; if you run it by hand, restart it). A folder that does not exist yet is not switched to: the watcher says so in its log and keeps the old one.',
  },
  {
    key: 'bluecrestNetworkPath', column: 'bluecrest_network_path', group: 'Bluecrest File-Based folders', label: 'Network path', type: 'text', folder: true,
    description: 'Network path of the Bluecrest file-based system.',
    usedBy: 'MRDF read-back: put in front of a Lock, Output or Select folder that is not a full path.',
    appliesTo: 'Saved immediately. The watcher uses it on its next pass (within a minute).',
  },
  {
    key: 'bluecrestInputFolder', column: 'bluecrest_input_folder', group: 'Bluecrest File-Based folders', label: '\'Input\' folder', type: 'text', folder: true,
    description: 'The Bluecrest \'Input\' folder: where the MRDF file for each batch is written. Give the full path, or a folder name that is added to the network path above.',
    usedBy: 'The folder watcher and the Make print files button: the MRDF file (batch code.txt) for each batch of a customer that uses MRDF is written here, for the inserter to pick up. A relative folder is taken from the network path above. Used instead of MRDF_OUT_DIR in the .env file. If it is empty, MRDF customers get the page codes but no MRDF file.',
    appliesTo: 'The API uses it within seconds. The watcher finishes its current file and restarts itself within a minute (when it runs as a service; if you run it by hand, restart it). A folder that does not exist yet is not switched to: the watcher says so in its log and keeps the old one.',
  },
  {
    key: 'bluecrestOutputFolder', column: 'bluecrest_output_folder', group: 'Bluecrest File-Based folders', label: '\'Output\' folder', type: 'text', folder: true,
    description: 'The Bluecrest \'Output\' folder.',
    usedBy: 'MRDF read-back: the watcher reads the inserter\'s Output (.out) files here to see how each batch went.',
    appliesTo: 'Saved immediately. The watcher uses the new folder on its next pass (within a minute).',
  },
  {
    key: 'bluecrestLockFolder', column: 'bluecrest_lock_folder', group: 'Bluecrest File-Based folders', label: '\'Lock\' folder', type: 'text', folder: true,
    description: 'The Bluecrest \'Lock\' folder.',
    usedBy: 'MRDF read-back: the watcher reads the inserter\'s Lock (.ilk) files here to see how each batch went.',
    appliesTo: 'Saved immediately. The watcher uses the new folder on its next pass (within a minute).',
  },
  {
    key: 'bluecrestSelectFolder', column: 'bluecrest_select_folder', group: 'Bluecrest File-Based folders', label: '\'Select\' folder', type: 'text', folder: true,
    description: 'The Bluecrest \'Select\' folder.',
    usedBy: 'MRDF read-back: the watcher reads the inserter\'s Select (.sel) files here to see how each batch went.',
    appliesTo: 'Saved immediately. The watcher uses the new folder on its next pass (within a minute).',
  },
  {
    key: 'bluecrestArchiveName', column: 'bluecrest_archive_name', group: 'Bluecrest File-Based folders', label: 'Archive name', type: 'text',
    description: 'Name of the Bluecrest archive.',
    usedBy: 'Nothing reads it yet: it is kept here so the watcher and the app can take it from one place.',
    appliesTo: 'Saved immediately. Nothing changes until a part of the app starts reading it.',
  },
  {
    key: 'docketsFolder', column: 'dockets_folder', group: 'Postal docketing', label: 'Postal dockets folder', type: 'text', folder: true,
    description: 'Folder the postal dockets (the mailing summaries and the international dockets) are saved in. It must already exist and the watcher and the API must be able to write to it.',
    usedBy: 'Making the postal dockets: the watcher on working days (see below) and the Make dockets button on the Docketing page.',
    appliesTo: 'Next time the dockets are made.',
  },
  {
    key: 'docketsSignedForFolder', column: 'dockets_signed_for_folder', group: 'Postal docketing', label: '\'Signed for\' data folder', type: 'text', folder: true,
    description: 'Folder the \'Signed for\' data files are saved in: one CSV for each batch of a signed for service, written when the batch is docketed. It must already exist and the API must be able to write to it.',
    usedBy: 'Docketing a batch (the scan screen) and the Make dockets button on the Docketing page.',
    appliesTo: 'Next time a batch is docketed or the dockets are made.',
  },
  {
    key: 'docketsTrackedFolder', column: 'dockets_tracked_folder', group: 'Postal docketing', label: 'Tracked data folder', type: 'text', folder: true,
    description: 'Folder the tracked data files are saved in: one CSV for each batch of a tracked service, written when the batch is docketed. It must already exist and the API must be able to write to it.',
    usedBy: 'Docketing a batch (the scan screen) and the Make dockets button on the Docketing page.',
    appliesTo: 'Next time a batch is docketed or the dockets are made.',
  },
  {
    key: 'docketsRecordedFolder', column: 'dockets_recorded_folder', group: 'Postal docketing', label: 'Recorded data folder', type: 'text', folder: true,
    description: 'Folder the recorded data files are saved in: one CSV for each batch of a recorded service, written when the batch is docketed. It must already exist and the API must be able to write to it.',
    usedBy: 'Docketing a batch (the scan screen) and the Make dockets button on the Docketing page.',
    appliesTo: 'Next time a batch is docketed or the dockets are made.',
  },
  {
    key: 'docketsRecipients', column: 'dockets_recipients', group: 'Postal docketing', label: 'Docket e-mail recipients (production admin)', type: 'emails',
    description: 'Who gets the postal docket e-mails: the mailing summary for each postal provider and service, and the international dockets. The first address is the To; the others are Cc. Separate addresses with commas.',
    usedBy: 'Making the postal dockets: one e-mail for each postal provider and service goes to these addresses with the mailing summary and the international dockets attached. The mail server is set under Email settings, and nothing is sent while Send e-mail is off.',
    appliesTo: 'Next time the dockets are e-mailed.',
  },
  {
    key: 'docketsAutomatic', column: 'dockets_automatic', group: 'Postal docketing', label: 'Make the postal dockets automatically', type: 'boolean',
    description: 'When on, the watcher makes the postal dockets on each working day (not weekends or bank holidays) once the hour below has passed: it saves them in the postal dockets folder and e-mails one message for each postal provider and service. It makes them once a day, from the batches docketed that day. A batch docketed after that is not in them: use Make dockets on the Docketing page to make them again.',
    usedBy: 'The watcher, checked every minute. It needs the postal dockets folder; the e-mail needs the recipients above and the mail server.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'docketsSendHour', column: 'dockets_send_hour', group: 'Postal docketing', label: 'Make the postal dockets from', type: 'integer', unit: 'o\'clock, UK time', min: 0, max: 23,
    description: 'The hour of the day (UK time, 24-hour clock) from which the watcher makes the postal dockets, e.g. 17 for 5 pm. Set it after the last batch of the day is normally docketed.',
    usedBy: 'The watcher, when Make the postal dockets automatically is on.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'productionDays', column: 'production_days', group: 'Production days', label: 'Production days', type: 'weekdays',
    description: 'The days of the week work is done on. A batch is always mailed on a production day: if the day after it is made is not one (a weekend, say), its mailing date is the next that is. The production summary and the automatic postal dockets are made on production days only.',
    usedBy: 'The mailing date of each new batch, the watcher\u2019s production summary and its automatic postal dockets.',
    appliesTo: 'Batches made from now on; the mailing date of a batch that already exists does not change. The watcher\u2019s schedules within a minute.',
  },
  {
    key: 'productionDaysSkipBankHolidays', column: 'production_days_skip_bank_holidays', group: 'Production days', label: 'Bank holidays are not production days', type: 'boolean',
    description: 'When on, a bank holiday is never a production day, even on a day ticked above: a batch that would be mailed on one is mailed on the next production day (a Monday bank holiday gives Tuesday). When off, a bank holiday counts like any other day. The bank holidays are the ones listed on the Bank holidays tab.',
    usedBy: 'The mailing date of each new batch, the watcher\u2019s production summary and its automatic postal dockets.',
    appliesTo: 'Batches made from now on; the mailing date of a batch that already exists does not change. The watcher\u2019s schedules within a minute.',
  },
  {
    key: 'productionSummaryAutomatic', column: 'production_summary_automatic', group: 'Production summary', label: 'Make the production summary automatically', type: 'boolean',
    description: 'When on, the watcher makes the production summary (the batches to be mailed today, by customer and brand, for production) on production days (see Production days), once the time below has passed. It saves the PDF in the folder below and/or e-mails it to the recipients below. It makes it once for each day: if the watcher was not running at that time it makes it when it next runs that day. The report can also be made by hand at any time on the Reports page.',
    usedBy: 'The watcher, checked every minute. It needs a folder or e-mail recipients (or both); the e-mail needs the mail server under Email settings.',
    appliesTo: 'Within a minute. Switching it on after the time has passed makes today\u2019s report straight away.',
  },
  {
    key: 'productionSummaryTime', column: 'production_summary_time', group: 'Production summary', label: 'Make the production summary at', type: 'time', unit: 'UK time',
    description: 'The time of day (UK time, 24-hour clock) from which the watcher makes the production summary, e.g. 06:00. The report is for that day\u2019s mailing date, so it reflects the batches imported up to this time.',
    usedBy: 'The watcher, when Make the production summary automatically is on.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'productionSummaryFolder', column: 'production_summary_folder', group: 'Production summary', label: 'Production summary folder', type: 'text', folder: true,
    description: 'Folder the production summary PDF is saved in, named like IntelliDoc_Production_Summary_10-12-26.pdf. It must already exist and the watcher must be able to write to it. Leave it empty to only e-mail the report.',
    usedBy: 'The watcher, when it makes the production summary automatically.',
    appliesTo: 'Next time the production summary is made.',
  },
  {
    key: 'productionSummaryRecipients', column: 'production_summary_recipients', group: 'Production summary', label: 'Production summary e-mail recipients', type: 'emails',
    description: 'Who gets the production summary e-mail, with the PDF attached. The first address is the To; the others are Cc. Separate addresses with commas. Leave it empty to only save the PDF in the folder.',
    usedBy: 'The watcher, when it makes the production summary automatically. The mail server is set under Email settings, and nothing is sent while Send e-mail is off.',
    appliesTo: 'Next time the production summary is made.',
  },
  {
    key: 'emailEnabled', column: 'email_enabled', group: 'Email settings', label: 'Send e-mail', type: 'boolean',
    description: 'Master switch for e-mail sent by IntelliDoc. Off keeps every e-mail from being sent. The test button on this tab sends one whatever this says, so you can check the settings first.',
    usedBy: 'Every e-mail IntelliDoc sends: the watcher\'s alerts, the run sheet e-mail and the postal dockets. While it is off, none is sent (the test button still works).',
    appliesTo: 'Saved immediately. Takes effect on the next e-mail, with no restart.',
  },
  {
    key: 'smtpFromName', column: 'smtp_from_name', group: 'Email settings', label: 'SMTP \'from\' name', type: 'text',
    description: 'The name e-mails show as the sender, e.g. IntelliDoc.',
    usedBy: 'Every e-mail IntelliDoc sends, and the test e-mail button.',
    appliesTo: 'Saved immediately. Takes effect on the next e-mail, with no restart.',
  },
  {
    key: 'smtpFromAddress', column: 'smtp_from_address', group: 'Email settings', label: 'SMTP \'from\' address', type: 'email',
    description: 'The address e-mails are sent from. The mail server may insist it is one the SMTP user is allowed to send as.',
    usedBy: 'Every e-mail IntelliDoc sends, and the test e-mail button.',
    appliesTo: 'Saved immediately. Takes effect on the next e-mail, with no restart.',
  },
  {
    key: 'smtpReplyTo', column: 'smtp_reply_to', group: 'Email settings', label: 'SMTP \'reply to\'', type: 'email',
    description: 'Where replies go, if not to the \'from\' address. Leave empty to use the \'from\' address.',
    usedBy: 'Every e-mail IntelliDoc sends, and the test e-mail button.',
    appliesTo: 'Saved immediately. Takes effect on the next e-mail, with no restart.',
  },
  {
    key: 'smtpServer', column: 'smtp_server', group: 'Email settings', label: 'SMTP server', type: 'text',
    description: 'Host name of the mail server, e.g. smtp.office365.com.',
    usedBy: 'Every e-mail IntelliDoc sends, and the test e-mail button.',
    appliesTo: 'Saved immediately. Takes effect on the next e-mail, with no restart.',
  },
  {
    key: 'smtpPort', column: 'smtp_port', group: 'Email settings', label: 'SMTP port', type: 'integer', unit: 'port', min: 1, max: 65535,
    description: 'Port of the mail server. 587 (STARTTLS) is usual; 465 uses TLS from the start; 25 is plain.',
    usedBy: 'Every e-mail IntelliDoc sends, and the test e-mail button.',
    appliesTo: 'Saved immediately. Takes effect on the next e-mail, with no restart.',
  },
  {
    key: 'smtpUsername', column: 'smtp_username', group: 'Email settings', label: 'SMTP username', type: 'text',
    description: 'The user to sign in to the mail server with. Leave empty if the server needs no sign-in.',
    usedBy: 'Every e-mail IntelliDoc sends, and the test e-mail button.',
    appliesTo: 'Saved immediately. Takes effect on the next e-mail, with no restart.',
  },
  {
    key: 'smtpPassword', column: 'smtp_password', group: 'Email settings', label: 'SMTP password', type: 'secret',
    description: 'The password for the SMTP username. It is stored encrypted and is never shown again: type a new one to replace it, or use Remove to clear it.',
    usedBy: 'Every e-mail IntelliDoc sends, and the test e-mail button. It is read on the server only and never sent to a browser. Each program that sends mail (the API and the watcher) needs INTELLIDOC_SECRET_KEY in its .env file to decrypt it.',
    appliesTo: 'Saved immediately. Takes effect on the next e-mail, with no restart.',
  },
  {
    key: 'hpodEndpoint', column: 'hpod_endpoint', group: 'H-POD API settings', label: 'Endpoint', type: 'url',
    description: 'The web address of the H-POD API, starting http:// or https://. A bare address such as https://api-uk.h-pod.co.uk gets /v3 added.',
    usedBy: 'The H-POD page and the test button on this tab.',
    appliesTo: 'Saved immediately. The H-POD page signs in again with the new details.',
  },
  {
    key: 'hpodInstance', column: 'hpod_instance', group: 'H-POD API settings', label: 'Instance', type: 'text',
    description: 'The H-POD instance to sign in to. Ask your H-POD provider for it.',
    usedBy: 'The H-POD page and the test button on this tab.',
    appliesTo: 'Saved immediately. The H-POD page signs in again with the new details.',
  },
  {
    key: 'hpodAccountCode', column: 'hpod_account_code', group: 'H-POD API settings', label: 'Account code', type: 'text',
    description: 'The "login" value of the H-POD account to sign in to.',
    usedBy: 'The H-POD page and the test button on this tab.',
    appliesTo: 'Saved immediately. The H-POD page signs in again with the new details.',
  },
  {
    key: 'hpodUsername', column: 'hpod_username', group: 'H-POD API settings', label: 'Username', type: 'text',
    description: 'The e-mail address of the H-POD user to sign in as.',
    usedBy: 'The H-POD page and the test button on this tab.',
    appliesTo: 'Saved immediately. The H-POD page signs in again with the new details.',
  },
  {
    key: 'hpodPassword', column: 'hpod_password', group: 'H-POD API settings', label: 'Password', type: 'secret',
    description: 'The password for the H-POD user. It is stored encrypted and is never shown again: type a new one to replace it, or use Remove to clear it.',
    usedBy: 'The H-POD page and the test button on this tab. It is read on the server only and never sent to a browser.',
    appliesTo: 'Saved immediately. The H-POD page signs in again with the new details.',
  },
  {
    key: 'docuwareEnabled', column: 'docuware_enabled', group: 'DocuWare archive', label: 'Archive in DocuWare', type: 'boolean',
    description: 'When on, each mailpiece of a customer that archives mailpieces is sent to the DocuWare cabinet once its batch is docketed. Switch it on only when the cabinet and the field names below have been checked with npm run archive:docuware-test.',
    usedBy: 'The watcher.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'docuwareUrl', column: 'docuware_url', group: 'DocuWare archive', label: 'DocuWare Cloud URL', type: 'url',
    description: 'The web address of your DocuWare Cloud organisation, for example https://yourcompany.docuware.cloud. Leave off anything after the host name.',
    usedBy: 'The watcher, when it archives a mailpiece in DocuWare.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'docuwareCabinetId', column: 'docuware_cabinet_id', group: 'DocuWare archive', label: 'File cabinet ID', type: 'text', wide: true,
    description: 'The ID of the file cabinet the mailpieces go in (a long code with dashes). The DocuWare administrator can find it in Configuration, File Cabinets.',
    usedBy: 'The watcher, when it archives a mailpiece in DocuWare.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'docuwareUsername', column: 'docuware_username', group: 'DocuWare archive', label: 'Service user name', type: 'text',
    description: 'The DocuWare user the archive signs in as (a service user that can store documents in the cabinet below).',
    usedBy: 'The watcher, when it archives a mailpiece in DocuWare, and npm run archive:docuware-test.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'docuwarePassword', column: 'docuware_password', group: 'DocuWare archive', label: 'Service user password', type: 'secret',
    description: 'The password for the DocuWare user. It is stored encrypted and is never shown again: type a new one to replace it, or use Remove to clear it.',
    usedBy: 'The watcher, which decrypts it with INTELLIDOC_SECRET_KEY in its own .env file. It is never sent to a browser.',
    appliesTo: 'Within a minute. Needs the same INTELLIDOC_SECRET_KEY in the API\'s and the watcher\'s .env files.',
  },
  ...DOCUWARE_FIELD_SETTINGS,
  {
    key: 'docuwareDocumentTypeValue', column: 'docuware_document_type_value', group: 'DocuWare archive', label: 'Document type text', type: 'text',
    description: 'The text every archived mailpiece is given in the Document Type field (for example Mailpiece). It is sent only when the Document Type field name above is set.',
    usedBy: 'The watcher, when it archives a mailpiece in DocuWare.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'docuwareDocumentStatusValue', column: 'docuware_document_status_value', group: 'DocuWare archive', label: 'Document status text', type: 'text',
    description: 'The text every archived mailpiece is given in the Document Status field (for example Archived). It is sent only when the Document Status field name above is set.',
    usedBy: 'The watcher, when it archives a mailpiece in DocuWare.',
    appliesTo: 'Within a minute.',
  },
  {
    key: 'historyRetentionYears', column: 'history_retention_years', group: 'Data retention', label: 'Keep the history of changes for', type: 'integer', unit: 'years', min: 1, max: 50,
    description: 'How long the database keeps the earlier versions of accounts, stock items, envelope settings, costing models and rates, postal rates and these settings, so a price or a setting can be explained afterwards. Older versions are removed by SQL Server itself.',
    usedBy: 'The history tables behind accounts, stock, costing, postal rates and settings. Saving this changes how long each of them keeps old versions.',
    appliesTo: 'When you save. It works on SQL Server 2017 or later with the database at compatibility level 140 or higher; on an older server the number is saved but nothing is removed automatically.',
  },
  {
    key: 'recipientRetentionMonths', column: 'recipient_retention_months', group: 'Data retention', label: 'Keep recipient addresses for', type: 'integer', unit: 'months', min: 1, max: 600,
    description: 'How long a recipient\u2019s address is kept after the job\u2019s export date. After that the address lines below the name are removed; the name, the postcode and everything about the mailpiece (counts, weights, prices, account, brand, envelope) stay, so reports and invoices are unchanged. A customer can have its own period on its Details tab. An address shared by several mailpieces is kept until the newest of them has passed its period.',
    usedBy: 'The folder watcher, once a day and shortly after it starts. It removes address lines in batches and writes a line to the change history of each run. Print files and the XML and PDF a job came from are outside the database and are removed by the workflow software.',
    appliesTo: 'At the next daily run. Shortening the period makes more addresses due then, and lines that have been removed cannot be brought back. To see what would go first, run npm run db:purge-recipients -- --preview in the ingest folder.',
  },
  {
    key: 'identityRetentionMonths', column: 'identity_retention_months', group: 'Data retention', label: 'Keep recipient names and postcodes for', type: 'integer', unit: 'months', min: 1, max: 600,
    description: 'How long a recipient\u2019s name and postcode are kept after the job\u2019s export date. After that the name (line 1 of the address), the postcode and the best-effort first name and surname on the letters are removed, so the mailpiece no longer says who it was for. The mailpieces and letters themselves, with their counts, weights, prices, account, brand and envelope, and the country, stay, so reports, invoices and dockets are unchanged. This is a company setting; a customer\u2019s own address period does not change it. It should be longer than the period for addresses: the name goes only after the address lines have gone.',
    usedBy: 'The folder watcher, once a day and shortly after it starts, after the address lines have been removed. It works in batches and writes a line to the change history of each run.',
    appliesTo: 'At the next daily run. Shortening the period makes more names due then, and names that have been removed cannot be brought back. To see what would go first, run npm run db:purge-identity -- --preview in the ingest folder.',
  },
];

/** Groups whose settings are labelled without the group's name (the heading says it): Width under Page size, Left under Envelope window, Left under Sequence number, Left under Data Matrix. */
const NAMED_BY_GROUP = new Set<string>(['H-POD API settings', 'DocuWare archive', 'Network access', 'Workflow server', 'Bluecrest File-Based folders', 'Page size', 'Envelope window', 'Sequence number', 'Data Matrix', 'Pack start dot']);
/** The setting's full name, for messages and the change log, where the heading is not there to say which "Left" it is: "Sequence number: left". */
export function nameOf(def: SettingDef): string {
  return NAMED_BY_GROUP.has(def.group) ? `${def.group}: ${def.label.charAt(0).toLowerCase()}${def.label.slice(1)}` : def.label;
}

export const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

/** Longest folder path or name, and longest password. */
const MAX_TEXT = 500, MAX_SECRET = 200;

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

export function parseEmails(text: string): string[] {
  return text.split(/[;,\s]+/).map((x) => x.trim()).filter(Boolean);
}

/** Returns the cleaned value, or an error message. `options` are the allowed values of a select. */
export function validate(def: SettingDef, raw: unknown, options?: string[]): { value: SettingValue } | { error: string } {
  switch (def.type) {
    case 'boolean':
      return typeof raw === 'boolean' ? { value: raw } : { error: `${nameOf(def)} must be on or off` };
    case 'number':
    case 'integer': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return { error: `${nameOf(def)} must be a number` };
      if (def.type === 'integer' && !Number.isInteger(raw)) return { error: `${nameOf(def)} must be a whole number` };
      if (def.min !== undefined && raw < def.min) return { error: `${nameOf(def)} must be at least ${def.min}` };
      if (def.allowed && !def.allowed.includes(raw)) return { error: `${nameOf(def)} must be one of: ${def.allowed.join(', ')}` };
      if (def.max !== undefined && raw > def.max) return { error: `${nameOf(def)} must be at most ${def.max}` };
      return { value: raw };
    }
    case 'select':
      if (typeof raw !== 'string') return { error: `${nameOf(def)} must be one of the listed values` };
      return !options || options.includes(raw) ? { value: raw } : { error: `${nameOf(def)} must be one of: ${options.join(', ')}` };
    case 'text': {
      if (typeof raw !== 'string') return { error: `${nameOf(def)} must be text` };
      const t = raw.trim();
      if (t.length > MAX_TEXT) return { error: `${nameOf(def)} must be at most ${MAX_TEXT} characters` };
      if (/[\u0000-\u001f]/.test(t)) return { error: `${nameOf(def)} cannot contain line breaks or control characters` };
      return { value: t };
    }
    case 'email': {
      if (typeof raw !== 'string') return { error: `${nameOf(def)} must be text` };
      const t = raw.trim();
      return t === '' || EMAIL.test(t) ? { value: t } : { error: `${nameOf(def)}: not an e-mail address: ${t}` };
    }
    case 'url': {
      if (typeof raw !== 'string') return { error: `${nameOf(def)} must be text` };
      const t = raw.trim();
      if (t === '') return { value: t };
      if (t.length > MAX_TEXT) return { error: `${nameOf(def)} must be at most ${MAX_TEXT} characters` };
      try { const u = new URL(t); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('scheme'); } catch { return { error: `${nameOf(def)} must be a web address starting http:// or https://` }; }
      return { value: t };
    }
    case 'secret': {
      if (typeof raw !== 'string' || raw === '') return { error: `${nameOf(def)} must be text (use Remove to clear it)` };
      if (raw.length > MAX_SECRET) return { error: `${nameOf(def)} must be at most ${MAX_SECRET} characters` };
      return { value: raw };
    }
    case 'time': {
      if (typeof raw !== 'string' || parseTime(raw) === null) return { error: `${nameOf(def)} must be a time of day, like 06:00` };
      return { value: raw.trim() };
    }
    case 'weekdays': {
      const days = typeof raw === 'string' ? parseDays(raw) : null;
      if (days === null) return { error: `${nameOf(def)} must be days of the week (Mon, Tue, Wed, Thu, Fri, Sat, Sun)` };
      return days.length ? { value: formatDays(days) } : { error: `${nameOf(def)}: choose at least one day` };
    }
    case 'emails': {
      if (typeof raw !== 'string') return { error: `${nameOf(def)} must be text` };
      const list = parseEmails(raw);
      const bad = list.filter((e) => !EMAIL.test(e));
      if (bad.length) return { error: `Not an e-mail address: ${bad.join(', ')}` };
      return { value: list.join(', ') };
    }
  }
}
