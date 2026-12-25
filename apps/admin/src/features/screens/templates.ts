// The table of the board templates of a screen (ADR 0055): the label, the access flag of the product, and for a
// sector template the column of the screen that holds its target and the list it is chosen from. A fifth sector
// is one more entry here, not a new table in a new tab.
import type { PreviewTemplate, Screen } from '@medtablo/shared';
import { getOverview as getCulture } from '../../api/culture.js';
import { getOverview as getEducation } from '../../api/education.js';
import { getOverview as getSport } from '../../api/sport.js';
import { getOverview as getTransport } from '../../api/transport.js';
import { t, type MessageKey } from '../../i18n/uk.js';
import type { AccessInfo } from '../access/api.js';

export type ScreenTemplate = PreviewTemplate;
export type SectorTemplate = Exclude<ScreenTemplate, 'medical'>;
export type TargetField = 'eduGroupId' | 'sportVenueId' | 'cultureVenueId' | 'transportStopId';

/** The value of the target select for "every corpus" of a university (ADR 0056): not an id, a flag of the screen. */
export const TARGET_CORPS = '__corps';

export interface TargetOption {
  id: string;
  name: string;
}

interface SectorDef {
  field: TargetField;
  /** "Група" / "Зал" / "Зупинка". */
  target: MessageKey;
  /** "групу" / "зал" / "зупинку": what the operator is asked to choose. */
  pick: MessageKey;
  /** "Усі групи" / "Усі зали" / "Усі зупинки". */
  all: MessageKey;
  load: (signal: AbortSignal) => Promise<TargetOption[]>;
}

export const SECTORS: Record<SectorTemplate, SectorDef> = {
  education: {
    field: 'eduGroupId',
    target: 'screens.tpl.targetEducation',
    pick: 'screens.tpl.pickEducation',
    all: 'screens.tpl.allEducation',
    load: async (signal) => {
      const o = await getEducation(signal);
      // Only a university can show every corpus on one screen.
      return o.settings.mode === 'higher'
        ? [{ id: TARGET_CORPS, name: t('screens.tpl.allCorps') }, ...o.groups]
        : o.groups;
    },
  },
  sport: {
    field: 'sportVenueId',
    target: 'screens.tpl.targetSport',
    pick: 'screens.tpl.pickSport',
    all: 'screens.tpl.allSport',
    load: async (signal) => (await getSport(signal)).venues,
  },
  culture: {
    field: 'cultureVenueId',
    target: 'screens.tpl.targetCulture',
    pick: 'screens.tpl.pickCulture',
    all: 'screens.tpl.allCulture',
    load: async (signal) => (await getCulture(signal)).venues,
  },
  transport: {
    field: 'transportStopId',
    target: 'screens.tpl.targetTransport',
    pick: 'screens.tpl.pickTransport',
    all: 'screens.tpl.allTransport',
    load: async (signal) => (await getTransport(signal)).stops,
  },
};

export const TEMPLATE_LABEL = {
  medical: 'screens.tpl.medical',
  education: 'screens.tpl.education',
  sport: 'screens.tpl.sport',
  culture: 'screens.tpl.culture',
  transport: 'screens.tpl.transport',
} as const satisfies Record<ScreenTemplate, MessageKey>;

export const isSector = (tpl: ScreenTemplate): tpl is SectorTemplate => tpl !== 'medical';

/** The board a screen draws; a screen of an older list answer (no field) is a medical one. */
export const templateOf = (s: Pick<Screen, 'template'>): ScreenTemplate => s.template ?? 'medical';

/** The target of a sector screen; null = "all". */
export const targetOf = (s: Screen, tpl: SectorTemplate): string | null =>
  tpl === 'education' && s.eduAllBranches === true ? TARGET_CORPS : (s[SECTORS[tpl].field] ?? null);

/**
 * Is the product of the template open to the clinic. Medical is the base product. Only a hint for the menu: the
 * server decides on every write (`assertProductAccess`).
 */
export const isOffered = (tpl: ScreenTemplate, access: AccessInfo | null): boolean =>
  tpl === 'medical' || access?.[tpl] === true;
