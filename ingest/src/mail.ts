import nodemailer from 'nodemailer';
import type sql from 'mssql';
import type { SecretBox } from './secret.js';

export interface MailAttachment { filename: string; content: Uint8Array; contentType?: string }
export interface MailOptions { cc?: string[]; attachments?: MailAttachment[] }

export interface Mailer {
  send(to: string[], subject: string, text: string, options?: MailOptions): Promise<void>;
  /** false when nothing can really be sent (no SMTP server set up); anything else counts as able to send. */
  readonly configured?: boolean;
  /** Why nothing can be e-mailed right now (switched off in Settings, no server, a password that cannot be read), or null when it can. Looked at again each time, so a change in Settings applies at once. */
  unavailable?(): Promise<string | null>;
}

export interface SmtpSettings { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string; replyTo?: string }

/** `"Name" <address>`, or just the address when there is no name. Quotes and backslashes are dropped from the name. */
export function fromHeader(name: string, address: string): string {
  const n = name.replace(/["\\\r\n]/g, '').trim();
  return n ? `"${n}" <${address}>` : address;
}

export interface SmtpParts { server: string; port: number; username: string; fromName: string; fromAddress: string; replyTo: string }

/** The SMTP settings from the e-mail settings, or what is missing. Port 465 uses TLS from the start; any other port starts plain and upgrades (STARTTLS) when the server offers it. */
export function smtpFromParts(p: SmtpParts, password: string | null): { smtp: SmtpSettings } | { error: string } {
  const server = p.server.trim(), address = p.fromAddress.trim(), user = p.username.trim();
  if (!server) return { error: 'Enter the SMTP server first.' };
  if (!address) return { error: "Enter the SMTP 'from' address first." };
  if (user && password === null) return { error: 'There is an SMTP username but no password. Type the password first.' };
  return { smtp: { host: server, port: p.port, secure: p.port === 465, user: user || undefined, pass: user ? password ?? undefined : undefined,
    from: fromHeader(p.fromName, address), replyTo: p.replyTo.trim() || undefined } };
}

/** Sends through any SMTP server (Microsoft 365: smtp.office365.com, port 587, secure=false uses STARTTLS). */
export class SmtpMailer implements Mailer {
  readonly configured = true;
  private readonly transport;
  constructor(private readonly s: SmtpSettings) {
    this.transport = nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: s.user ? { user: s.user, pass: s.pass ?? '' } : undefined,
      // a wrong host or a blocked port should fail in seconds, not after nodemailer's two minute defaults
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 });
  }
  async send(to: string[], subject: string, text: string, options: MailOptions = {}): Promise<void> {
    await this.transport.sendMail({
      from: this.s.from, replyTo: this.s.replyTo || undefined, to: to.join(', '), cc: options.cc?.length ? options.cc.join(', ') : undefined, subject, text,
      attachments: options.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.contentType ?? 'application/pdf' })),
    });
  }
}

/** Used when no SMTP settings are configured: alerts only reach the log. */
export class LogMailer implements Mailer {
  readonly configured = false;
  constructor(private readonly log: (level: 'info' | 'warn' | 'error', msg: string) => void) {}
  async send(to: string[], subject: string, text: string, options: MailOptions = {}): Promise<void> {
    this.log('warn', `E-mail NOT sent (SMTP not configured). To: ${to.join(', ') || '(nobody)'}${options.cc?.length ? ` Cc: ${options.cc.join(', ')}` : ''} | ${subject}${options.attachments?.length ? ` | ${options.attachments.length} attachment(s)` : ''}\n${text}`);
  }
}


interface MailRow { email_enabled: boolean; smtp_server: string; smtp_port: number; smtp_username: string; smtp_password: string; smtp_from_name: string; smtp_from_address: string; smtp_reply_to: string }

/**
 * Sends through the mail server in Settings (Email settings), read again for each use so a change applies at once. "Send e-mail" is the master switch: while it is off nothing is sent,
 * and `unavailable()` says so. The saved password is decrypted with INTELLIDOC_SECRET_KEY, which therefore has to be in the .env of every program that sends mail.
 */
export class SettingsMailer implements Mailer {
  constructor(private readonly pool: () => Promise<sql.ConnectionPool>, private readonly secrets: SecretBox | null) {}

  private async load(): Promise<{ smtp: SmtpSettings } | { error: string }> {
    const r = (await (await this.pool()).request().query<MailRow>(
      'SELECT email_enabled, smtp_server, smtp_port, smtp_username, smtp_password, smtp_from_name, smtp_from_address, smtp_reply_to FROM intellidoc.settings WHERE settings_id = 1')).recordset[0];
    if (!r) return { error: 'The settings row is missing, so the mail server is not known.' };
    if (!r.email_enabled) return { error: 'E-mail is switched off in Settings (Email settings, Send e-mail), so nothing is sent.' };
    let password: string | null = null;
    if (r.smtp_username.trim() && r.smtp_password) {
      if (!this.secrets) return { error: 'The SMTP password is saved in Settings, but INTELLIDOC_SECRET_KEY is not set in the .env file of this program, so it cannot be read.' };
      try { password = this.secrets.decrypt(r.smtp_password); } catch { return { error: 'The saved SMTP password cannot be read (INTELLIDOC_SECRET_KEY is not the key it was saved with). Enter it again in Settings.' }; }
    }
    return smtpFromParts({ server: r.smtp_server, port: r.smtp_port, username: r.smtp_username, fromName: r.smtp_from_name, fromAddress: r.smtp_from_address, replyTo: r.smtp_reply_to }, password);
  }

  async unavailable(): Promise<string | null> {
    try { const r = await this.load(); return 'error' in r ? r.error : null; } catch (e) { return `The mail settings could not be read: ${(e as Error).message}`; }
  }

  async send(to: string[], subject: string, text: string, options: MailOptions = {}): Promise<void> {
    const r = await this.load();
    if ('error' in r) throw new Error(r.error);
    await new SmtpMailer(r.smtp).send(to, subject, text, options);
  }
}

/** For a program that still has the old SMTP_* lines in its .env: they are no longer read, and this says so. */
export function legacySmtpEnvWarning(env: Record<string, string | undefined>): string | null {
  return env['SMTP_HOST'] ? 'SMTP_HOST (and the other SMTP_* lines) in the .env file are no longer used. The mail server is set in Settings (Email settings); remove them from the .env.' : null;
}
