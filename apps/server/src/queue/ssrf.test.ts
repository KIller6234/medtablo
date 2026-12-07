import { describe, expect, it } from 'vitest';
import {
  boundedResolver,
  BlockedAddressError,
  checkTarget,
  DEV_POLICY,
  guardedLookup,
  isAllowedAddress,
  STRICT_POLICY,
  type Resolver,
} from './ssrf.js';

describe('isAllowedAddress', () => {
  it.each([
    '8.8.8.8',
    '93.184.216.34',
    '172.15.255.255',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '2a00:1450:4001:81b::200e',
  ])('allows the public address %s', (a) => expect(isAllowedAddress(a, STRICT_POLICY)).toBe(true));

  it.each([
    '0.0.0.0',
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '169.254.169.254',
    '169.254.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '192.0.0.1',
    '198.18.0.1',
    '224.0.0.1',
    '239.255.255.250',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:a9fe:a9fe', // 169.254.169.254
    '::ffff:169.254.169.254',
    'fe80::1',
    'fc00::1',
    'fd00:ec2::254', // AWS IPv6 metadata
    'ff02::1',
    '64:ff9b::7f00:1', // NAT64 of 127.0.0.1
    '2002:7f00:1::1', // 6to4 of 127.0.0.1
    '2001:0:4136:e378:8000:63bf:3fff:fdd2', // Teredo
    '2001:db8::1',
    '::127.0.0.1', // IPv4-compatible
    'not an address',
    '',
    '1.2.3',
    '999.1.1.1',
    '0177.0.0.1',
  ])('blocks %s', (a) => expect(isAllowedAddress(a, STRICT_POLICY)).toBe(false));

  it('loopback only when the policy allows it; everything else stays blocked', () => {
    expect(isAllowedAddress('127.0.0.1', DEV_POLICY)).toBe(true);
    expect(isAllowedAddress('::1', DEV_POLICY)).toBe(true);
    expect(isAllowedAddress('::ffff:127.0.0.1', DEV_POLICY)).toBe(true);
    for (const a of ['169.254.169.254', '10.0.0.1', '192.168.0.1', 'fe80::1', '0.0.0.0'])
      expect(isAllowedAddress(a, DEV_POLICY), a).toBe(false);
  });
});

describe('checkTarget', () => {
  it('accepts a public https URL', () => {
    expect(checkTarget('https://queue.clinic.ua/api/calls?x=1', STRICT_POLICY).ok).toBe(true);
    expect(checkTarget('https://8.8.8.8/x', STRICT_POLICY).ok).toBe(true);
  });
  it.each([
    ['http://queue.clinic.ua/', 'scheme'],
    ['ftp://queue.clinic.ua/', 'bad_url'],
    ['file:///etc/passwd', 'bad_url'],
    ['https://user:pass@queue.clinic.ua/', 'bad_url'],
    ['https://user@queue.clinic.ua/', 'bad_url'],
    ['', 'bad_url'],
    ['https://127.0.0.1/', 'host_not_allowed'],
    ['https://2130706433/', 'host_not_allowed'], // decimal 127.0.0.1
    ['https://0x7f.1/', 'host_not_allowed'],
    ['https://0177.0.0.1/', 'host_not_allowed'],
    ['https://127.1/', 'host_not_allowed'],
    ['https://[::1]/', 'host_not_allowed'],
    ['https://[::ffff:127.0.0.1]/', 'host_not_allowed'],
    ['https://[fe80::1]/', 'host_not_allowed'],
    ['https://169.254.169.254/latest/meta-data/', 'host_not_allowed'],
    ['https://metadata.google.internal.:443/', 'ok'],
    ['https://10.1.2.3:8443/', 'host_not_allowed'],
    ['https://192.168.0.10/', 'host_not_allowed'],
    ['https://localhost/', 'host_not_allowed'],
    ['https://LOCALHOST./', 'host_not_allowed'],
    ['https://a.localhost/', 'host_not_allowed'],
    ['https://intranet/', 'host_not_allowed'],
    ['https://0.0.0.0/', 'host_not_allowed'],
  ])('%s -> %s', (u, expected) => {
    const r = checkTarget(u, STRICT_POLICY);
    if (expected === 'ok') expect(r.ok).toBe(true);
    else expect(r).toEqual({ ok: false, reason: expected });
  });
  it('dev policy allows http and loopback only', () => {
    expect(checkTarget('http://127.0.0.1:3000/x', DEV_POLICY).ok).toBe(true);
    expect(checkTarget('http://localhost:3000/x', DEV_POLICY).ok).toBe(true);
    expect(checkTarget('http://169.254.169.254/', DEV_POLICY).ok).toBe(false);
    expect(checkTarget('http://10.0.0.1/', DEV_POLICY).ok).toBe(false);
  });
});

