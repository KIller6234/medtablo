import { describe, expect, it } from 'vitest';
import { fieldProblem, stringProblem, stringReasonText } from './validation.js';

describe('stringProblem', () => {
  it('blank is allowed (it removes the translation)', () => {
    expect(stringProblem('doctor', '  ')).toBeNull();
  });
  it('day names are limited to 12 characters', () => {
    expect(stringProblem('day1', 'Mo, Di, Mi')).toBeNull();
    expect(stringProblem('day1', 'Montag-Dienstag')).toBe('Задовго: не більше 12 символів.');
  });
  it('counts code points, not UTF-16 units', () => {
    expect(stringProblem('day1', '😀'.repeat(12))).toBeNull();
    expect(stringProblem('day1', '😀'.repeat(13))).toContain('не більше 12');
  });
  it('placeholders must be kept (page needs {p} and {n}; floorTitle {n})', () => {
    expect(stringProblem('page', 'Seite {p} von {n}')).toBeNull();
    expect(stringProblem('page', 'Seite {p}')).toContain('позначки');
    expect(stringProblem('floorTitle', '{n}. Etage')).toBeNull();
    expect(stringProblem('floorTitle', 'Etage')).toContain('позначки');
    expect(stringProblem('doctor', 'Arzt {n}')).toContain('позначки');
  });
  it('locale must be a valid code', () => {
    expect(stringProblem('locale', 'de-DE')).toBeNull();
    expect(stringProblem('locale', 'not a locale')).toContain('код мови');
  });
  it('refuses control and bidi characters', () => {
    expect(stringProblem('doctor', 'a‮b')).toContain('керівні');
    expect(stringProblem('doctor', 'a\nb')).toContain('керівні');
  });
  it('maps the server reason codes', () => {
    expect(stringReasonText('too_long', 'day2')).toContain('12');
    expect(stringReasonText('unknown_key')).toContain('Невідомий');
    expect(stringReasonText('whatever')).toContain('не пройшов');
  });
});

describe('fieldProblem', () => {
  it('uses the limits of the Ukrainian field', () => {
    expect(fieldProblem('doctor', 'spec', 'x'.repeat(120))).toBeNull();
    expect(fieldProblem('doctor', 'spec', 'x'.repeat(121))).toContain('120');
    expect(fieldProblem('doctor', 'note', 'x'.repeat(201))).toContain('200');
    expect(fieldProblem('floor', 'name', 'x'.repeat(81))).toContain('80');
    expect(fieldProblem('organization', 'name', 'x'.repeat(121))).toContain('120');
  });
  it('a shelter may have line breaks, up to six lines', () => {
    expect(fieldProblem('floor', 'shelter', 'a\nb\nc\nd\ne\nf')).toBeNull();
    expect(fieldProblem('floor', 'shelter', 'a\nb\nc\nd\ne\nf\ng')).toContain('6');
  });
  it('a single-line field refuses a line break and control characters', () => {
    expect(fieldProblem('doctor', 'name', 'a\nb')).toContain('керівні');
    expect(fieldProblem('floor', 'shelter', 'a\u0000b')).toContain('керівні');
  });
  it('blank is fine', () => {
    expect(fieldProblem('doctor', 'name', '   ')).toBeNull();
  });
});
