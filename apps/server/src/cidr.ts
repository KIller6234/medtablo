/**
 * Self-contained CIDR matching (IPv4 and IPv6, no dependencies).
 *
 * Deliberately not reusing a transitive dependency: this decides whether a request is trusted
 * to supply the client IP (rate limiting, audit journal), so the matcher must be small,
 * reviewable and fail-closed. All malformed input yields "no match", never an exception.
 */

export type CidrMatcher = (address: string) => boolean;

interface ParsedAddress {
  /** 32-bit IPv4 value or 128-bit IPv6 value (IPv4-mapped IPv6 normalized to IPv4). */
  value: bigint;
  /** True for IPv4 (including normalized IPv4-mapped addresses). */
  v4: boolean;
}

const V4_ALL_ONES = 0xffffffffn;
const V6_ALL_ONES = 0xffffffffffffffffffffffffffffffffn;
/** For an IPv4-mapped address (`::ffff:a.b.c.d`) the whole value shifted right by 32 is exactly this. */
const MAPPED_PREFIX = 0xffffn;
/** Narrowest accepted trust range: a typo must not make half the Internet "Cloudflare". */
const MIN_PREFIX_V4 = 8;
const MIN_PREFIX_V6 = 16;

/** Parse one IPv4 address; returns the 32-bit value or null. */
function parseIPv4(text: string): bigint | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    // Leading zeros are rejected (ambiguous: some parsers read them as octal).
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (Number.isNaN(n) || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

/** Parse one IPv6 address (RFC 5952-ish, zone indexes rejected); returns the 128-bit value or null. */
function parseIPv6(text: string): bigint | null {
  if (text.includes('%')) return null;
  const sides = text.toLowerCase().split('::');
  if (sides.length > 2) return null;
  const [headRaw = '', tailRaw = ''] = sides;
  const hasComma = sides.length === 2;
  const headParts = headRaw === '' ? [] : headRaw.split(':');

  let tailParts: string[] = [];
  if (tailRaw !== '') {
    const pieces = tailRaw.split(':');
    const last = pieces[pieces.length - 1];
    if (last !== undefined && last.includes('.')) {
      // Trailing dotted quad encodes the last 32 bits as two 16-bit groups.
      const v4 = parseIPv4(last);
      if (v4 === null) return null;
      tailParts = [
        ...pieces.slice(0, -1),
        ((v4 & 0xffff0000n) >> 16n).toString(16),
        (v4 & 0x0000ffffn).toString(16),
      ];
    } else {
      tailParts = pieces;
    }
  }

  const groupCount = headParts.length + tailParts.length;
  if (!hasComma && groupCount !== 8) return null;
  if (hasComma && groupCount > 7) return null;
  const missing = hasComma ? 8 - groupCount : 0;

  const groups = [...headParts, ...Array<string>(missing).fill('0'), ...tailParts];
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

/** Parse an IPv4/IPv6 string; IPv4-mapped IPv6 is normalized to IPv4. Null when not an address. */
export function parseAddress(text: string): ParsedAddress | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  // A dotted quad inside IPv6 is accepted only after `::` (e.g. `::ffff:1.2.3.4`); the full
  // `a:b:c:d:e:f:1.2.3.4` form is rejected on purpose (never seen from proxies, one less variant).
  if (trimmed.includes(':')) {
    const value = parseIPv6(trimmed);
    if (value === null) return null;
    if (value >> 32n === MAPPED_PREFIX) {
      // ::ffff:a.b.c.d -> treat as the plain IPv4 address (as proxy-addr does).
      return { value: value & V4_ALL_ONES, v4: true };
    }
    return { value, v4: false };
  }
  const value = parseIPv4(trimmed);
  return value === null ? null : { value, v4: true };
}

/** Canonical text of a parsed address: dotted IPv4, or lower-case RFC 5952 IPv6. */
export function formatAddress(a: ParsedAddress): string {
  if (a.v4) {
    return [24n, 16n, 8n, 0n].map((sh) => ((a.value >> sh) & 0xffn).toString()).join('.');
  }
  const g: number[] = [];
  for (let i = 7; i >= 0; i--) g.push(Number((a.value >> BigInt(i * 16)) & 0xffffn));
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (bestLen < 2) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

/** Canonical form of an address string, or null when it is not an address. */
export function canonicalAddress(text: string): string | null {
  const a = parseAddress(text);
  return a === null ? null : formatAddress(a);
}

/** Key for per-IP buckets: the full IPv4 address, the /64 network for IPv6. */
export function bucketKey(text: string): string {
  const a = parseAddress(text);
  if (a === null) return text;
  if (a.v4) return formatAddress(a);
  return formatAddress({ value: a.value & ~((1n << 64n) - 1n), v4: false }) + '/64';
}

interface Subnet {
  net: bigint;
  mask: bigint;
  v4: boolean;
}

/**
 * Compile a list of CIDR strings ("173.245.48.0/20", "2606:4700::/32") into a matcher.
 * Malformed entries throw at startup (fail fast on configuration typos); lookups never throw.
 */
export function compileCidrMatcher(cidrs: Iterable<string>): CidrMatcher {
  const subnets: Subnet[] = [];
  for (const raw of cidrs) {
    const text = raw.trim();
    if (text === '') continue;
    const sep = text.lastIndexOf('/');
    if (sep <= 0) throw new Error(`Invalid CIDR (missing /prefix): ${JSON.stringify(text)}`);
    const address = parseAddress(text.slice(0, sep));
    if (address === null) throw new Error(`Invalid CIDR (bad address): ${JSON.stringify(text)}`);
    const prefixText = text.slice(sep + 1);
    if (!/^\d{1,3}$/.test(prefixText)) {
      throw new Error(`Invalid CIDR (bad prefix): ${JSON.stringify(text)}`);
    }
    const prefix = Number(prefixText);
    const maxPrefix = address.v4 ? 32 : 128;
    if (prefix < (address.v4 ? MIN_PREFIX_V4 : MIN_PREFIX_V6) || prefix > maxPrefix) {
      throw new Error(`Invalid CIDR (prefix out of range): ${JSON.stringify(text)}`);
    }
    const ones = address.v4 ? V4_ALL_ONES : V6_ALL_ONES;
    const mask = ones & ~((1n << BigInt(maxPrefix - prefix)) - 1n);
    subnets.push({ net: address.value & mask, mask, v4: address.v4 });
  }
  if (subnets.length === 0) return () => false;
  return (address: string): boolean => {
    const parsed = parseAddress(address);
    if (parsed === null) return false;
    for (const subnet of subnets) {
      // Same-family only (after IPv4-mapped normalization): a foreign address never matches.
      if (parsed.v4 === subnet.v4 && (parsed.value & subnet.mask) === subnet.net) return true;
    }
    return false;
  };
}
