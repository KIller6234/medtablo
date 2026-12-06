import { describe, expect, it } from 'vitest';
import {
  computeLevel,
  parseOblastStatuses,
  toAlertSettings,
  type AlertLevel,
  type AlertStatusChar,
} from './level.js';

const CHARS: AlertStatusChar[] = ['R', 'Y', 'P', 'N'];
const HROMADA_UID = '564';

/** The rule of CLAUDE.md "Повітряні тривоги", written once more, independently of the code. */
function expected(
  oblast: AlertStatusChar,
  hromada: AlertStatusChar | 'unknown' | 'not-set',
  partialAsYellow: boolean,
): AlertLevel {
  const status = hromada === 'not-set' || hromada === 'unknown' ? oblast : hromada;
  if (status === 'R') return 'red';
  if (status === 'Y') return 'yellow';
  if (status === 'P') return partialAsYellow ? 'yellow' : 'none';
  return 'none';
}

describe('computeLevel: every combination', () => {
  const hromadas: (AlertStatusChar | 'unknown' | 'not-set')[] = [...CHARS, 'unknown', 'not-set'];
  for (const oblast of CHARS) {
    for (const hromada of hromadas) {
      for (const partialAsYellow of [true, false]) {
        const name = `oblast ${oblast}, hromada ${hromada}, partialAsYellow ${partialAsYellow}`;
        it(name, () => {
          const got = computeLevel({
            oblast,
            hromadaUid: hromada === 'not-set' ? null : HROMADA_UID,
            hromada: hromada === 'unknown' || hromada === 'not-set' ? null : hromada,
            partialAsYellow,
          });
          expect(got).toBe(expected(oblast, hromada, partialAsYellow));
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

  it('a hromada status overrides the oblast in BOTH directions', () => {
    const base = { hromadaUid: HROMADA_UID, partialAsYellow: false } as const;
    expect(computeLevel({ ...base, oblast: 'R', hromada: 'N' })).toBe('none');
    expect(computeLevel({ ...base, oblast: 'N', hromada: 'R' })).toBe('red');
    expect(computeLevel({ ...base, oblast: 'Y', hromada: 'R' })).toBe('red');
    expect(computeLevel({ ...base, oblast: 'P', hromada: 'Y' })).toBe('yellow');
  });

  it('a hromada status without a configured uid is ignored', () => {
    expect(
      computeLevel({ oblast: 'R', hromada: 'N', hromadaUid: null, partialAsYellow: true }),
    ).toBe('red');
    expect(computeLevel({ oblast: 'R', hromada: 'N', hromadaUid: '', partialAsYellow: true })).toBe(
      'red',
    );
  });

  it('no oblast status at all: nothing to show (never an invented alert)', () => {
    expect(computeLevel({ oblast: null, partialAsYellow: true })).toBe('none');
    expect(computeLevel({ oblast: undefined, partialAsYellow: true })).toBe('none');
    // hromada alone still counts when its uid is set
    expect(
      computeLevel({ oblast: null, hromadaUid: HROMADA_UID, hromada: 'R', partialAsYellow: false }),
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

describe('parseOblastStatuses', () => {
  const GOOD = 'RNNNNNNNNYNNRNNNNNNNNNNNNNP'.slice(0, 27);
  it('accepts exactly 27 characters of R Y P N', () => {
    expect(GOOD).toHaveLength(27);
    expect(parseOblastStatuses(GOOD)).toBe(GOOD);
  });
  it.each([
    ['too short', 'RNN'],
    ['too long', `${GOOD}N`],
    ['empty', ''],
    ['a lower-case letter', `${GOOD.slice(0, 26)}r`],
    ['the v1 letter A', `A${GOOD.slice(1)}`],
    ['a space (the all-regions endpoint)', ` ${GOOD.slice(1)}`],
    ['a newline', `${GOOD.slice(0, 26)}\n`],
    ['not a string', 12],
    ['an object', { a: 1 }],
    ['null', null],
  ])('rejects %s', (_n, v) => {
    expect(parseOblastStatuses(v)).toBeNull();
  });
});

describe('toAlertSettings (a stored value may be anything)', () => {
  it('reads the seed shape', () => {
    expect(
      toAlertSettings({ oblast: 10, hromadaUid: '', partialAsYellow: true, siren: true }),
    ).toEqual({ oblast: 10, hromadaUid: null, partialAsYellow: true, siren: true, showMap: true });
  });
  it('defaults for empty and garbage', () => {
    const d = {
      oblast: null,
      hromadaUid: null,
      partialAsYellow: true,
      siren: true,
      showMap: true,
    };
    expect(toAlertSettings({})).toEqual(d);
    expect(toAlertSettings(null)).toEqual(d);
    expect(toAlertSettings('x')).toEqual(d);
    expect(toAlertSettings([])).toEqual(d);
  });
  it('keeps the good fields next to bad ones', () => {
    expect(
      toAlertSettings({ oblast: 99, hromadaUid: '12', partialAsYellow: 'yes', siren: false }),
    ).toEqual({
      oblast: null,
      hromadaUid: '12',
      partialAsYellow: true,
      siren: false,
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
    'hromadaUid %j is dropped (it becomes a URL path segment)',
    (hromadaUid) => {
      expect(toAlertSettings({ hromadaUid }).hromadaUid).toBeNull();
    },
  );
  it('a digit uid is kept', () => {
    expect(toAlertSettings({ hromadaUid: '564' }).hromadaUid).toBe('564');
  });
});

describe('hromada uid canonical form', () => {
  it('equivalent spellings collapse; zero is not a uid', async () => {
    const { alertSettingsSchema } = await import('./level.js');
    const base = { oblast: 1, partialAsYellow: true, siren: true };
    const uid = (v: unknown) => alertSettingsSchema.safeParse({ ...base, hromadaUid: v });
    for (const v of ['1', '01', '001']) {
      expect(uid(v)).toMatchObject({ success: true, data: { hromadaUid: '1' } });
    }
    expect(uid('0042')).toMatchObject({ data: { hromadaUid: '42' } });
    expect(uid('')).toMatchObject({ data: { hromadaUid: null } });
    expect(uid('0').success).toBe(false);
    expect(uid('0000').success).toBe(false);
    expect(toAlertSettings({ hromadaUid: '007' }).hromadaUid).toBe('7');
    expect(toAlertSettings({ hromadaUid: '000' }).hromadaUid).toBeNull();
  });
});
