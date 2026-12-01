import { describe, expect, it } from 'vitest';
import { formatMinutes, pad2 } from './time';

describe('time helpers', () => {
  it('pads numbers to two digits', () => {
    expect(pad2(5)).toBe('05');
    expect(pad2(12)).toBe('12');
  });

  it('formats minutes since midnight', () => {
    expect(formatMinutes(0)).toBe('00:00');
    expect(formatMinutes(8 * 60 + 5)).toBe('08:05');
    expect(formatMinutes(1439)).toBe('23:59');
  });

  it('rejects out-of-range values', () => {
    expect(() => formatMinutes(1440)).toThrow(RangeError);
    expect(() => formatMinutes(-1)).toThrow(RangeError);
    expect(() => formatMinutes(1.5)).toThrow(RangeError);
  });
});
