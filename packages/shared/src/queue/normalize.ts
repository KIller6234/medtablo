// Normalisation of the queue system's answer (task 7.2, ADR 0014). Pure: no network, no clock.
// The answer is untrusted: any shape may come, and nothing in it may throw, pollute a prototype,
// or put control characters on a board.
import { normalizeCabinet } from './cabinet.js';
import { FORBIDDEN_SEGMENTS, parseFieldPath, type QueueSettings } from './settings.js';

export const MAX_QUEUE_CALLS = 20;
export const MAX_RAW_ITEMS = 1000;
export const MAX_CALL_TEXT = 20;
const MAX_FIELDS_SEEN = 20;

export interface QueueCall {
  ticket: string;
  cabinet: string;
}

/** Control, format (bidi, zero-width, BOM), private-use, unassigned and line separators. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu;

/** A short display string, or null when the value is not usable (not a string/number, or empty). */
export function cleanCallText(v: unknown): string | null {
  let s: string;
  if (typeof v === 'string') s = v;
  else if (typeof v === 'number' && Number.isFinite(v)) s = String(v);
  else return null;
  // Cut BEFORE the heavy work: a 10 MB string is not normalised.
  s = s.slice(0, MAX_CALL_TEXT * 8).normalize('NFC');
  // Combining marks left after NFC are never part of a ticket or a cabinet; a stack of them
  // ("Z" + 17 marks) would draw over the neighbouring lines of the board.
  s = s
    .replace(UNSAFE, ' ')
    .replace(/\p{Mn}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  // Cut by code points so a surrogate pair is never split.
  s = Array.from(s).slice(0, MAX_CALL_TEXT).join('').trim();
  return s === '' ? null : s;
}

export { normalizeCabinet } from './cabinet.js';

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Reads `path` from `root` through OWN properties only; undefined when anything is missing. */
export function readPath(root: unknown, segments: string[]): unknown {
  let cur: unknown = root;
  for (const seg of segments) {
    if (FORBIDDEN_SEGMENTS.has(seg)) return undefined;
    if (Array.isArray(cur)) {
      if (!/^\d{1,4}$/.test(seg)) return undefined;
      cur = cur[Number(seg)];
    } else if (cur !== null && typeof cur === 'object') {
      if (!own(cur, seg)) return undefined;
      cur = (cur as Record<string, unknown>)[seg];
    } else return undefined;
  }
  return cur;
}

export type ExtractResult =
  | {
      ok: true;
      calls: QueueCall[];
      /** Items found in the list (capped at MAX_RAW_ITEMS). */
      rawCount: number;
      /** Items that could not be used (no ticket/cabinet, wrong type, duplicate, over the cap). */
      skipped: number;
      /** Property names of the first item (for the admin: "which fields did it send"). */
      fieldsSeen: string[];
    }
  | { ok: false; reason: 'bad_path' | 'list_missing' | 'not_a_list' };

export function extractCalls(
  json: unknown,
  s: Pick<QueueSettings, 'listField' | 'ticketField' | 'cabinetField'>,
): ExtractResult {
  const listPath = parseFieldPath(s.listField);
  const ticketPath = parseFieldPath(s.ticketField);
  const cabinetPath = parseFieldPath(s.cabinetField);
  if (!listPath || !ticketPath || !cabinetPath || !ticketPath.length || !cabinetPath.length) {
    return { ok: false, reason: 'bad_path' };
  }
  const list = listPath.length === 0 ? json : readPath(json, listPath);
  if (list === undefined) return { ok: false, reason: 'list_missing' };
  if (!Array.isArray(list)) return { ok: false, reason: 'not_a_list' };
  const items = list.slice(0, MAX_RAW_ITEMS);
  const calls: QueueCall[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const item of items) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      skipped++;
      continue;
    }
    const ticket = cleanCallText(readPath(item, ticketPath));
    const cabinet = cleanCallText(readPath(item, cabinetPath));
    if (ticket === null || cabinet === null || normalizeCabinet(cabinet) === '') {
      skipped++;
      continue;
    }
    const key = `${ticket}\u0000${cabinet}`;
    if (seen.has(key) || calls.length >= MAX_QUEUE_CALLS) {
      skipped++;
      continue;
    }
    seen.add(key);
    calls.push({ ticket, cabinet });
  }
  const first = items.find((i) => i !== null && typeof i === 'object' && !Array.isArray(i));
  const fieldsSeen = first
    ? Object.keys(first as object)
        .slice(0, MAX_FIELDS_SEEN)
        .map((k) => Array.from(k.replace(UNSAFE, ' ')).slice(0, 40).join(''))
    : [];
  return { ok: true, calls, rawCount: items.length, skipped, fieldsSeen };
}
