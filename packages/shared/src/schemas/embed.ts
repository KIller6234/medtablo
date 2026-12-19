// ADR 0029: the block with a foreign page on the board. ONE module decides which address may be framed:
// the server (on save, when building the player state, in the probe), the admin form and the player
// (before it draws the frame) all call these functions. The board CSP allows `frame-src https:` on
// purpose (the organization is unknown before pairing), so a hole here is the central risk: every rule
// is table-tested in embed.test.ts.
import { z } from 'zod';

export const EMBED_LIMITS = {
  /** Allowlist entries per organization. */
  allow: 20,
  /** One entry: a DNS name is at most 253 characters. */
  entry: 253,
  /** The address, query included. */
  url: 2048,
  /** The stored JSON of the whole block (UTF-8 bytes). */
  json: 8192,
} as const;

/**
 * Share of the room by place. Beside the schedule (30 % at most) the table keeps readable columns; below
 * it (35 % at most) the schedule keeps enough rows. Stored values outside the range are brought to the
 * nearest bound when read (`clampEmbedSize`), never rejected.
 */
export const EMBED_SIZE = {
  right: { min: 20, max: 30 },
  bottom: { min: 20, max: 35 },
  default: 30,
} as const;
export const clampEmbedSize = (placement: 'right' | 'bottom', n: number): number => {
  const { min, max } = EMBED_SIZE[placement];
  return Math.min(max, Math.max(min, Math.round(n)));
};

export const EMBED_PLACEMENTS = ['right', 'bottom'] as const;
export type EmbedPlacement = (typeof EMBED_PLACEMENTS)[number];
export const EMBED_PROBE_STATES = [
  'ok',
  'blocked',
  'unreachable',
  'redirect_off_list',
  'inconclusive',
] as const;
export type EmbedProbeState = (typeof EMBED_PROBE_STATES)[number];

export type EmbedErrorCode =
  | 'empty'
  | 'too_long'
  | 'invalid_url'
  | 'scheme'
  | 'port'
  | 'userinfo'
  | 'ip_literal'
  | 'reserved_host'
  | 'own_host'
  | 'not_in_allowlist'
  | 'public_suffix'
  | 'bad_entry'
  | 'bad_size'
  | 'bad_block';

/** Names that never belong to the public internet (and `localhost`, which is `.localhost` too). */
const RESERVED = [
  'localhost',
  'local',
  'internal',
  'lan',
  'home.arpa',
  'onion',
  'test',
  'example',
  'invalid',
];
const isReservedName = (host: string): boolean =>
  RESERVED.some((s) => host === s || host.endsWith(`.${s}`));

/** Letters, digits and hyphens between dots; at least two labels; `xn--` labels fit this too. */
const HOST_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** Whitespace, control characters, backslash, bidi marks and zero-width characters: never in an address. */
const FORBIDDEN_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0020\u007f-\u009f\\\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

const lastLabelIsNumeric = (host: string): boolean =>
  /^[0-9]+$/.test(host.slice(host.lastIndexOf('.') + 1));

/** Host as the URL parser sees it (IDN as punycode, IP forms normalized), lower case, no trailing dot. */
function asciiHostOf(text: string): string | null {
  try {
    const u = new URL(`https://${text}/`);
    if (u.username || u.password || u.port || u.pathname !== '/' || u.search || u.hash) return null;
    return u.hostname.replace(/\.$/, '').toLowerCase();
  } catch {
    return null;
  }
}

/**
 * What the rules need from the Public Suffix List. The list itself (`tldts`, ~110 KB gzip) lives in
 * `embed-psl.ts` and is used by the server and the admin; the board must stay light (ADR 0006), so it
 * passes `APPROX_RULES`, which can only DENY MORE: the registrable domain is the last two labels (a
 * superset of the real one), and nothing is judged a public suffix (the allowlist it reads was already
 * checked against the real list by the server before it was stored).
 */
export interface DomainRules {
  /** Domain a person can register (`itbells.app`, `hospital.com.ua`), null when there is none. */
  registrable(host: string): string | null;
  /** The name is a public suffix (`com`, `co.uk`, `github.io`): nobody owns all of it. */
  isPublicSuffix(host: string): boolean;
}

