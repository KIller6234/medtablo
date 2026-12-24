// Excel of the departures (ADR 0054, ADR 0004): the matrix of the template and of the export, and the check of an
// uploaded matrix by the departure schema of the core (СФ-1). The browser reads and writes the `.xlsx` file;
// nothing here touches a binary file.
import {
  buildExcelTemplate,
  parseExcelRows,
  safeCell,
  type ExcelIssue,
  type ExcelParseResult,
} from '../../fields/excel.js';
import { FIELD_LIMITS, type FieldDefinition, type FieldSchemaDoc } from '../../fields/schema.js';
import { daysText, parseDays } from './days.js';
import {
  TRANSPORT_KINDS,
  TRANSPORT_LIMITS,
  TRANSPORT_STATUSES,
  type TransportKind,
  type TransportStatus,
} from './limits.js';
import { TRANSPORT_DEPARTURE_SCHEMA } from './schema.js';

/** The schema of a departure record with the own fields of the operator (never required) appended. */
export function departureSchemaWith(custom: readonly FieldDefinition[]): FieldSchemaDoc {
  const room = FIELD_LIMITS.fields - TRANSPORT_DEPARTURE_SCHEMA.fields.length;
  return { v: 1, fields: [...TRANSPORT_DEPARTURE_SCHEMA.fields, ...custom.slice(0, room)] };
}

export function departureExcelTemplate(custom: readonly FieldDefinition[], lang: 'uk' | 'en') {
  return buildExcelTemplate(departureSchemaWith(custom), lang);
}

export interface DepartureImportRow {
  row: number;
  route: string;
  stop: string;
  platform: string;
  /** Weekday mask; 0 for a one-date departure. */
  days: number;
  date: string | null;
  time: string;
  arrive: string;
  /** `null` = the cell is empty: a new departure is `scheduled`, a stored one keeps its status. */
  status: TransportStatus | null;
  delayMin: number | null;
  note: string;
  carrier: string;
  kind: TransportKind | null;
  destination: string;
  extra: Record<string, string | number | null>;
}
export interface TransportIssue extends Omit<ExcelIssue, 'code'> {
  code: string;
}
export interface DepartureParseResult extends Omit<ExcelParseResult, 'records' | 'errors'> {
  departures: DepartureImportRow[];
  errors: TransportIssue[];
}

interface RouteFacts {
  carrier: string;
  kind: TransportKind | null;
  destination: string;
}

/**
 * Rows of a matrix as departures. Every bad row is listed (number and field) and then NO departure is returned
 * (all or nothing). Two rows of one route that name different carriers, kinds or destinations are `route_conflict`.
 */
export function parseDepartureMatrix(
  custom: readonly FieldDefinition[],
  matrix: readonly (readonly unknown[])[],
): DepartureParseResult {
  const res = parseExcelRows(departureSchemaWith(custom), matrix, {
    maxRows: TRANSPORT_LIMITS.importRows,
  });
  const { records, errors, ...rest } = res;
  const issues: TransportIssue[] = [...errors];
  const add = (e: TransportIssue) => {
    if (issues.length < 100) issues.push(e);
  };
  const facts = new Map<string, RouteFacts>();
  const rows: DepartureImportRow[] = [];
  for (const { row, values } of records) {
    const num = (k: string) => (typeof values[k] === 'number' ? (values[k] as number) : null);
    const str = (k: string) => (typeof values[k] === 'string' ? (values[k] as string) : '');
    const extra: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(values)) if (k.startsWith('x_')) extra[k] = v;
    const daysRaw = str('days');
    const days = daysRaw === '' ? 0 : parseDays(daysRaw);
    const date = str('date') === '' ? null : str('date');
    if (days === null) add({ row, key: 'days', code: 'bad_days' });
    else if (days > 0 === (date !== null)) add({ row, key: 'days', code: 'days_or_date' });
    const delayMin = num('delay');
    let status = TRANSPORT_STATUSES.includes(values.status as TransportStatus)
      ? (values.status as TransportStatus)
      : null;
    // A delay without a status is a delayed departure; a delay beside another status is a mistake of the file.
    if (delayMin !== null && status === null) status = 'delayed';
    else if (delayMin !== null && status !== 'delayed') {
      add({ row, key: 'delay', code: 'delay_status' });
    }
    if (status === 'delayed' && delayMin === null)
      add({ row, key: 'delay', code: 'delay_required' });
    const kind = TRANSPORT_KINDS.includes(values.kind as TransportKind)
      ? (values.kind as TransportKind)
      : null;
    const r: DepartureImportRow = {
      row,
      route: String(values.route),
      stop: String(values.stop),
      platform: str('platform'),
      days: days ?? 0,
      date,
      time: String(values.time),
      arrive: str('arrival'),
      status,
      delayMin,
      note: str('note'),
      carrier: str('carrier'),
      kind,
      destination: str('destination'),
      extra,
    };
    // A route is described by the rows that give a carrier, a kind or a destination; they must agree.
    const key = r.route.toLowerCase();
    const prev = facts.get(key);
    const given: RouteFacts = { carrier: r.carrier, kind: r.kind, destination: r.destination };
    if (prev) {
      for (const f of ['carrier', 'kind', 'destination'] as const) {
        const a = prev[f];
        const b = given[f];
        if (b !== null && b !== '' && a !== null && a !== '' && a !== b) {
          add({ row, key: f, code: 'route_conflict' });
        }
      }
      facts.set(key, {
        carrier: prev.carrier || r.carrier,
        kind: prev.kind ?? r.kind,
        destination: prev.destination || r.destination,
      });
    } else facts.set(key, given);
    rows.push(r);
  }
  issues.sort((a, b) => a.row - b.row);
  return { ...rest, errors: issues, departures: issues.length > 0 ? [] : rows };
}

export interface ExportDeparture {
  route: string;
  stop: string;
  platform: string;
  days: number;
  date: string | null;
  time: string;
  arrive: string;
  status: TransportStatus;
  delayMin: number | null;
  note: string;
  carrier: string;
  kind: TransportKind;
  destination: string;
  extra: Record<string, unknown>;
}

/** The matrix of an export: every text goes through `safeCell` (a formula never survives as one). */
export function departureExportMatrix(
  custom: readonly FieldDefinition[],
  rows: readonly ExportDeparture[],
  lang: 'uk' | 'en',
): string[][] {
  const schema = departureSchemaWith(custom);
  const head = schema.fields.map((f) => safeCell(f.label[lang]));
  const optionLabel = (f: FieldDefinition, v: string) =>
    f.options?.find((o) => o.value === v)?.label[lang] ?? v;
  const body = rows.map((s) =>
    schema.fields.map((f) => {
      const byKey: Record<string, unknown> = {
        route: s.route,
        stop: s.stop,
        platform: s.platform,
        days: s.days > 0 ? daysText(s.days, lang) : '',
        date: s.date ?? '',
        time: s.time,
        arrival: s.arrive,
        status: s.status,
        delay: s.delayMin,
        note: s.note,
        carrier: s.carrier,
        kind: s.kind,
        destination: s.destination,
      };
      const raw = f.key in byKey ? byKey[f.key] : s.extra[f.key];
      const text = raw === null || raw === undefined ? '' : String(raw);
      return safeCell(f.type === 'select' ? optionLabel(f, text) : text);
    }),
  );
  return [head, ...body];
}
