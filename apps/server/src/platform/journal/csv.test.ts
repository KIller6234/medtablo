import { describe, expect, it } from 'vitest';

const ch = (...codes: number[]) => String.fromCharCode(...codes);
import { csvCell, csvHeader, csvLine, safeText } from './csv.js';

describe('safeText: formula injection', () => {
  it.each(['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx', '  =cmd', ' @x'])(
    'prefixes %j',
    (value) => {
      expect(safeText(value)).toBe(`'${value}`);
    },
  );

  it('also protects the lines after a break inside a cell', () => {
    expect(safeText('ok\n=1+1')).toBe("ok\n'=1+1");
    expect(safeText('ok\r\n\r\n@x')).toBe("ok\r\n\r\n'@x");
    expect(safeText('ok\n\t=x')).toBe("ok\n'\t=x");
    expect(safeText('a\n  +1')).toBe("a\n'  +1");
  });

  it('leaves safe text alone, also unicode', () => {
    for (const v of ['', 'Іванов, Петро', 'a=b', 'a-b', 'x@y.ua', '日本語', '😀 ok', "it's"]) {
      expect(safeText(v)).toBe(v);
    }
  });

  it('drops NUL, control and bidi characters; the stripped text is judged', () => {
    expect(safeText('a\u0000b')).toBe('ab');
    expect(safeText('\u0000=1')).toBe("'=1");
    expect(safeText('a‮b⁦')).toBe('ab');
    expect(safeText('a\u0007\u001b\u007fb')).toBe('ab');
  });

  it('handles very long values without trouble', () => {
    const long = `=${'x'.repeat(200_000)}\n${'-'.repeat(1000)}`;
    const out = safeText(long);
    expect(out.startsWith("'=")).toBe(true);
    expect(out).toContain("\n'-");
    expect(out.length).toBe(long.length + 2);
  });
});

describe('csvCell and csvLine', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('l1\nl2')).toBe('"l1\nl2"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
  });
  it('escapes the formula after quoting rules, so Excel sees text', () => {
    expect(csvCell('="x"')).toBe(`"'=""x"""`);
  });
  it('ends a line with CRLF', () => {
    expect(csvLine(['a', null, 'b'])).toBe('"a","","b"\r\n');
  });
  it('starts the file with a BOM', () => {
    expect(csvHeader(['Дія']).startsWith('\uFEFF"Дія"')).toBe(true);
  });
});

describe('safeText: invisible characters and unicode spaces', () => {
  it.each([
    0xad, 0x61c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2060, 0xfeff, 0x85, 0x2028, 0x2029,
  ])('strips U+%s in front of a formula, which is then judged', (code) => {
    expect(safeText(`${ch(code)}=1+1`)).toBe("'=1+1");
    expect(safeText(`ok\n${ch(code)}=1`)).toBe("ok\n'=1");
  });

  it.each([0xa0, 0x2003, 0x2009, 0x3000])('sees through the space U+%s', (code) => {
    expect(safeText(`${ch(code)}=1`)).toBe(`'${ch(code)}=1`);
    expect(safeText(`x\n${ch(code)}@a`)).toBe(`x\n'${ch(code)}@a`);
  });

  it('puts the apostrophe before numbers too: a sign makes a formula', () => {
    expect(safeText('-5')).toBe("'-5");
    expect(safeText('+380501234567')).toBe("'+380501234567");
    expect(safeText('5-3')).toBe('5-3');
  });
});
