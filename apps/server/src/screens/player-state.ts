import {
  cleanStrings,
  FLOOR_LIMITS,
  effectiveLangs,
  FALLBACK_LANG,
  LANGUAGE_CODE_PATTERN,
  MAX_PLAYER_LANGUAGES,
  NO_ALERT,
  logoUrlOf,
  normalizeCabinet,
  playerLanguageSchema,
  playerEmbed,
  PSL_RULES,
  playerTicker,
  pruneZones,
  toLangRotation,
  toEmbed,
  toTicker,
  toLook,
  translationsFor,
  type PlayerAlert,
  type PlayerTicker,
  type PlayerState,
  type SupportContact,
  HEX_COLOR_RE,
  productOfTemplate,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import type { QueueReader } from '../queue/service.js';
import { asObject } from '../settings/as-object.js';
import { buildEduBlock } from '../education/state.js';
import { buildSportBlock } from '../sport/state.js';
import { buildCultureBlock } from '../culture/state.js';
import { buildTransportBlock } from '../transport/state.js';
import { boardViewOf } from '../settings/board-view.js';
import { nightReloadOf } from '../settings/night-reload.js';
import type { ScreenIdentity } from './guards.js';

const asHours = (v: unknown): string[] => {
  const a = Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : '')) : [];
  return Array.from({ length: 5 }, (_, i) => a[i] ?? '');
};

const UK_NAME = 'Українська';

/** Stored strings without the texts of the site widget (ADR 0040), which a screen never draws. */
const boardStrings = (raw: unknown) =>
  Object.fromEntries(
    Object.entries(cleanStrings(raw)).filter(([key]) => !key.startsWith('widget')),
  );

/** The background and the footer of the board (P2.14): only what is set; a bad stored colour is dropped. */
function boardOf(
  org: {
    boardBgColor: string | null;
    boardBgDim: number;
    footerUk: string | null;
    footerEn: string | null;
  },
  background: { sha256: string; token: string } | null,
): { board?: NonNullable<PlayerState['organization']['board']> } {
  const board: NonNullable<PlayerState['organization']['board']> = {};
  if (background) {
    board.bgUrl = logoUrlOf(background.sha256, background.token);
    board.dim = org.boardBgDim;
  } else if (org.boardBgColor && HEX_COLOR_RE.test(org.boardBgColor)) {
    board.bgColor = org.boardBgColor;
  }
  // Only an English text: it also stands for the Ukrainian fallback (there is nothing else to show).
  const fallback = org.footerUk ?? org.footerEn;
  if (fallback) {
    board.footer = { uk: fallback, ...(org.footerEn ? { en: org.footerEn } : {}) };
  }
  return Object.keys(board).length > 0 ? { board } : {};
}

/** Ukrainian first, always: a synthetic row (built-in catalogue, no overrides) when none is stored. */
function withUkFirst(
  rows: { code: string; name: string; strings: unknown }[],
  warn: (msg: string) => void,
) {
  // One bad stored row must never fail the whole state in the zod parse of the player: drop it.
  const list = rows
    .map((l) => ({ code: l.code, name: l.name, strings: boardStrings(l.strings) }))
    .filter((l) => {
      const ok = LANGUAGE_CODE_PATTERN.test(l.code) && playerLanguageSchema.safeParse(l).success;
      if (!ok) warn('language row dropped from the player state: invalid code, name or strings');
      return ok;
    });
  const uk = list.find((l) => l.code === FALLBACK_LANG) ?? {
    code: FALLBACK_LANG,
    name: UK_NAME,
    strings: {},
  };
  return [uk, ...list.filter((l) => l.code !== FALLBACK_LANG)].slice(0, MAX_PLAYER_LANGUAGES);
}

/**
 * Language data for the screen: Ukrainian first (the source of every missing string, shown or
 * not), then the rotation languages in the chosen order. A chosen code that is not an enabled,
 * valid row is not in the rotation.
 */
function inRotationOrder(
  rows: { code: string; name: string; strings: unknown }[],
  chosen: string[],
  warn: (msg: string) => void,
) {
  const all = withUkFirst(rows, warn);
  const byCode = new Map(all.map((l) => [l.code, l]));
  const langs = effectiveLangs(chosen, [...byCode.keys()]);
  const uk = byCode.get(FALLBACK_LANG)!;
  return {
    langs,
    languages: [uk, ...langs.filter((c) => c !== FALLBACK_LANG).map((c) => byCode.get(c)!)],
  };
}

