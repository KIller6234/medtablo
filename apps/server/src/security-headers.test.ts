// Per-zone security headers (ADR 0027): the superadmin and the cabinet get different policies.
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { boardCsp, BOARD_DIRECTIVES, cspFor, DIRECTIVES, zoneOf } from './security-headers.js';

const cfg = loadConfig({ SESSION_SECRET: 'session-secret-session-secret-session-123' });

describe('zoneOf', () => {
  it('maps paths to zones on a segment boundary', () => {
    expect(zoneOf('/admin', cfg)).toBe('superadmin');
    expect(zoneOf('/admin/', cfg)).toBe('superadmin');
    expect(zoneOf('/admin/clients/1', cfg)).toBe('superadmin');
    expect(zoneOf('/api/platform/auth/me', cfg)).toBe('superadmin');
    expect(zoneOf('/organization/login', cfg)).toBe('cabinet');
    expect(zoneOf('/organization', cfg)).toBe('cabinet');
    expect(zoneOf('/administrator', cfg)).toBe('other');
    expect(zoneOf('/organizations', cfg)).toBe('other');
    expect(zoneOf('/api/doctors', cfg)).toBe('other');
    expect(zoneOf('/', cfg)).toBe('other');
  });
});

describe('cspFor', () => {
  it.each(['superadmin', 'cabinet'] as const)('%s: strict, no inline script, no framing', (z) => {
    const csp = cspFor(z);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("img-src 'self' data:");
    expect(csp).not.toMatch(/unsafe-/);
    expect(csp).not.toContain('frame-src');
  });

  it('the two policies come from separate lists: changing one leaves the other alone', () => {
    const before = cspFor('cabinet');
    DIRECTIVES.superadmin.push("frame-src 'self'");
    try {
      expect(cspFor('superadmin')).toContain("frame-src 'self'");
      expect(cspFor('cabinet')).toBe(before);
    } finally {
      DIRECTIVES.superadmin.pop();
    }
    expect(DIRECTIVES.superadmin).not.toBe(DIRECTIVES.cabinet);
  });
});

describe('boardCsp (the board on the site root, R1.4e)', () => {
  const csp = boardCsp();
  const directive = (name: string) =>
    csp
      .split('; ')
      .find((d) => d.startsWith(`${name} `))
      ?.slice(name.length + 1);

  it('has no unsafe-* keyword and no scheme source except data: for images and https: for frames', () => {
    expect(csp).not.toMatch(/unsafe-/);
    expect(csp.replace('frame-src https:', '')).not.toContain('https:');
    expect(csp).not.toContain('http:');
    expect(directive('style-src')).toBe("'self'");
    expect(directive('font-src')).toBe("'self'");
    expect(directive('script-src')).toBe("'self'");
    expect(directive('img-src')).toBe("'self' data:");
  });

  it('keeps the connections, the framing and the base locked to the origin', () => {
    expect(directive('default-src')).toBe("'self'");
    expect(directive('connect-src')).toBe("'self'");
    expect(directive('frame-ancestors')).toBe("'none'");
    expect(directive('object-src')).toBe("'none'");
    expect(directive('base-uri')).toBe("'self'");
    expect(directive('form-action')).toBe("'self'");
    expect(directive('script-src-attr')).toBe("'none'");
  });

  it('allows https frames for the block with a foreign page (ADR 0029) and only here', () => {
    expect(directive('frame-src')).toBe('https:');
    expect(boardCsp()).toContain("form-action 'self'; frame-src https:; frame-ancestors 'none'");
    // The zones never get it: there is no board preview in the cabinet, the superadmin frames nothing.
    for (const zone of ['superadmin', 'cabinet'] as const) {
      expect(cspFor(zone)).not.toContain('frame-src');
      expect(cspFor(zone)).not.toContain('https:');
    }
    // Our own pages still cannot be framed by anyone, the foreign site included.
    expect(directive('frame-ancestors')).toBe("'none'");
  });

  it('is its own list (not the cabinet one)', () => {
    expect(BOARD_DIRECTIVES).not.toBe(DIRECTIVES.cabinet);
  });
});
