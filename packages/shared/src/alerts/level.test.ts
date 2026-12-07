import { describe, expect, it } from 'vitest';
import {
  computeLevel,
  ALERT_OBLAST_REGION_IDS,
  ALERT_OBLASTS,
  OBLAST_COUNT,
  OBLAST_STRING,
  alertSettingsSchema,
  toAlertSettings,
  type AlertLevel,
  type AlertStatusChar,
} from './level.js';

const CHARS: AlertStatusChar[] = ['R', 'Y', 'P', 'N'];
const REGION_ID = '564';

/** The rule of CLAUDE.md "Повітряні тривоги", written once more, independently of the code. */
function expected(
  oblast: AlertStatusChar,
  region: AlertStatusChar | 'unknown' | 'not-set',
  partialAsYellow: boolean,
): AlertLevel {
  const status = region === 'not-set' || region === 'unknown' ? oblast : region;
  if (status === 'R') return 'red';
  if (status === 'Y') return 'yellow';
  if (status === 'P') return partialAsYellow ? 'yellow' : 'none';
  return 'none';
}

describe('computeLevel: every combination', () => {
  const regions: (AlertStatusChar | 'unknown' | 'not-set')[] = [...CHARS, 'unknown', 'not-set'];
  for (const oblast of CHARS) {
    for (const region of regions) {
      for (const partialAsYellow of [true, false]) {
        const name = `oblast ${oblast}, region ${region}, partialAsYellow ${partialAsYellow}`;
        it(name, () => {
          const got = computeLevel({
            oblast,
            regionId: region === 'not-set' ? null : REGION_ID,
            region: region === 'unknown' || region === 'not-set' ? null : region,
            partialAsYellow,
          });
          expect(got).toBe(expected(oblast, region, partialAsYellow));
        });
      }
    }
  }

  it('the table of the spec, spelled out', () => {
    const c = computeLevel;
    expect(c({ oblast: 'R', partialAsYellow: false })).toBe('red');
    expect(c({ oblast: 'Y', partialAsYellow: false })).toBe('yellow');
    expect(c({ oblast: 'N', partialAsYellow: true })).toBe('none');
    expect(c({ oblast: 'P', partialAsYellow: true })).toBe('yellow');
    expect(c({ oblast: 'P', partialAsYellow: false })).toBe('none');
  });

  it('a region status overrides the oblast in BOTH directions', () => {
    const base = { regionId: REGION_ID, partialAsYellow: false } as const;
    expect(computeLevel({ ...base, oblast: 'R', region: 'N' })).toBe('none');
    expect(computeLevel({ ...base, oblast: 'N', region: 'R' })).toBe('red');
    expect(computeLevel({ ...base, oblast: 'Y', region: 'R' })).toBe('red');
    expect(computeLevel({ ...base, oblast: 'P', region: 'Y' })).toBe('yellow');
  });

  it('a region status without a selected region is ignored', () => {
    expect(computeLevel({ oblast: 'R', region: 'N', regionId: null, partialAsYellow: true })).toBe(
      'red',
    );
    expect(computeLevel({ oblast: 'R', region: 'N', regionId: '', partialAsYellow: true })).toBe(
      'red',
    );
  });

  it('no oblast status at all: nothing to show (never an invented alert)', () => {
    expect(computeLevel({ oblast: null, partialAsYellow: true })).toBe('none');
    expect(computeLevel({ oblast: undefined, partialAsYellow: true })).toBe('none');
    // region alone still counts when its id is set
    expect(
      computeLevel({ oblast: null, regionId: REGION_ID, region: 'R', partialAsYellow: false }),
    ).toBe('red');
  });

  describe('test mode: the more severe wins, a test never lowers a real alert', () => {
    const rank = { none: 0, yellow: 1, red: 2 } as const;
    for (const oblast of CHARS) {
      for (const test of ['yellow', 'red'] as const) {
        it(`oblast ${oblast} + test ${test}`, () => {
          const real = computeLevel({ oblast, partialAsYellow: false });
          const want = rank[test] > rank[real] ? test : real;
          expect(computeLevel({ oblast, partialAsYellow: false, test })).toBe(want);
        });
      }
    }
    it('examples', () => {
      expect(computeLevel({ oblast: 'R', partialAsYellow: false, test: 'yellow' })).toBe('red');
      expect(computeLevel({ oblast: 'N', partialAsYellow: false, test: 'yellow' })).toBe('yellow');
      expect(computeLevel({ oblast: 'Y', partialAsYellow: false, test: 'red' })).toBe('red');
      expect(computeLevel({ oblast: 'Y', partialAsYellow: false, test: 'yellow' })).toBe('yellow');
    });
    it('test null/undefined changes nothing', () => {
      expect(computeLevel({ oblast: 'R', partialAsYellow: false, test: null })).toBe('red');
      expect(computeLevel({ oblast: 'N', partialAsYellow: false, test: undefined })).toBe('none');
    });
  });
});

describe('OBLAST_STRING (map alphabet R Y P N U)', () => {
  const GOOD = 'URNNNNNNNYNNRNNNNNUNNNNNNNP'.slice(0, 27);
  it('accepts exactly 27 characters of R Y P N U', () => {
    expect(GOOD).toHaveLength(27);
    expect(OBLAST_STRING.test(GOOD)).toBe(true);
  });
  it.each([
    ['too short', 'RNN'],
    ['too long', `${GOOD}N`],
    ['empty', ''],
    ['a lower-case letter', `${GOOD.slice(0, 26)}r`],
    ['the v1 letter A', `A${GOOD.slice(1)}`],
    ['a space', ` ${GOOD.slice(1)}`],
    ['a newline', `${GOOD.slice(0, 26)}\n`],
  ])('rejects %s', (_n, v) => {
    expect(OBLAST_STRING.test(v)).toBe(false);
  });
});