export const APPROX_RULES: DomainRules = {
  registrable(host) {
    const labels = host.split('.');
    if (labels.length < 2 || lastLabelIsNumeric(host)) return null;
    return labels.slice(-2).join('.');
  },
  isPublicSuffix: () => false,
};

/** Hostnames of origins (`PUBLIC_URL`, `CABINET_ORIGIN`, ...): lower case, ports and paths dropped, no duplicates. */
export function ownHostsOf(origins: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const o of origins) {
    if (!o) continue;
    try {
      const h = new URL(o).hostname
        .replace(/^\[|\]$/g, '')
        .replace(/\.$/, '')
        .toLowerCase();
      if (h !== '' && !out.includes(h)) out.push(h);
    } catch {
      // not an address: nothing to protect
    }
  }
  return out;
}

/**
 * Our own host, or any host of the registrable domain of one of ours (`display.itbells.app` makes
 * `itbells.app` and every sibling ours). This protects `allow-same-origin`: a frame of our own origin
 * could remove its own sandbox through `parent.document`.
 */
export function isOwnHost(host: string, own: readonly string[], rules: DomainRules): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  for (const raw of own) {
    const o = raw.toLowerCase().replace(/\.$/, '');
    if (o === '') continue;
    if (h === o) return true;
    const d = rules.registrable(o);
    if (d && (h === d || h.endsWith(`.${d}`))) return true;
  }
  return false;
}

/** Exact entry, or `*.base` for every subdomain of any depth (not the base itself). Entries are normalized. */
export function matchesAllow(host: string, allow: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return allow.some((e) =>
    e.startsWith('*.') ? h.endsWith(e.slice(1)) && h.length > e.length - 1 : h === e,
  );
}

// ---- punycode (RFC 3492), only to SHOW an address the way a person reads it ---------------------

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / 700) : delta >> 1;
  d += Math.floor(d / points);
  let k = 0;
  while (d > 455) {
    d = Math.floor(d / 35);
    k += 36;
  }
  return k + Math.floor((36 * d) / (d + 38));
}

function punyDecode(input: string): string | null {
  const out: number[] = [];
  const b = Math.max(0, input.lastIndexOf('-'));
  for (let j = 0; j < b; j++) {
    const c = input.charCodeAt(j);
    if (c >= 128) return null;
    out.push(c);
  }
  let n = 128;
  let i = 0;
  let bias = 72;
  for (let idx = b > 0 ? b + 1 : 0; idx < input.length;) {
    const oldi = i;
    let w = 1;
    for (let k = 36; ; k += 36) {
      if (idx >= input.length) return null;
      const c = input.charCodeAt(idx++);
      const digit =
        c >= 48 && c <= 57
          ? c - 22
          : c >= 97 && c <= 122
            ? c - 97
            : c >= 65 && c <= 90
              ? c - 65
              : 36;
      if (digit >= 36) return null;
      i += digit * w;
      const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (digit < t) break;
      w *= 36 - t;
    }
    const len = out.length + 1;
    bias = adapt(i - oldi, len, oldi === 0);
    n += Math.floor(i / len);
    i %= len;
    if (n > 0x10ffff) return null;
    out.splice(i++, 0, n);
  }
  try {
    return String.fromCodePoint(...out);
  } catch {
    return null;
  }
}

/** `xn--e1afmkfd.xn--j1amh` -> `пошта.укр`; anything that does not decode stays as it is. */
export function toUnicodeHost(ascii: string): string {
  return ascii
    .split('.')
    .map((label) => (label.startsWith('xn--') ? (punyDecode(label.slice(4)) ?? label) : label))
    .join('.');
}

// ---- allowlist entries -------------------------------------------------------------------------

export type AllowEntryResult =
  | { ok: true; entry: string; unicode: string; wildcard: boolean }
  | { ok: false; code: EmbedErrorCode };
const refuse = (code: EmbedErrorCode): { ok: false; code: EmbedErrorCode } => ({ ok: false, code });

