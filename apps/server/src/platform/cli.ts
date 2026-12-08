// Shared by the platform command line tools.
import { loadConfig } from '../config.js';
import { readNewPassword } from '../users/read-password.js';

/**
 * The key must be given explicitly: the production env file carries no NODE_ENV, so the development
 * fallback to SESSION_SECRET would encrypt a TOTP secret that the production server cannot open.
 */
export function requirePlatformKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = env.PLATFORM_KEY_SECRET;
  // Validates the length and refuses the placeholder.
  loadConfig(env);
  if (!key) {
    throw new Error('Set PLATFORM_KEY_SECRET first: the TOTP secret is encrypted with it');
  }
  return key;
}

/** PLATFORM_USER_PASSWORD or a hidden prompt, never an argument. */
export const readPlatformPassword = async (): Promise<string> =>
  process.env.PLATFORM_USER_PASSWORD || (await readNewPassword(process.stdin, process.stderr));

export const totpInstructions = (secret: string, uri: string): string[] => [
  'Add this to an authenticator app now: it is shown only once.',
  `  Secret: ${secret}`,
  `  URI:    ${uri}`,
];