/**
 * The schedule a screen may show (ADR 0005 section 2: explicit allow-list). The floor comes from
 * the screen row read by `requireScreen` on this very request, so an admin change applies at once.
 * A screen bound to a floor never receives doctors of other floors.
 */
export async function buildPlayerState(
  db: PrismaClient,
  screen: StateScope,
  now: number,
  warn: (msg: string) => void = () => undefined,
  alerts?: AlertReader,
  queue?: QueueReader,
  embedOwn: readonly string[] = [],
): Promise<PlayerState> {
  // `serverTime` first, as it always was on the wire.
  return {
    serverTime: new Date(now).toISOString(),
    ...(await buildPlayerStateBody(db, screen, warn, alerts, queue, embedOwn, () => now)),
  };
}

/**
 * Where the `alert` block comes from (the alerts service). The block is DATA (it changes only
 * when the service learns something and then bumps the organization version), so it may live in
 * the cached body. Without a reader the state has no `alert` key (the player treats it as none).
 */
export interface AlertReader {
  playerAlert(organizationId: string, product?: string): Promise<PlayerAlert>;
  /**
   * True only for an explicitly CLOSED access (ДП-4): the board then shows "access ended" and gets
   * no schedule. Optional; a failure counts as not closed (fail-open, like the alerts).
   */
  accessClosed?(organizationId: string, product?: string): Promise<boolean>;
  /** Support contact of the platform for the closed screen (R1.2); a constant of the configuration. */
  support?: SupportContact;
}

/** What the state depends on: the organization and the floor, nothing else of the screen. */
export type StateScope = Pick<ScreenIdentity, 'organizationId' | 'floorId'> &
  Partial<
    Pick<
      ScreenIdentity,
      | 'template'
      | 'eduGroupId'
      | 'eduAllBranches'
      | 'sportVenueId'
      | 'cultureVenueId'
      | 'transportStopId'
      | 'branchId'
    >
  >;

/**
 * The cache key of a body besides the organization (ADR 0051): the floor of a medical screen, or the floor
 * together with the group and branch of an education screen (their bodies differ).
 */
export function stateScopeKey(s: StateScope): string | null {
  if (s.template === 'sport')
    return `S${s.floorId ?? '-'}:${s.sportVenueId ?? '*'}:${s.branchId ?? '-'}`;
  if (s.template === 'culture')
    return `C${s.floorId ?? '-'}:${s.cultureVenueId ?? '*'}:${s.branchId ?? '-'}`;
  if (s.template === 'transport')
    return `T${s.floorId ?? '-'}:${s.transportStopId ?? '*'}:${s.branchId ?? '-'}`;
  if (s.template !== 'education') return s.floorId;
  return `E${s.floorId ?? '-'}:${s.eduGroupId ?? '*'}:${s.eduAllBranches ? 'A' : (s.branchId ?? '-')}`;
}

/**
 * Everything of the state except `serverTime`: a pure function of the data of one
 * (organization, floor), so it can be cached per version (screens/state-cache.ts). Nothing of the
 * screen itself (id, name, token) or of the clock may ever enter it.
 */
