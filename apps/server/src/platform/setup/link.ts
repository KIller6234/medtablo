// The address of the setup page that goes into the link. It comes from the server's own
// configuration (PLATFORM_SETUP_URL, or the first of PLATFORM_ORIGINS + SUPERADMIN_BASE_PATH),
// never from a command argument.
import { loadConfig, type Config } from '../../config.js';

const isLocal = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

export function setupPageUrl(env: NodeJS.ProcessEnv = process.env): URL {
  return setupUrlOf(loadConfig(env), env.PLATFORM_SETUP_URL?.trim());
}

/** The same for a running server, from its own configuration. */
export function setupUrlOf(
  config: Pick<Config, 'platformOrigins' | 'superadminBasePath'>,
  configured: string | undefined,
): URL {
  const raw = configured || `${config.platformOrigins[0] ?? ''}${config.superadminBasePath}/setup`;
  if (!raw.startsWith('http')) {
    throw new Error('Set PLATFORM_ORIGINS or PLATFORM_SETUP_URL: there is no address for the link');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('PLATFORM_SETUP_URL is not a valid address');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      'PLATFORM_SETUP_URL must be a plain address without credentials, a query or a fragment',
    );
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url.hostname))) {
    throw new Error('PLATFORM_SETUP_URL must use https (http only for localhost)');
  }
  if (config.platformOrigins.length > 0 && !config.platformOrigins.includes(url.origin)) {
    throw new Error('PLATFORM_SETUP_URL must be on one of the PLATFORM_ORIGINS');
  }
  return url;
}

export function setupLink(page: URL, token: string): string {
  const url = new URL(page);
  // A fragment never reaches a server, a proxy log or a Referer header.
  url.hash = `token=${token}`;
  return url.toString();
}
