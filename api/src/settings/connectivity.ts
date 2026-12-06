/** The checks behind the test buttons on Settings > Connectivity. They use the values on screen, saved or not. */
import { fromHeader, smtpFromParts, SmtpMailer, type SmtpSettings } from '../../../ingest/src/mail.js';
export { fromHeader };
import { parseEmails, type SettingValue } from './catalogue.js';
import type { HpodConfig } from '../../../ingest/src/hpod/client.js';
import { testHpodSignIn } from '../hpod/service.js';

export interface TestResult { ok: boolean; message: string }

export interface Connectivity {
  /** Sends a test e-mail to these addresses through this server. Never throws: a failure is the result. */
  sendTestEmail(smtp: SmtpSettings, to: string[]): Promise<TestResult>;
  /** Signs in to H-POD with POST /authenticate and these details (`missing` lists the empty ones). Never throws. */
  testHpod(config: HpodConfig, missing: string[]): Promise<TestResult>;
}

/** The SMTP settings from the e-mail settings on screen, or what is missing (the rule is shared with the programs that send: ingest/src/mail.ts). */
export function smtpFromValues(v: Record<string, SettingValue>, password: string | null): { smtp: SmtpSettings } | { error: string } {
  return smtpFromParts({ server: String(v['smtpServer'] ?? ''), port: Number(v['smtpPort']), username: String(v['smtpUsername'] ?? ''), fromName: String(v['smtpFromName'] ?? ''),
    fromAddress: String(v['smtpFromAddress'] ?? ''), replyTo: String(v['smtpReplyTo'] ?? '') }, password);
}

/** Who the test e-mail goes to: the alert recipients (Settings > General), the addresses the system's own messages go to. */
export const testEmailRecipients = (v: Record<string, SettingValue>): string[] => parseEmails(String(v['alertRecipients'] ?? ''));

const clip = (s: string): string => (s.length > 300 ? `${s.slice(0, 300)}...` : s);

export async function sendTestEmail(smtp: SmtpSettings, to: string[], mailer: { send: SmtpMailer['send'] } = new SmtpMailer(smtp)): Promise<TestResult> {
  try {
    await mailer.send(to, 'IntelliDoc test e-mail', `This is a test e-mail from IntelliDoc.\n\nMail server: ${smtp.host}:${smtp.port}\nSent: ${new Date().toISOString()}\n\nIf you can read this, the e-mail settings work.`);
    return { ok: true, message: `Test e-mail sent to ${to.join(', ')}. Check the inbox.` };
  } catch (e) {
    const err = e as Error & { code?: string; responseCode?: number };
    return { ok: false, message: clip(`The test e-mail could not be sent${err.code ? ` (${err.code})` : ''}: ${err.message}`) };
  }
}

export const realConnectivity: Connectivity = { sendTestEmail: (smtp, to) => sendTestEmail(smtp, to), testHpod: (config, missing) => testHpodSignIn(config, missing) };
