import type { Doctor } from '../schemas/doctor.js';
import type { Floor } from '../schemas/floor.js';
import { OFF_MARKER } from './clean.js';
import { DAY_SHORT } from './messages.js';

export const EXPORT_HEADER = [
  'Лікар',
  'ПІБ',
  '№ каб.',
  'Поверх',
  ...DAY_SHORT,
  'Примітка',
] as const;

/** Header + one row per doctor: ordered by floor number, then sortOrder. Same layout the import reads. */
export function buildExportMatrix(
  doctors: readonly Doctor[],
  floors: readonly Pick<Floor, 'id' | 'number'>[],
): string[][] {
  const numberById = new Map(floors.map((f) => [f.id, f.number]));
  const floorNo = (d: Doctor) =>
    d.floorId !== null && numberById.has(d.floorId) ? numberById.get(d.floorId)! : null;
  const sorted = [...doctors].sort((a, b) => {
    const fa = floorNo(a);
    const fb = floorNo(b);
    if (fa !== fb) return fa === null ? 1 : fb === null ? -1 : fa - fb;
    return a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  return [
    [...EXPORT_HEADER],
    ...sorted.map((d) => {
      const f = floorNo(d);
      const note = d.isOff ? (d.note ? `${OFF_MARKER}. ${d.note}` : OFF_MARKER) : d.note;
      return [d.spec, d.name, d.cabinet, f === null ? '' : String(f), ...d.hours, note];
    }),
  ];
}

const FORMULA_START_RE = /^[=+\-@\t\r]/;

/**
 * Tab-separated text for pasting into Excel. Excel parses pasted text, so a value that could be
 * read as a formula gets a leading apostrophe; tabs and line breaks inside a value become spaces.
 */
export function toTsv(matrix: readonly (readonly string[])[]): string {
  const cell = (v: string) => {
    const safe = FORMULA_START_RE.test(v) ? `'${v}` : v;
    return safe.replace(/[\t\r\n]+/g, ' ');
  };
  return matrix.map((row) => row.map(cell).join('\t')).join('\n');
}
