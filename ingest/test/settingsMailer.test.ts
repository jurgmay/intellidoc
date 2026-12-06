import { describe, expect, it, vi } from 'vitest';
import type sql from 'mssql';
import { fromHeader, legacySmtpEnvWarning, SettingsMailer, smtpFromParts } from '../src/mail.js';
import { SecretBox } from '../src/secret.js';

const box = new SecretBox('a test passphrase of 16+');
type Row = { email_enabled: boolean; smtp_server: string; smtp_port: number; smtp_username: string; smtp_password: string; smtp_from_name: string; smtp_from_address: string; smtp_reply_to: string };
const row = (over: Partial<Row> = {}): Row => ({ email_enabled: true, smtp_server: 'mail.example.com', smtp_port: 25, smtp_username: '', smtp_password: '', smtp_from_name: 'IntelliDoc', smtp_from_address: 'id@example.com', smtp_reply_to: '', ...over });
/** A pool that answers the one query the mailer makes. */
const poolOf = (r: Row | undefined): (() => Promise<sql.ConnectionPool>) => async () => ({ request: () => ({ query: async () => ({ recordset: r ? [r] : [] }) }) }) as unknown as sql.ConnectionPool;

describe('the mail settings', () => {
  it('builds the SMTP settings and says what is missing', () => {
    const parts = { server: ' mail.example.com ', port: 587, username: '', fromName: 'Latcham "IntelliDoc"', fromAddress: 'id@example.com', replyTo: '' };
    expect(smtpFromParts(parts, null)).toEqual({ smtp: { host: 'mail.example.com', port: 587, secure: false, user: undefined, pass: undefined, from: '"Latcham IntelliDoc" <id@example.com>', replyTo: undefined } });
    expect(smtpFromParts({ ...parts, port: 465 }, null)).toMatchObject({ smtp: { secure: true } });
    expect(smtpFromParts({ ...parts, server: '' }, null)).toEqual({ error: 'Enter the SMTP server first.' });
    expect(smtpFromParts({ ...parts, fromAddress: '' }, null)).toEqual({ error: "Enter the SMTP 'from' address first." });
    expect(smtpFromParts({ ...parts, username: 'u' }, null)).toEqual({ error: 'There is an SMTP username but no password. Type the password first.' });
    expect(smtpFromParts({ ...parts, username: 'u' }, 'pw')).toMatchObject({ smtp: { user: 'u', pass: 'pw' } });
    expect(fromHeader('', 'a@b.com')).toBe('a@b.com');
  });
  it('warns about the old SMTP lines in a .env file', () => {
    expect(legacySmtpEnvWarning({ SMTP_HOST: 'smtp.example.com' })).toMatch(/no longer used/);
    expect(legacySmtpEnvWarning({})).toBeNull();
  });
});

describe('SettingsMailer', () => {
  it('is available when e-mail is on and a server and from address are set', async () => {
    expect(await new SettingsMailer(poolOf(row()), null).unavailable()).toBeNull();
  });
  it('is switched off by "Send e-mail", and send refuses with the same reason', async () => {
    const m = new SettingsMailer(poolOf(row({ email_enabled: false })), null);
    expect(await m.unavailable()).toMatch(/switched off in Settings/);
    await expect(m.send(['a@b.com'], 's', 't')).rejects.toThrow(/switched off in Settings/);
  });
  it('says when there is no server or from address', async () => {
    expect(await new SettingsMailer(poolOf(row({ smtp_server: '' })), null).unavailable()).toBe('Enter the SMTP server first.');
    expect(await new SettingsMailer(poolOf(row({ smtp_from_address: '' })), null).unavailable()).toMatch(/from' address/);
  });
  it('decrypts the saved password with the secret key', async () => {
    const r = row({ smtp_username: 'u', smtp_password: box.encrypt('s3cret') });
    expect(await new SettingsMailer(poolOf(r), box).unavailable()).toBeNull();
    expect(await new SettingsMailer(poolOf(r), null).unavailable()).toMatch(/INTELLIDOC_SECRET_KEY is not set/);
    expect(await new SettingsMailer(poolOf(r), new SecretBox('another passphrase 16+')).unavailable()).toMatch(/cannot be read/);
  });
  it('needs no key when there is no username', async () => {
    expect(await new SettingsMailer(poolOf(row({ smtp_password: box.encrypt('x') })), null).unavailable()).toBeNull();
  });
  it('reads the settings again each time, so a change applies without a restart', async () => {
    let r = row({ email_enabled: false });
    const m = new SettingsMailer(async () => ({ request: () => ({ query: async () => ({ recordset: [r] }) }) }) as unknown as sql.ConnectionPool, null);
    expect(await m.unavailable()).not.toBeNull();
    r = row();
    expect(await m.unavailable()).toBeNull();
  });
  it('reports a settings row or database that cannot be read instead of throwing', async () => {
    expect(await new SettingsMailer(poolOf(undefined), null).unavailable()).toMatch(/settings row is missing/);
    const broken = vi.fn(async () => { throw new Error('connection lost'); });
    expect(await new SettingsMailer(broken, null).unavailable()).toMatch(/could not be read: connection lost/);
  });
});