/**
 * One allowlist entry: `example.com` (that host only) or `*.example.com` (every subdomain, not the
 * apex: that is a separate entry). Result: the ASCII form for storing and matching, and the Unicode
 * form to show next to it.
 */
export function normalizeAllowEntry(
  raw: string,
  own: readonly string[],
  rules: DomainRules,
): AllowEntryResult {
  const text = raw.trim().normalize('NFC').toLowerCase();
  if (text === '') return refuse('bad_entry');
  if (text.length > EMBED_LIMITS.entry) return refuse('too_long');
  if (FORBIDDEN_CHARS.test(text) || /[/:@?#%[\]]/.test(text)) return refuse('bad_entry');
  const wildcard = text.startsWith('*.');
  const body = (wildcard ? text.slice(2) : text).replace(/\.$/, '');
  if (body === '' || body.includes('*')) return refuse('bad_entry');
  const ascii = asciiHostOf(body);
  if (ascii === null || ascii === '' || asciiHostOf(ascii) !== ascii) return refuse('bad_entry');
  if (ascii.startsWith('[') || lastLabelIsNumeric(ascii)) return refuse('ip_literal');
  if (isReservedName(ascii)) return refuse('reserved_host');
  if (wildcard) {
    if (!ascii.includes('.') || rules.isPublicSuffix(ascii)) return refuse('public_suffix');
  } else if (!ascii.includes('.')) {
    return refuse('reserved_host');
  }
  if (!HOST_RE.test(ascii)) return refuse('bad_entry');
  if (!wildcard && rules.isPublicSuffix(ascii)) return refuse('public_suffix');
  if (isOwnHost(ascii, own, rules)) return refuse('own_host');
  const prefix = wildcard ? '*.' : '';
  return { ok: true, entry: prefix + ascii, unicode: prefix + toUnicodeHost(ascii), wildcard };
}

/** The good entries of a list, normalized, in order, without duplicates (bad ones are skipped). */
function usableEntries(
  list: readonly string[],
  own: readonly string[],
  rules: DomainRules,
): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const r = normalizeAllowEntry(raw, own, rules);
    if (r.ok && !out.includes(r.entry)) out.push(r.entry);
  }
  return out;
}

// ---- the address -------------------------------------------------------------------------------

export type EmbedUrlResult =
  { ok: true; url: string; host: string } | { ok: false; code: EmbedErrorCode };

/**
 * The address of the block. Only `https`, no port, no credentials, no IP address, no private or
 * reserved name, not one of OUR hosts or domains, and a host that the allowlist names. `own` are the
 * hostnames that must never be framed (server: PUBLIC_URL, CABINET_ORIGIN, PLATFORM_ORIGINS; player:
 * also `location.hostname`). The result is the address to put into `src`: normalized, without fragment.
 */
