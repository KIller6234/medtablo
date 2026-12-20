/**
 * The single list of board interface string keys (skill i18n). A key belongs to the group whose
 * file it lives in: `locales/<code>/<group>.json`. Adding a string = add the key here AND to every
 * built-in locale file (the catalogue types and the tests refuse a half-done change).
 * No board text is written in a component: components ask the catalogue for a key.
 */
export const STRING_GROUPS = {
  board: [
    'locale',
    'doctor',
    'name',
    'cab',
    'floorCol',
    'floorTitle',
    'allFloors',
    'day1',
    'day2',
    'day3',
    'day4',
    'day5',
    'none',
    'noHours',
    'page',
    'empty',
    'logoAlt',
    'calls',
    'callTo',
    'callsMore',
    'queueUnavailable',
    'embedBlocked',
    'embedOffline',
    'embedUnavailable',
    'embedTitle',
    'widgetTitle',
    'widgetUpdated',
    'widgetStale',
    'widgetUnavailable',
    'widgetFailed',
    'widgetSearch',
    'widgetNotFound',
  ],
  system: [
    'loading',
    'pairTitle',
    'pairStep',
    'pairWait',
    'offline',
    'offlineSince',
    'soundLocked',
    'fullscreenBtn',
    'fullscreenHint',
    'renderError',
    'closedTitle',
    'closedText',
    'closedNoContact',
    'closedContact',
  ],
  alert: [
    'alarmTitle',
    'red',
    'yellow',
    'go',
    'shelter',
    'shelterNone',
    'shelterFloor',
    'shelterStaff',
    'floorGround',
    'floorBasement',
    'testMark',
    'alarmSince',
    'clear',
    'clearSub',
    'mapTitle',
    'lRed',
    'lYellow',
    'lPart',
    'lNone',
    'noData',
    'region',
  ],
} as const;

export type StringGroup = keyof typeof STRING_GROUPS;
export type StringKey = (typeof STRING_GROUPS)[StringGroup][number];

export const STRING_GROUP_NAMES = Object.keys(STRING_GROUPS) as StringGroup[];
export const STRING_KEYS: readonly StringKey[] = STRING_GROUP_NAMES.flatMap(
  (g) => STRING_GROUPS[g],
);

/** A full set (built-in languages) and a partial one (what a language stores; "" = not translated). */
export type Strings = Record<StringKey, string>;
export type PartialStrings = Partial<Record<StringKey, string>>;

/** `{name}` placeholders a template must keep, whatever the language. */
export const STRING_PLACEHOLDERS: Partial<Record<StringKey, readonly string[]>> = {
  floorTitle: ['n'],
  page: ['p', 'n'],
  offlineSince: ['time'],
  closedContact: ['contact'],
  alarmSince: ['time'],
  shelterFloor: ['n'],
  callsMore: ['n'],
  embedBlocked: ['host'],
  embedTitle: ['host'],
};

/** The Mon..Fri column headings, in order. */
export const DAY_KEYS = ['day1', 'day2', 'day3', 'day4', 'day5'] as const satisfies StringKey[];