describe('ALERT_OBLAST_REGION_IDS', () => {
  it('has one entry per slot, ids are unique digit strings, only Sevastopol is null', () => {
    expect(ALERT_OBLAST_REGION_IDS).toHaveLength(OBLAST_COUNT);
    const ids = ALERT_OBLAST_REGION_IDS.filter((x): x is string => x !== null);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[0-9]{1,6}$/);
    expect(
      ALERT_OBLAST_REGION_IDS.map((x, i) => (x === null ? i : -1)).filter((i) => i >= 0),
    ).toEqual([18]);
    expect(ALERT_OBLASTS[18]).toBe('м. Севастополь');
  });
  it('spot checks of the table of ADR 0015', () => {
    expect(ALERT_OBLAST_REGION_IDS[0]).toBe('9999');
    expect(ALERT_OBLAST_REGION_IDS[9]).toBe('31');
    expect(ALERT_OBLAST_REGION_IDS[4]).toBe('28');
    expect(ALERT_OBLAST_REGION_IDS[21]).toBe('22');
    expect(ALERT_OBLAST_REGION_IDS[26]).toBe('25');
  });
});

describe('toAlertSettings (a stored value may be anything)', () => {
  it('reads the seed shape', () => {
    expect(
      toAlertSettings({ oblast: 10, regionId: '', partialAsYellow: true, siren: true }),
    ).toEqual({
      oblast: 10,
      regionId: null,
      partialAsYellow: true,
      siren: true,
      sirenSeconds: 30,
      showMap: true,
    });
  });
  it('defaults for empty and garbage', () => {
    const d = {
      oblast: null,
      regionId: null,
      partialAsYellow: true,
      siren: true,
      sirenSeconds: 30,
      showMap: true,
    };
    expect(toAlertSettings({})).toEqual(d);
    expect(toAlertSettings(null)).toEqual(d);
    expect(toAlertSettings('x')).toEqual(d);
    expect(toAlertSettings([])).toEqual(d);
  });
  it('keeps the good fields next to bad ones', () => {
    expect(
      toAlertSettings({ oblast: 99, regionId: '12', partialAsYellow: 'yes', siren: false }),
    ).toEqual({
      oblast: null,
      regionId: '12',
      partialAsYellow: true,
      siren: false,
      sirenSeconds: 30,
      showMap: true,
    });
  });
  it.each([[-1], [27], [1.5], ['3']])('oblast %s is not an index', (oblast) => {
    expect(toAlertSettings({ oblast }).oblast).toBeNull();
  });
  it.each([[0], [26], [10]])('oblast %s is valid', (oblast) => {
    expect(toAlertSettings({ oblast }).oblast).toBe(oblast);
  });
  it.each([['../x'], ['1/2'], ['12?token=x'], ['a'], ['123456789'], [' 5'], [5]])(
    'regionId %j is dropped (not a provider id)',
    (regionId) => {
      expect(toAlertSettings({ regionId }).regionId).toBeNull();
    },
  );
  it('the legacy alerts.in.ua fields are ignored (ADR 0015)', () => {
    expect(toAlertSettings({ oblast: 3, hromadaUid: '564', uidChanges: [1] })).toEqual({
      oblast: 3,
      regionId: null,
      partialAsYellow: true,
      siren: true,
      sirenSeconds: 30,
      showMap: true,
    });
  });
  it('a digit id is kept', () => {
    expect(toAlertSettings({ regionId: '564' }).regionId).toBe('564');
  });
});

describe('sirenSeconds (A.3)', () => {
  const base = { oblast: 1, regionId: null, partialAsYellow: true, siren: true };
  it('is an integer 10-60, default 30 when omitted', () => {
    const p = (v: unknown) => alertSettingsSchema.safeParse({ ...base, sirenSeconds: v });
    for (const v of [10, 30, 60])
      expect(p(v)).toMatchObject({ success: true, data: { sirenSeconds: v } });
    for (const v of [9, 61, 0, -5, 20.5, '30', null]) expect(p(v).success, String(v)).toBe(false);
    expect(alertSettingsSchema.parse(base).sirenSeconds).toBe(30);
  });
  it('toAlertSettings falls back to 30 for anything else, field by field', () => {
    expect(toAlertSettings({}).sirenSeconds).toBe(30);
    expect(toAlertSettings({ sirenSeconds: 45 }).sirenSeconds).toBe(45);
    for (const v of [5, 61, 'x', 12.5, null]) {
      expect(toAlertSettings({ sirenSeconds: v, siren: false })).toMatchObject({
        sirenSeconds: 30,
        siren: false,
      });
    }
  });
});

describe('alertSettingsSchema regionId', () => {
  const base = { oblast: 1, partialAsYellow: true, siren: true };
  const parse = (v: unknown) => alertSettingsSchema.safeParse({ ...base, regionId: v });
  it('accepts a digit id, and null/empty as none', () => {
    expect(parse('351')).toMatchObject({ success: true, data: { regionId: '351' } });
    expect(parse('')).toMatchObject({ success: true, data: { regionId: null } });
    expect(parse(null)).toMatchObject({ success: true, data: { regionId: null } });
  });
  it.each([['../x'], ['1/2'], ['a'], ['1234567'], [' 5'], [5]])('rejects %j', (v) => {
    expect(parse(v).success).toBe(false);
  });
});