export async function buildPlayerStateBody(
  db: PrismaClient,
  screen: StateScope,
  warn: (msg: string) => void = () => undefined,
  alerts?: AlertReader,
  queue?: QueueReader,
  /** Hostnames that must never be framed (ADR 0029): our own, from the configuration. */
  embedOwn: readonly string[] = [],
  clock: () => number = Date.now,
): Promise<Omit<PlayerState, 'serverTime'>> {
  const scoped = forOrganization(db, screen.organizationId, NOOP_HOOKS);
  // Read in parallel with the queries; the alerts service never throws (and a failure here must
  // never take the schedule down with it).
  // The access that ended is the one of the product of the screen's board (ADR 0021, 0056).
  const product = productOfTemplate(screen.template);
  const alertPromise = alerts
    ? alerts.playerAlert(screen.organizationId, product).catch(() => ({ ...NO_ALERT }))
    : null;
  const closedPromise = alerts?.accessClosed
    ? alerts.accessClosed(screen.organizationId, product).catch(() => false)
    : null;
  const education = screen.template === 'education';
  const sport = screen.template === 'sport';
  const culture = screen.template === 'culture';
  const transport = screen.template === 'transport';
  const [org, background, logo, floor, allRows, ukRow, settings] = await Promise.all([
    scoped.organization.findFirst({
      select: {
        name: true,
        subtitle: true,
        theme: true,
        largeText: true,
        translations: true,
        brandColor: true,
        boardBgColor: true,
        boardBgDim: true,
        footerUk: true,
        footerEn: true,
      },
    }),
    scoped.organizationBackground.findFirst({ select: { sha256: true, token: true } }),
    // Only the content address (never the bytes): the board fetches the image itself.
    scoped.organizationLogo.findFirst({ select: { sha256: true, token: true } }),
    screen.floorId
      ? scoped.floor.findFirst({
          where: { id: screen.floorId },
          select: { number: true, name: true, shelter: true, translations: true },
        })
      : null,
    // An education screen draws no doctors (ADR 0051); its floor, if any, only supplies the shelter.
    education || sport || culture || transport
      ? []
      : scoped.doctor.findMany({
          where: screen.floorId ? { floorId: screen.floorId } : {},
          orderBy: [{ floor: { number: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            spec: true,
            name: true,
            cabinet: true,
            hours: true,
            note: true,
            isOff: true,
            translations: true,
            floor: { select: { number: true } },
          },
        }),
    // Ukrainian is fetched on its own (never cut off by `take`); its row is shown even if disabled.
    scoped.language.findFirst({
      where: { code: FALLBACK_LANG },
      select: { code: true, name: true, strings: true },
    }),
    scoped.settings.findFirst({ select: { langRotation: true } }),
  ]);
  if (!org)
    throw new AppError(401, 'invalid_screen_token', 'Екран не підключено або токен відкликано');
  if (screen.floorId && !floor) {
    throw new AppError(409, 'screen_floor_missing', 'Поверх екрана не знайдено');
  }
  // A closed client's board gets no schedule at all (nothing more than it needs to say "ended").
  const closed = closedPromise ? await closedPromise : false;
  const rows = closed ? [] : allRows;
  const rotation = toLangRotation(settings?.langRotation);
  // Only the chosen languages are read (bounded by the rotation limit), never the whole table.
  const chosen = rotation.langs.filter((c) => c !== FALLBACK_LANG);
  const others = chosen.length
    ? await scoped.language.findMany({
        where: { enabled: true, code: { in: chosen } },
        select: { code: true, name: true, strings: true },
      })
    : [];
  const { langs, languages } = inRotationOrder(
    ukRow ? [ukRow, ...others] : others,
    rotation.langs,
    warn,
  );
  // Translations only for the rotation languages (never uk, never the other ones the table holds).
  const trLangs = langs.filter((c) => c !== FALLBACK_LANG);
  const withTr = <T extends object>(o: T, tr: ReturnType<typeof translationsFor>) =>
    tr ? { ...o, tr } : o;
  // Queue calls (7.2): a floor screen gets only the calls of cabinets its own doctors sit in, an
  // all-floors screen gets all of them. The reader is in memory and never throws.
  const queueBlock =
    queue && !closed
      ? queue.playerQueue(
          screen.organizationId,
          screen.floorId
            ? {
                // '' (a doctor without a usable cabinet) must never match a call.
                cabinets: new Set(
                  rows.map((d) => normalizeCabinet(d.cabinet)).filter((c) => c !== ''),
                ),
              }
            : null,
        )
      : undefined;
  // The moving line (D1): a closed client gets none (ДП-4); texts only for uk and the rotation.
  // Zones naming floors that were deleted are pruned; if none is left the line is shown nowhere.
  let tickerBlock: PlayerTicker | undefined;
  if (!closed) {
    let ticker = toTicker(asObject(settings?.langRotation).ticker);
    let lost = false;
    if (ticker.floorIds.length > 0) {
      const alive = new Set(
        (await scoped.floor.findMany({ select: { id: true } })).map((f) => f.id),
      );
      ({ ticker, lost } = pruneZones(ticker, alive));
    }
    if (!lost) tickerBlock = playerTicker(ticker, langs, { floorId: screen.floorId });
  }
  // The block with a foreign page (ADR 0029): one per organization, on every screen; none for a closed
  // client, and none when the stored address no longer passes the rules (checked again here).
  const embedBlock = closed
    ? undefined
    : playerEmbed(toEmbed(asObject(settings?.langRotation).embed), embedOwn, PSL_RULES);
  // Shelters of every floor for a screen bound to no floor (R1.7): the alert lists them.
  const shelterRows =
    !screen.floorId && !closed
      ? await scoped.floor.findMany({
          orderBy: [{ number: 'asc' }, { id: 'asc' }],
          take: FLOOR_LIMITS.perOrganization,
          select: { number: true, name: true, shelter: true, translations: true },
        })
      : [];
  const boardView = boardViewOf(settings?.langRotation);
  const eduBlock =
    education && !closed
      ? await buildEduBlock(
          db,
          {
            organizationId: screen.organizationId,
            branchId: screen.branchId ?? null,
            eduGroupId: screen.eduGroupId ?? null,
            eduAllBranches: screen.eduAllBranches === true,
          },
          trLangs,
          clock(),
        )
      : undefined;
  const sportBlock =
    sport && !closed
      ? await buildSportBlock(
          db,
          {
            organizationId: screen.organizationId,
            branchId: screen.branchId ?? null,
            sportVenueId: screen.sportVenueId ?? null,
          },
          trLangs,
          clock(),
        )
      : undefined;
  const cultureBlock =
    culture && !closed
      ? await buildCultureBlock(
          db,
          {
            organizationId: screen.organizationId,
            branchId: screen.branchId ?? null,
            cultureVenueId: screen.cultureVenueId ?? null,
          },
          trLangs,
          clock(),
        )
      : undefined;
  const transportBlock =
    transport && !closed
      ? await buildTransportBlock(
          db,
          {
            organizationId: screen.organizationId,
            branchId: screen.branchId ?? null,
            transportStopId: screen.transportStopId ?? null,
          },
          trLangs,
          clock(),
        )
      : undefined;
  return {
    organization: withTr(
      {
        name: org.name,
        subtitle: org.subtitle,
        logoUrl: logo ? logoUrlOf(logo.sha256, logo.token) : null,
        // Only a strict #rrggbb ever reaches the board (it becomes a style value there).
        ...(org.brandColor && HEX_COLOR_RE.test(org.brandColor)
          ? { brandColor: org.brandColor }
          : {}),
        ...boardOf(org, background),
      },
      translationsFor(org.translations, 'organization', trLangs),
    ),
    look: toLook(org),
    floor: floor
      ? withTr(
          { number: floor.number, name: floor.name, shelter: floor.shelter },
          translationsFor(floor.translations, 'floor', trLangs),
        )
      : null,
    doctors: rows.map((d) =>
      withTr(
        {
          id: d.id,
          floorNumber: d.floor?.number ?? null,
          spec: d.spec,
          name: d.name,
          cabinet: d.cabinet,
          hours: asHours(d.hours),
          note: d.note,
          isOff: d.isOff,
        },
        translationsFor(d.translations, 'doctor', trLangs),
      ),
    ),
    languages,
    langRotation: { langs, seconds: rotation.seconds },
    ...(closed ? { closed: true as const } : {}),
    ...(closed && alerts?.support ? { support: alerts.support } : {}),
    ...(alertPromise ? { alert: await alertPromise } : {}),
    ...(queueBlock ? { queue: queueBlock } : {}),
    ...(tickerBlock ? { ticker: tickerBlock } : {}),
    ...(embedBlock ? { embed: embedBlock } : {}),
    // An education screen always carries the key: `null` = no access / not placed, so the board says so
    // instead of drawing the medical one.
    ...(education && !closed ? { edu: eduBlock ?? null } : {}),
    // The same for a sport screen (ADR 0052): `null` = no access / not placed.
    ...(sport && !closed ? { sport: sportBlock ?? null } : {}),
    // The same for a culture screen (ADR 0053).
    ...(culture && !closed ? { culture: cultureBlock ?? null } : {}),
    // The same for a transport screen (ADR 0054).
    ...(transport && !closed ? { transport: transportBlock ?? null } : {}),
    ...(nightReloadOf(settings?.langRotation) ? {} : { nightReload: false as const }),
    ...(boardView ? { boardView } : {}),
    ...(shelterRows.length > 0
      ? {
          shelters: shelterRows.map((f) =>
            withTr(
              { number: f.number, ...(f.name ? { name: f.name } : {}), shelter: f.shelter },
              translationsFor(f.translations, 'floor', trLangs),
            ),
          ),
        }
      : {}),
  };
}
