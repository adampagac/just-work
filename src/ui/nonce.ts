import { randomBytes } from 'crypto';

/** Nonce for a webview's Content-Security-Policy `script-src`: 128 random bits from the OS CSPRNG. */
export const cspNonce = () => randomBytes(16).toString('base64');