describe('guardedLookup (DNS answers)', () => {
  const run = (resolver: Resolver, opts: { all?: boolean; family?: number } = {}) =>
    new Promise<{ err: unknown; res?: unknown }>((resolve) =>
      guardedLookup(STRICT_POLICY, resolver)('host.example', opts, (err, a, f) =>
        resolve({ err, res: opts.all ? a : [a, f] }),
      ),
    );
  const one =
    (address: string, family = 4): Resolver =>
    async () => [{ address, family }];

  it('hands a public answer to the socket', async () => {
    expect(await run(one('93.184.216.34'))).toEqual({ err: null, res: ['93.184.216.34', 4] });
    expect(await run(one('93.184.216.34'), { all: true })).toEqual({
      err: null,
      res: [{ address: '93.184.216.34', family: 4 }],
    });
  });
  it.each(['127.0.0.1', '10.0.0.5', '169.254.169.254', '192.168.1.1', '0.0.0.0'])(
    'refuses a name that resolves to %s (DNS rebinding to an internal host)',
    async (a) => {
      expect((await run(one(a))).err).toBeInstanceOf(BlockedAddressError);
    },
  );
  it('refuses IPv6 loopback and mapped answers', async () => {
    expect((await run(one('::1', 6))).err).toBeInstanceOf(BlockedAddressError);
    expect((await run(one('::ffff:10.0.0.1', 6))).err).toBeInstanceOf(BlockedAddressError);
  });
  it('refuses the WHOLE answer when one address of several is internal', async () => {
    const r: Resolver = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ];
    expect((await run(r, { all: true })).err).toBeInstanceOf(BlockedAddressError);
  });
  it('an empty answer and a resolver failure are errors, not an open door', async () => {
    expect((await run(async () => [])).err).toBeInstanceOf(BlockedAddressError);
    const failing: Resolver = async () => {
      throw Object.assign(new Error('x'), { code: 'ENOTFOUND' });
    };
    expect((await run(failing)).err).toMatchObject({ code: 'ENOTFOUND' });
  });
  it('honours the requested family', async () => {
    const r: Resolver = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ];
    expect((await run(r, { family: 6 })).res).toEqual(['2606:4700:4700::1111', 6]);
  });
});

describe('ports and the own addresses of the server', () => {
  it('production allows only 443 by default; the list is configurable', () => {
    expect(checkTarget('https://queue.clinic.ua/x', STRICT_POLICY).ok).toBe(true);
    expect(checkTarget('https://queue.clinic.ua:443/x', STRICT_POLICY).ok).toBe(true);
    for (const u of [
      'https://queue.clinic.ua:8443/x',
      'https://queue.clinic.ua:22/',
      'https://queue.clinic.ua:5432/',
      'https://queue.clinic.ua:65535/',
    ])
      expect(checkTarget(u, STRICT_POLICY), u).toEqual({ ok: false, reason: 'port' });
    const custom = { ...STRICT_POLICY, allowedPorts: [443, 8443] };
    expect(checkTarget('https://queue.clinic.ua:8443/x', custom).ok).toBe(true);
    expect(checkTarget('https://queue.clinic.ua:9000/x', custom).ok).toBe(false);
    expect(checkTarget('http://127.0.0.1:9/x', DEV_POLICY).ok).toBe(true); // local mode: any port
  });
  it('refuses the addresses of the server itself, even public ones', () => {
    const p = {
      ...STRICT_POLICY,
      ownAddresses: () => ['93.184.216.34', '2606:4700:4700::1111', 'fe80::1%eth0'],
    };
    expect(isAllowedAddress('93.184.216.34', p)).toBe(false);
    expect(isAllowedAddress('::ffff:93.184.216.34', p)).toBe(false);
    expect(isAllowedAddress('2606:4700:4700::1111', p)).toBe(false);
    expect(isAllowedAddress('8.8.8.8', p)).toBe(true);
    expect(checkTarget('https://93.184.216.34/x', p)).toEqual({
      ok: false,
      reason: 'host_not_allowed',
    });
  });
  it('a name resolving to an own address is refused at connect time', async () => {
    const p = { ...STRICT_POLICY, ownAddresses: () => ['93.184.216.34'] };
    const err = await new Promise((resolve) =>
      guardedLookup(p, async () => [{ address: '93.184.216.34', family: 4 }])(
        'x.example',
        {},
        (e) => resolve(e),
      ),
    );
    expect(err).toBeInstanceOf(BlockedAddressError);
  });
  it('the real interfaces are used by default (loopback is not special in strict mode)', () => {
    expect(isAllowedAddress('127.0.0.1', STRICT_POLICY)).toBe(false);
  });
});

describe('boundedResolver (a name server that never answers)', () => {
  it('times out, does not accumulate, and later lookups still work', async () => {
    let calls = 0;
    const silent: Resolver = () => {
      calls++;
      return new Promise(() => undefined);
    };
    const r = boundedResolver(silent, { timeoutMs: 40, maxInFlight: 2 });
    const first = [r('a.example'), r('b.example')];
    expect(r.inFlight()).toBe(2);
    // over the cap: refused at once, nothing is started
    await expect(r('c.example')).rejects.toMatchObject({ code: 'EBUSY' });
    expect(calls).toBe(2);
    for (const p of first) await expect(p).rejects.toMatchObject({ code: 'ETIMEOUT' });
    expect(r.inFlight()).toBe(0); // slots are released at the deadline, not when (if) the DNS answers
    // hundreds of attempts never hold more than the cap
    let peak = 0;
    const many = Array.from({ length: 300 }, () => {
      peak = Math.max(peak, r.inFlight());
      return r('x.example').catch((e: { code: string }) => e.code);
    });
    expect(peak).toBeLessThanOrEqual(2);
    await Promise.all(many);
    expect(r.inFlight()).toBe(0);
  });
  it('passes good answers and errors through and releases the slot', async () => {
    const ok = boundedResolver(async () => [{ address: '8.8.8.8', family: 4 }], { maxInFlight: 1 });
    expect(await ok('a.example')).toEqual([{ address: '8.8.8.8', family: 4 }]);
    expect(await ok('a.example')).toHaveLength(1);
    const bad = boundedResolver(
      async () => {
        throw Object.assign(new Error('x'), { code: 'ENOTFOUND' });
      },
      { maxInFlight: 1 },
    );
    await expect(bad('a')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    await expect(bad('a')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    expect(bad.inFlight()).toBe(0);
  });
});
