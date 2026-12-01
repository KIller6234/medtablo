import { IMPORT_LIMITS } from '../schemas/doctor-import.js';
import { FLOOR_LIMITS } from '../schemas/floor.js';

export type CleanResult =
  { ok: true; value: string } | { ok: false; reason: 'invalid_cell' | 'cell_too_long' };

/**
 * Cleans one spreadsheet cell to plain text: a hyphen at a line break joins the word
 * ("Хирург - \nортопед" -> "Хирург-ортопед"), all whitespace collapses to single spaces.
 * Numbers are stringified (28 -> "28"); Date/boolean/object cells are invalid. A string longer
 * than the cell limit is rejected BEFORE any regex runs on it.
 */
export function cleanCell(v: unknown): CleanResult {
  if (v === null || v === undefined) return { ok: true, value: '' };
  let s: string;
  if (typeof v === 'string') s = v;
  else if (typeof v === 'number' && Number.isFinite(v)) s = String(v);
  else return { ok: false, reason: 'invalid_cell' };
  if (s.length > IMPORT_LIMITS.cell) return { ok: false, reason: 'cell_too_long' };
  return {
    ok: true,
    value: s
      .replace(/\s*-\s*\n\s*/g, '-')
      .replace(/\s+/g, ' ')
      .trim(),
  };
}

const ZERO_HOURS_RE = /^0?0:00\s*[-–—]\s*0?0:00$/;

/** The template writes "00:00 - 00:00" for "no appointments". */
export function cleanHours(value: string): string {
  return ZERO_HOURS_RE.test(value) ? '' : value;
}

/** The note marker meaning "no appointments"; the export writes it, the import reads it. */
export const OFF_MARKER = 'немає прийому';
const OFF_RE = new RegExp(`^${OFF_MARKER}(?:[.;]\\s*(.*))?$`, 'iu');

/** Note cell: zero-hours placeholder -> empty; the "немає прийому" prefix sets isOff. */
export function cleanNote(value: string): { note: string; isOff: true | null } {
  const v = cleanHours(value);
  const m = OFF_RE.exec(v);
  if (m) return { note: (m[1] ?? '').trim(), isOff: true };
  return { note: v, isOff: null };
}

const FLOOR_RE = /^-?\d{1,6}$/;

export function parseFloorCell(value: string): { ok: true; value: number | null } | { ok: false } {
  if (value === '') return { ok: true, value: null };
  if (!FLOOR_RE.test(value)) return { ok: false };
  const n = Number(value) || 0;
  if (n < FLOOR_LIMITS.floorMin || n > FLOOR_LIMITS.floorMax) return { ok: false };
  return { ok: true, value: n };
}
