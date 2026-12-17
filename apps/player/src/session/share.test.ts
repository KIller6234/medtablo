import type { PlayerState } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';
import { shareState } from './share.js';

const doc = (i: number, name = `Лікар ${i}`) => ({
  id: `d${i}`,
  floorNumber: 1,
  spec: 'Терапевт',
  name,
  cabinet: '1',
  hours: ['', '', '', '', ''],
  note: '',
  isOff: false,
});
const make = (over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'К', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [doc(1), doc(2)],
  languages: [{ code: 'uk', name: 'Українська', strings: {} }],
  langRotation: { langs: ['uk'], seconds: 15 },
  ...over,
});
const copy = (s: PlayerState): PlayerState => JSON.parse(JSON.stringify(s));

describe('shareState', () => {
  it('a same-content poll keeps every part (identity) and takes the new serverTime', () => {
    const prev = make();
    const next = { ...copy(prev), serverTime: '2026-01-07T10:00:30.000Z' };
    const out = shareState(prev, next);
    expect(out.doctors).toBe(prev.doctors);
    expect(out.languages).toBe(prev.languages);
    expect(out.floor).toBe(prev.floor);
    expect(out.organization).toBe(prev.organization);
    expect(out.langRotation).toBe(prev.langRotation);
    expect(out.look).toBe(prev.look);
    expect(out.serverTime).toBe('2026-01-07T10:00:30.000Z');
  });

  it('a changed doctor gives a new doctors array, the other parts stay shared', () => {
    const prev = make();
    const next = copy(prev);
    next.doctors[1] = doc(2, 'Інший');
    const out = shareState(prev, next);
    expect(out.doctors).not.toBe(prev.doctors);
    expect(out.doctors[1]!.name).toBe('Інший');
    expect(out.organization).toBe(prev.organization);
  });

  it('a changed translation counts as a change', () => {
    const prev = make();
    const next = copy(prev);
    next.doctors[0] = { ...next.doctors[0]!, tr: { de: { name: 'Eins' } } };
    expect(shareState(prev, next).doctors).not.toBe(prev.doctors);
  });

  it('shelters of an all-floors screen are shared too, and a change in one gives a new list', () => {
    const shelters = [
      { number: 1, shelter: 'А', tr: { en: { shelter: 'A' } } },
      { number: 2, shelter: 'Б' },
    ];
    const prev = make({ shelters });
    const same = shareState(prev, copy(prev));
    expect(same.shelters).toBe(prev.shelters);
    const next = copy(prev);
    next.shelters![1] = { number: 2, shelter: 'В' };
    expect(shareState(prev, next).shelters).not.toBe(prev.shelters);
    expect(shareState(prev, next).shelters![1]!.shelter).toBe('В');
  });

  it('a state without shelters stays without the key', () => {
    const prev = make();
    expect('shelters' in shareState(prev, copy(prev))).toBe(false);
  });

  it('the first state is taken as it is', () => {
    const next = make();
    expect(shareState(null, next)).toBe(next);
  });
});
