// SSRF defence for the customer-configured queue URL (ADR 0014 decision 3). The server opens a
// connection to an address an organization admin typed, so: only http(s), no credentials in the
// URL, and a connection only to a PUBLIC address. The address is checked inside the connection's
// own `lookup` (`guardedLookup`), so the address that was validated is the address connected to:
// a DNS answer that changes between "check" and "connect" (rebinding) has no gap to use.
import { Resolver as AresResolver } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { canonicalAddress, parseAddress } from '../cidr.js';
import { parseQueueUrl } from '@medtablo/shared';

export interface SsrfPolicy {
  /** `http:` allowed (dev and tests only). */
  allowHttp: boolean;
  /** 127.0.0.0/8 and ::1 allowed (the dev mock lives on this very server). */
  allowLoopback: boolean;
  /** Ports the URL may use; null = any. */
  allowedPorts?: readonly number[] | null;
  /** Test seam: addresses of this machine (default: its network interfaces). */
  ownAddresses?: () => Iterable<string>;
}
export const STRICT_POLICY: SsrfPolicy = {
  allowHttp: false,
  allowLoopback: false,
  allowedPorts: [443],
};
export const DEV_POLICY: SsrfPolicy = { allowHttp: true, allowLoopback: true, allowedPorts: null };

/** Canonical addresses of this machine's interfaces (a public IP of the server itself is not "public" for us). */
function ownSet(policy: SsrfPolicy): Set<string> {
  const out = new Set<string>();
  const list = policy.ownAddresses
    ? [...policy.ownAddresses()]
    : Object.values(networkInterfaces()).flatMap((a) => (a ?? []).map((i) => i.address));
  for (const raw of list) {
    const c = canonicalAddress(raw.replace(/%.*$/, ''));
    if (c) out.add(c);
  }
  return out;
}
const isOwn = (address: string, policy: SsrfPolicy): boolean => {
  const c = canonicalAddress(address.replace(/^\[|\]$/g, ''));
  if (!c) return true; // not an address: fail closed
  // Loopback is an own address too, but the policy decides about it.
  if (policy.allowLoopback && isLoopback(c)) return false;
  return ownSet(policy).has(c);
};
const isLoopback = (c: string): boolean => c === '::1' || c.startsWith('127.');

type Range = [base: string, prefix: number];
/** IPv4 ranges that are never public (RFC 6890 and friends). Loopback is handled by the policy. */
const V4_DENY: Range[] = [
  ['0.0.0.0', 8], // "this network", 0.0.0.0
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['169.254.0.0', 16], // link-local, the cloud metadata address 169.254.169.254
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3], // 224/4 multicast + 240/4 reserved + broadcast
];
const V4_LOOPBACK: Range = ['127.0.0.0', 8];
/** IPv6: only global unicast 2000::/3 is allowed, minus these. */
const V6_ALLOW: Range = ['2000::', 3];
const V6_DENY: Range[] = [
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds an IPv4 address)
  ['3fff::', 20], // documentation
];

function inRange(value: bigint, v4: boolean, [base, prefix]: Range): boolean {
  const b = parseAddress(base);
  if (!b || b.v4 !== v4) return false;
  const bits = v4 ? 32 : 128;
  const shift = BigInt(bits - prefix);
  return value >> shift === b.value >> shift;
}

/** True when a connection to this literal address is allowed by the policy. Fail closed. */
export function isAllowedAddress(address: string, policy: SsrfPolicy): boolean {
  return isPublicAddress(address, policy) && !isOwn(address, policy);
}

function isPublicAddress(address: string, policy: SsrfPolicy): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  const a = parseAddress(bare); // an IPv4-mapped IPv6 address is already the plain IPv4 one
  if (!a) return false;
  if (a.v4) {
    if (inRange(a.value, true, V4_LOOPBACK)) return policy.allowLoopback;
    return !V4_DENY.some((r) => inRange(a.value, true, r));
  }
  if (a.value === 1n) return policy.allowLoopback; // ::1
  if (!inRange(a.value, false, V6_ALLOW)) return false;
  return !V6_DENY.some((r) => inRange(a.value, false, r));
}

export type TargetCheck =
  | { ok: true; url: URL }
  | { ok: false; reason: 'bad_url' | 'scheme' | 'host_not_allowed' | 'port' };

/**
 * Static part of the check (no DNS): syntax, scheme, credentials, IP literals, `localhost`.
 * Used when saving the settings and before every request.
 */
