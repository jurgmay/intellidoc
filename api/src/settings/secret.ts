/**
 * The saved passwords (network, SMTP, H-POD) are encrypted with INTELLIDOC_SECRET_KEY; the encryption itself is in ingest/src/secret.ts because the watcher has to read them too.
 * Lose the key and a saved password cannot be read: enter it again.
 */
export { SecretBox, secretBoxFromEnv } from '../../../ingest/src/secret.js';

export class SecretKeyMissing extends Error {
  constructor() { super('The password cannot be saved because INTELLIDOC_SECRET_KEY is not set in the API\'s .env file (any passphrase of 16 characters or more). Set it, restart the API and save again.'); }
}
