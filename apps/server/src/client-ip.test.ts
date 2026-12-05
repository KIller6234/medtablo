import { describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { compileCidrMatcher, parseAddress } from './cidr.js';
import { CLOUDFLARE_CIDRS } from './cloudflare-ranges.js';
import {
  createClientIpResolver,
  createCloudflareHint,
  createCloudflareMatcher,
  ipBucketKey,
} from './client-ip.js';

/** Minimal stand-in for `FastifyRequest` as seen by the resolver: `ip` + headers. */
function fakeReq(ip: string, headers: Record<string, string | string[]> = {}): FastifyRequest {
  return { ip, headers } as unknown as FastifyRequest;
}

const CF_EDGE = '173.245.48.7'; // inside 173.245.48.0/20
const NOT_CF = '10.0.0.5'; // a private address, not a Cloudflare range

describe('parseAddress', () => {
  it('accepts IPv4 and normalizes IPv4-mapped IPv6', () => {
    expect(parseAddress('1.2.3.4')?.v4).toBe(true);
    expect(parseAddress('2606:4700::1')?.v4).toBe(false);
    expect(parseAddress('::ffff:1.2.3.4')?.v4).toBe(true);
  });

  it('rejects zone indexes, malformed input and empty strings without throwing', () => {
    expect(parseAddress('1.2.3.4%eth0')).toBeNull();
    expect(parseAddress('999.1.1.1')).toBeNull();
    expect(parseAddress('1.2.3')).toBeNull();
    expect(parseAddress('zzz')).toBeNull();
    expect(parseAddress('')).toBeNull();
    expect(parseAddress('1.2.3.4/32')).toBeNull(); // a CIDR is not an address
  });
});

describe('compileCidrMatcher', () => {
  it('matches an address inside a range and refuses just outside', () => {
    const m = compileCidrMatcher(['173.245.48.0/20']);
    expect(m('173.245.48.1')).toBe(true);
    expect(m('173.245.63.255')).toBe(true);
    expect(m('173.245.64.0')).toBe(false);
  });

  it('matches IPv6 ranges and an IPv4-mapped form of an IPv4 range', () => {
    const m = compileCidrMatcher(['2606:4700::/32', '173.245.48.0/20']);
    expect(m('2606:4700:1:2::3')).toBe(true);
    expect(m('2606:4701::1')).toBe(false);
    expect(m('::ffff:173.245.49.9')).toBe(true);
    // a plain IPv6 that is not IPv4-mapped never matches the IPv4 range
    expect(m('2001:db8::ffff:ad:f530')).toBe(false);
  });

  it('returns a matcher that always fails for an empty list', () => {
    const m = compileCidrMatcher([]);
    expect(m('8.8.8.8')).toBe(false);
  });

  it('throws on a malformed CIDR entry (fail fast on configuration)', () => {
    expect(() => compileCidrMatcher(['1.2.3.4/33'])).toThrow();
    expect(() => compileCidrMatcher(['not-an-ip/24'])).toThrow();
    expect(() => compileCidrMatcher(['8.8.8.8'])).toThrow(); // missing /prefix
  });

  it('rejects unparseable lookup addresses instead of throwing', () => {
    const m = compileCidrMatcher(CLOUDFLARE_CIDRS);
    expect(m('')).toBe(false);
    expect(m('garbage')).toBe(false);
  });

  it('accepts every embedded Cloudflare range', () => {
    const m = compileCidrMatcher(CLOUDFLARE_CIDRS);
    expect(m('garbage')).toBe(false);
    // each range contains its own network address
    for (const cidr of CLOUDFLARE_CIDRS) {
      const net = cidr.split('/')[0]!;
      expect(m(net), `${cidr} network address must match`).toBe(true);
    }
  });
});

describe('createClientIpResolver', () => {
  const on = (cidrs?: string[]) => ({
    enabled: true,
    cidrs,
    match: cidrs ? compileCidrMatcher(cidrs) : undefined,
  });

  it('trusts CF-Connecting-IP when the connection peer is a Cloudflare range', () => {
    const r = createClientIpResolver(on(['173.245.48.0/20']));
    expect(r(fakeReq(CF_EDGE, { 'cf-connecting-ip': '203.0.113.10' }))).toBe('203.0.113.10');
    // an IPv4-mapped edge address is canonicalized to IPv4 and still trusted
    expect(r(fakeReq('::ffff:' + CF_EDGE, { 'cf-connecting-ip': '203.0.113.11' }))).toBe(
      '203.0.113.11',
    );
  });

  it('ignores the header when the peer is not a Cloudflare range (forged header)', () => {
    const r = createClientIpResolver(on(['173.245.48.0/20']));
    // A direct connection from a private address with a fake header: keep the real hop.
    expect(r(fakeReq(NOT_CF, { 'cf-connecting-ip': '203.0.113.10' }))).toBe(NOT_CF);
  });

  it('falls back to req.ip when the header is missing or malformed', () => {
    const r = createClientIpResolver(on(['173.245.48.0/20']));
    expect(r(fakeReq(CF_EDGE, {}))).toBe(CF_EDGE);
    expect(r(fakeReq(CF_EDGE, { 'cf-connecting-ip': 'not-an-ip' }))).toBe(CF_EDGE);
    expect(r(fakeReq(CF_EDGE, { 'cf-connecting-ip': '8.8.8.8%eth0' }))).toBe(CF_EDGE);
    // repeated header: only the first value counts, and a malformed first value falls back
    expect(r(fakeReq(CF_EDGE, { 'cf-connecting-ip': ['203.0.113.10', '203.0.113.11'] }))).toBe(
      '203.0.113.10',
    );
  });

  it('is inert (returns req.ip) when disabled, even from a CF range', () => {
    const r = createClientIpResolver({ enabled: false });
    expect(r(fakeReq(CF_EDGE, { 'cf-connecting-ip': '203.0.113.10' }))).toBe(CF_EDGE);
  });

  it('uses the embedded Cloudflare list when no override is given', () => {
    const r = createClientIpResolver({ enabled: true });
    // 173.245.48.7 is inside the embedded 173.245.48.0/20
    expect(r(fakeReq('173.245.48.7', { 'cf-connecting-ip': '203.0.113.10' }))).toBe('203.0.113.10');
    // a non-CF address ignores the header
    expect(r(fakeReq('1.1.1.1', { 'cf-connecting-ip': '203.0.113.10' }))).toBe('1.1.1.1');
    // an IPv6 Cloudflare edge (2606:4700::/32) is trusted too
    expect(r(fakeReq('2606:4700:1234::1', { 'cf-connecting-ip': '203.0.113.10' }))).toBe(
      '203.0.113.10',
    );
  });
});

describe('a request without an address (socket destroyed before routing)', () => {
  it('resolves to a placeholder instead of throwing (the log serializer asks)', () => {
    const r = createClientIpResolver({ enabled: true });
    const req = { ip: undefined, headers: {} } as unknown as Parameters<typeof r>[0];
    expect(() => r(req)).not.toThrow();
    expect(r(req)).toBe('unknown');
  });
});

describe('canonical client IP and rate-limit keys', () => {
  const r = createClientIpResolver({ enabled: true });
  const viaCf = (h: string) => r(fakeReq('173.245.48.7', { 'cf-connecting-ip': h }));

  it('writes the same address four ways as one canonical value', () => {
    const forms = ['2001:db8::1', '2001:0DB8:0:0:0:0:0:1', '2001:db8:0000::0001', '2001:DB8::1'];
    const keys = new Set(forms.map((f) => ipBucketKey(viaCf(f))));
    expect(keys.size).toBe(1);
    expect(new Set(forms.map(viaCf)).size).toBe(1);
  });

  it('turns an IPv4-mapped address into plain IPv4, for the header and the peer', () => {
    expect(viaCf('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(r(fakeReq('::ffff:198.51.100.7'))).toBe('198.51.100.7');
  });

  it('rejects IPv4 with leading zeros (falls back to the hop)', () => {
    expect(viaCf('203.000.113.009')).toBe('173.245.48.7');
    expect(viaCf('0203.0.113.9')).toBe('173.245.48.7');
  });

  it('buckets IPv6 by /64 and IPv4 by the full address', () => {
    expect(ipBucketKey('2001:db8:1:2::1')).toBe(ipBucketKey('2001:db8:1:2:ffff::9'));
    expect(ipBucketKey('2001:db8:1:2::1')).not.toBe(ipBucketKey('2001:db8:1:3::1'));
    expect(ipBucketKey('203.0.113.9')).toBe('203.0.113.9');
    expect(ipBucketKey('203.0.113.9')).not.toBe(ipBucketKey('203.0.113.10'));
  });
});

describe('cidr hardening', () => {
  it('does not treat ::1:ffff:ad:f530 as IPv4-mapped', () => {
    expect(compileCidrMatcher(['173.245.48.0/20'])('::1:ffff:ad:f530')).toBe(false);
    expect(parseAddress('::1:ffff:ad:f530')?.v4).toBe(false);
  });

  it('rejects odd prefixes and too-wide ranges', () => {
    for (const bad of [
      '1.2.3.0/1e1',
      '1.2.3.0/0x10',
      '0.0.0.0/1',
      '1.2.3.0/7',
      '2001:db8::/15',
      '1.2.3.0/ 8',
      '1.2.3.0/-8',
    ]) {
      expect(() => compileCidrMatcher([bad]), bad).toThrow();
    }
    expect(() => compileCidrMatcher(['10.0.0.0/8', '2001::/16'])).not.toThrow();
  });
});

describe('createCloudflareHint', () => {
  const warns: string[] = [];
  const req = (ip: unknown) =>
    ({ ip, log: { warn: (m: string) => warns.push(m) } }) as unknown as FastifyRequest;

  it('does not throw for a request without an address (socket destroyed by the upgrade layer)', async () => {
    const hint = createCloudflareHint(createCloudflareMatcher());
    await expect(hint(req(undefined))).resolves.toBeUndefined();
    expect(warns).toEqual([]);
  });

  it('warns once for a Cloudflare address, never for others', async () => {
    const hint = createCloudflareHint(createCloudflareMatcher());
    await hint(req('203.0.113.9'));
    expect(warns).toEqual([]);
    await hint(req('104.16.0.1'));
    await hint(req('104.16.0.1'));
    expect(warns).toHaveLength(1);
  });
});