export function checkTarget(value: string, policy: SsrfPolicy): TargetCheck {
  const url = parseQueueUrl(value.trim());
  if (!url) return { ok: false, reason: 'bad_url' };
  if (url.protocol === 'http:' && !policy.allowHttp) return { ok: false, reason: 'scheme' };
  // WHATWG URL already canonicalised the host: 0x7f.1, 2130706433, 0177.0.0.1 -> 127.0.0.1.
  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (isIP(host) !== 0 || host.includes(':')) {
    if (!isAllowedAddress(host, policy)) return { ok: false, reason: 'host_not_allowed' };
  } else if (
    !policy.allowLoopback &&
    (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.'))
  ) {
    // A single-label name ("intranet", "router") only resolves inside a private network.
    return { ok: false, reason: 'host_not_allowed' };
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (policy.allowedPorts && !policy.allowedPorts.includes(port))
    return { ok: false, reason: 'port' };
  return { ok: true, url };
}

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

export const DNS_TIMEOUT_MS = 3_000;
export const DNS_MAX_IN_FLIGHT = 8;

/**
 * Bounds any resolver: a deadline (a late answer is ignored) and a cap of lookups in flight, so a
 * domain whose name server never answers cannot pile up work. Excess lookups fail at once.
 */
export function boundedResolver(
  inner: Resolver,
  o: { timeoutMs?: number; maxInFlight?: number } = {},
): Resolver & { inFlight(): number } {
  const timeoutMs = o.timeoutMs ?? DNS_TIMEOUT_MS;
  const max = o.maxInFlight ?? DNS_MAX_IN_FLIGHT;
  let inFlight = 0;
  const fn = ((hostname: string) =>
    new Promise<LookupAddress[]>((resolve, reject) => {
      if (inFlight >= max) {
        reject(Object.assign(new Error('too many lookups'), { code: 'EBUSY' }));
        return;
      }
      inFlight++;
      let done = false;
      const finish = (f: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        inFlight--;
        f();
      };
      const timer = setTimeout(
        () =>
          finish(() => reject(Object.assign(new Error('lookup timed out'), { code: 'ETIMEOUT' }))),
        timeoutMs,
      );
      timer.unref();
      inner(hostname).then(
        (r) => finish(() => resolve(r)),
        (e: unknown) => finish(() => reject(e)),
      );
    })) as Resolver & { inFlight(): number };
  fn.inFlight = () => inFlight;
  return fn;
}

/**
 * c-ares (`dns.promises.Resolver`), NOT `dns.lookup`: the latter runs in the shared libuv pool of
 * 4 threads (also used by argon2, fs, the alerts resolution), so a few silent name servers could
 * starve the whole server. c-ares uses no pool thread; one try, 3 s. `localhost` is answered
 * locally (c-ares does not read /etc/hosts) and only matters when loopback is allowed.
 */
const caresResolver: Resolver = async (hostname) => {
  if (hostname.toLowerCase() === 'localhost') {
    return [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ];
  }
  const r = new AresResolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
  try {
    const [v4, v6] = await Promise.allSettled([r.resolve4(hostname), r.resolve6(hostname)]);
    const out: LookupAddress[] = [
      ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
      ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
    ];
    if (out.length === 0) {
      throw Object.assign(new Error('no address'), { code: 'ENOTFOUND' });
    }
    return out;
  } finally {
    r.cancel();
  }
};
const systemResolver: Resolver = boundedResolver(caresResolver);

export class BlockedAddressError extends Error {
  readonly code = 'ESSRF';
  constructor() {
    super('address is not allowed');
  }
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address?: string | LookupAddress[],
  family?: number,
) => void;
interface LookupOptions {
  all?: boolean;
  family?: number | string;
}

/**
 * A `lookup` for http(s).request: resolves, REFUSES the whole answer when any address in it is not
 * allowed (a name that points at a private address in addition to a public one is hostile or
 * misconfigured), and hands the validated addresses to the socket.
 */
export function guardedLookup(policy: SsrfPolicy, resolver: Resolver = systemResolver) {
  return (hostname: string, options: LookupOptions | number, cb: LookupCallback): void => {
    const o: LookupOptions = typeof options === 'object' ? options : { family: options };
    resolver(hostname).then(
      (all) => {
        if (all.length === 0 || all.some((a) => !isAllowedAddress(a.address, policy))) {
          cb(new BlockedAddressError());
          return;
        }
        const fam = Number(o.family) || 0;
        const wanted = fam === 4 || fam === 6 ? all.filter((a) => a.family === fam) : all;
        if (wanted.length === 0) {
          const err: NodeJS.ErrnoException = new Error('no address of that family');
          err.code = 'ENOTFOUND';
          cb(err);
          return;
        }
        if (o.all) cb(null, wanted);
        else cb(null, wanted[0]!.address, wanted[0]!.family);
      },
      (err: NodeJS.ErrnoException) => cb(err),
    );
  };
}
