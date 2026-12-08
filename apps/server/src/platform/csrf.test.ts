import { describe, expect, it } from 'vitest';
import { isPlatformRoute } from './csrf.js';

describe('isPlatformRoute', () => {
  it.each(['/api/platform', '/api/platform/', '/api/platform/auth/login', '/api/platform/x/:id'])(
    '%s is a platform route',
    (url) => expect(isPlatformRoute(url)).toBe(true),
  );

  it.each([undefined, '/api/platforms', '/api/auth/login', '/api/player/state'])(
    '%s is not',
    (url) => expect(isPlatformRoute(url)).toBe(false),
  );
});