export function parseEmbedUrl(
  input: string,
  ctx: { allow: readonly string[]; own: readonly string[]; rules: DomainRules },
): EmbedUrlResult {
  const text = input.trim();
  if (text === '') return refuse('empty');
  if (text.length > EMBED_LIMITS.url) return refuse('too_long');
  if (!/^https:\/\//i.test(text)) return refuse('scheme');
  if (FORBIDDEN_CHARS.test(text)) return refuse('invalid_url');
  const authority = /^https:\/\/([^/?#]*)/i.exec(text)?.[1] ?? '';
  if (authority === '') return refuse('invalid_url');
  if (authority.includes('@')) return refuse('userinfo');
  if (authority.includes('%')) return refuse('invalid_url');
  if (authority.startsWith('[')) return refuse('ip_literal');
  if (authority.includes(':')) return refuse('port');
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return refuse('invalid_url');
  }
  if (u.protocol !== 'https:') return refuse('scheme');
  if (u.username || u.password) return refuse('userinfo');
  if (u.port) return refuse('port');
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  if (host.startsWith('[') || (HOST_RE.test(host) && lastLabelIsNumeric(host)))
    return refuse('ip_literal');
  if (isReservedName(host) || !host.includes('.')) return refuse('reserved_host');
  if (!HOST_RE.test(host)) return refuse('invalid_url');
  if (isOwnHost(host, ctx.own, ctx.rules)) return refuse('own_host');
  if (!matchesAllow(host, usableEntries(ctx.allow, ctx.own, ctx.rules)))
    return refuse('not_in_allowlist');
  u.hostname = host;
  u.hash = '';
  const url = u.href;
  if (url.length > EMBED_LIMITS.url) return refuse('too_long');
  return { ok: true, url, host };
}

// ---- the stored block --------------------------------------------------------------------------

/** Result of the last server check of the page. `reason` is technical and stays in the cabinet. */
export const embedProbeSchema = z.object({
  state: z.enum(EMBED_PROBE_STATES),
  at: z.string().datetime(),
  reason: z.string().max(120).optional(),
});
export type EmbedProbe = z.infer<typeof embedProbeSchema>;

/** Shape only: the range depends on the place and is judged by `validateEmbed` (a readable `bad_size`). */
const looseSizeSchema = z.number().int().min(1).max(100);
const placementSchema = z.enum(EMBED_PLACEMENTS);

const bodyShape = {
  enabled: z.boolean(),
  url: z.string().trim().max(EMBED_LIMITS.url),
  placement: placementSchema,
  sizePct: looseSizeSchema,
  allow: z.array(z.string().max(EMBED_LIMITS.entry * 4)).max(EMBED_LIMITS.allow),
};

/** The PUT body: the whole block, nothing else (the probe is written by the server only). */
export const embedUpdateSchema = z.object(bodyShape).strict();
export type EmbedUpdate = z.infer<typeof embedUpdateSchema>;

/** The block as the cabinet reads it: the body plus the server's last check. */
export const embedSettingsSchema = z.object({ ...bodyShape, probe: embedProbeSchema.optional() });

export interface EmbedSettings extends EmbedUpdate {
  probe?: EmbedProbe;
}

export const DEFAULT_EMBED: EmbedSettings = {
  enabled: false,
  url: '',
  placement: 'right',
  sizePct: 30,
  allow: [],
};

export interface EmbedIssue {
  /** `url`, `allow.<index>` or `` for the block as a whole. */
  path: string;
  code: EmbedErrorCode;
}

/**
 * Meaning of a PUT body (its shape was checked by `embedUpdateSchema`): every entry and the address
 * pass the rules above; an enabled block needs an address that the list allows. A switched-off block
 * may keep an address that is off the list, but never a hostile one. The value is normalized.
 */
export function validateEmbed(
  body: EmbedUpdate,
  own: readonly string[],
  rules: DomainRules,
): { ok: true; value: EmbedUpdate } | { ok: false; issues: EmbedIssue[] } {
  const issues: EmbedIssue[] = [];
  const allow: string[] = [];
  body.allow.forEach((raw, i) => {
    const r = normalizeAllowEntry(raw, own, rules);
    if (!r.ok) issues.push({ path: `allow.${i}`, code: r.code });
    else if (!allow.includes(r.entry)) allow.push(r.entry);
  });
  let url = '';
  if (body.url === '') {
    if (body.enabled) issues.push({ path: 'url', code: 'empty' });
  } else {
    // A switched-off block is only checked for safety, not against the list.
    const r = parseEmbedUrl(body.url, { allow: body.enabled ? allow : [], own, rules });
    if (r.ok) url = r.url;
    else if (!body.enabled && r.code === 'not_in_allowlist') url = softUrl(body.url);
    else issues.push({ path: 'url', code: r.code });
  }
  const { min, max } = EMBED_SIZE[body.placement];
  if (body.sizePct < min || body.sizePct > max) issues.push({ path: 'sizePct', code: 'bad_size' });
  if (issues.length > 0) return { ok: false, issues };
  const value: EmbedUpdate = {
    enabled: body.enabled,
    url,
    placement: body.placement,
    sizePct: body.sizePct,
    allow,
  };
  if (new TextEncoder().encode(JSON.stringify(value)).length > EMBED_LIMITS.json)
    return { ok: false, issues: [{ path: '', code: 'too_long' }] };
  return { ok: true, value };
}

/** Normalized address of an off-list URL (already known to be a safe https address). */
function softUrl(input: string): string {
  const u = new URL(input.trim());
  u.hostname = u.hostname.replace(/\.$/, '').toLowerCase();
  u.hash = '';
  return u.href;
}

/** A stored value may be anything: bad parts fall back to the default, good ones are kept. */
export function toEmbed(stored: unknown): EmbedSettings {
  const o = (
    stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  ) as Record<string, unknown>;
  const url = typeof o.url === 'string' && o.url.length <= EMBED_LIMITS.url ? o.url : '';
  const placement = placementSchema.safeParse(o.placement);
  const size = looseSizeSchema.safeParse(o.sizePct);
  const allow = Array.isArray(o.allow)
    ? o.allow
        .filter((e): e is string => typeof e === 'string' && e.length <= EMBED_LIMITS.entry)
        .slice(0, EMBED_LIMITS.allow)
    : [];
  const probe = embedProbeSchema.safeParse(o.probe);
  const place = placement.success ? placement.data : DEFAULT_EMBED.placement;
  return {
    enabled: o.enabled === true,
    url,
    placement: place,
    sizePct: size.success ? clampEmbedSize(place, size.data) : DEFAULT_EMBED.sizePct,
    allow,
    ...(probe.success ? { probe: probe.data } : {}),
  };
}

/** What a board gets (no `enabled`, no technical reason of the probe). */
export const playerEmbedSchema = z.object({
  url: z.string().max(EMBED_LIMITS.url),
  placement: placementSchema,
  sizePct: looseSizeSchema,
  allow: z.array(z.string().max(EMBED_LIMITS.entry)).max(EMBED_LIMITS.allow),
  /**
   * Registrable domains of OUR hosts, worked out by the server with the real Public Suffix List, so the
   * board (which has no list) can refuse the whole domain without guessing. Absent in an older state.
   */
  ownDomains: z.array(z.string().max(EMBED_LIMITS.entry)).max(8).optional().catch(undefined),
  probe: z
    .object({ state: z.enum(EMBED_PROBE_STATES), at: z.string().datetime() })
    .optional()
    .catch(undefined),
});
export type PlayerEmbed = z.infer<typeof playerEmbedSchema>;

/**
 * The `embed` block of the player state; absent when switched off, empty, or when the stored address
 * no longer passes the rules (for example one of our hosts was added to the configuration later).
 */
export function playerEmbed(
  stored: EmbedSettings,
  own: readonly string[],
  rules: DomainRules,
): PlayerEmbed | undefined {
  if (!stored.enabled || stored.url === '') return undefined;
  const allow = usableEntries(stored.allow, own, rules);
  const r = parseEmbedUrl(stored.url, { allow, own, rules });
  if (!r.ok) return undefined;
  return {
    url: r.url,
    placement: stored.placement,
    sizePct: clampEmbedSize(stored.placement, stored.sizePct),
    allow,
    ownDomains: [
      ...new Set(own.map((h) => rules.registrable(h)).filter((d): d is string => !!d)),
    ].slice(0, 8),
    ...(stored.probe ? { probe: { state: stored.probe.state, at: stored.probe.at } } : {}),
  };
}

/**
 * What the board checks with: its own hostname plus the registrable domains the server named. With
 * them it refuses exactly the real domain (no over-denial of `*.com.ua`); without them (an older state)
 * it falls back to `APPROX_RULES`, which can only deny more.
 */
export function playerEmbedContext(
  ownDomains: readonly string[] | undefined,
  hostname: string,
): { own: string[]; rules: DomainRules } {
  if (!ownDomains || ownDomains.length === 0) return { own: [hostname], rules: APPROX_RULES };
  const domains = ownDomains.map((d) => d.toLowerCase());
  return {
    own: [hostname, ...domains],
    rules: {
      registrable: (h) => domains.find((d) => h === d || h.endsWith(`.${d}`)) ?? null,
      isPublicSuffix: () => false,
    },
  };
}
