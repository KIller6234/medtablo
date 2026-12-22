// СА-12 (ADR 0048): the master key of the config as a box; null when production has no key.
import type { Config } from '../../config.js';
import { createSecretBox, type SecretBox } from './secret-box.js';

export function createSecretBoxFor(config: Config): SecretBox | null {
  if (!config.platformSecretsKey) return null;
  return createSecretBox({
    current: config.platformSecretsKey,
    ...(config.platformSecretsKeyPrevious ? { previous: [config.platformSecretsKeyPrevious] } : {}),
  });
}
