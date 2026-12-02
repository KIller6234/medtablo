// @vitest-environment node
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { buildExportMatrix, parseScheduleMatrix, type Doctor } from '@medtablo/shared';
import { readScheduleFile } from './readSheet.js';
import { buildXlsxBlob, exportFileName } from './writeSheet.js';

const floors = [
  { id: 'f1', number: 1 },
  { id: 'f2', number: 2 },
];
const doc = (over: Partial<Doctor>): Doctor => ({
  id: 'd',
  floorId: 'f1',
  spec: 'Терапевт',
  name: 'Іваненко Іван',
  cabinet: '5',
  hours: ['08:00–14:00', '', '', '', ''],
  note: '',
  isOff: false,
  sortOrder: 0,
  ...over,
});
const toBytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

describe('exportFileName', () => {
  it('uses the local date and no personal data', () => {
    expect(exportFileName(new Date(2026, 11, 1))).toBe('medtablo-schedule-2026-12-01.xlsx');
  });
});

describe('xlsx export', () => {
  const docs = [
    doc({ id: 'a', note: 'Каб. 5', isOff: true }),
    doc({
      id: 'b',
      floorId: 'f2',
      name: 'Петренко П.',
      cabinet: '28 а',
      hours: ['', '09:00–13:00', '', '', '17:00–19:30'],
    }),
    doc({ id: 'c', name: '=1+1', spec: '@SUM(A1)', cabinet: '+380', note: '-5' }),
  ];

  it('round-trips through the import reader and the parser (lossless)', async () => {
    const blob = await buildXlsxBlob(buildExportMatrix(docs, floors));
    const file = new File([await toBytes(blob)], 'x.xlsx');
    const r = await readScheduleFile(file);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const direct = parseScheduleMatrix(buildExportMatrix(docs, floors));
    expect(r.result.errors).toEqual([]);
    expect(r.result.rows).toEqual(direct.rows);
    expect(r.result.rows).toHaveLength(3);
  });

  it('writes only string cells and no formulas (formula injection)', async () => {
    const blob = await buildXlsxBlob(buildExportMatrix(docs, floors));
    const files = unzipSync(await toBytes(blob));
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']!);
    expect(sheet).not.toMatch(/<f[ >]/);
    expect(sheet).not.toMatch(/<c [^>]*t="n"/);
    expect(sheet).toMatch(/t="s"|t="inlineStr"/);
    const all = Object.entries(files)
      .map(([k, v]) => (k.endsWith('.xml') ? strFromU8(v) : ''))
      .join('\n');
    expect(all).toContain('=1+1');
    expect(all).toContain('@SUM(A1)');
  });

  it('names the sheet «Розклад»', async () => {
    const files = unzipSync(
      await toBytes(await buildXlsxBlob(buildExportMatrix([doc({})], floors))),
    );
    expect(strFromU8(files['xl/workbook.xml']!)).toContain('name="Розклад"');
  });
});

describe('big export under a CSP without worker-src (review: blob Workers)', () => {
  const realWorker = (globalThis as { Worker?: unknown }).Worker;
  afterEach(() => {
    (globalThis as { Worker?: unknown }).Worker = realWorker;
  });

  it("writes 1700 doctors (sheet above fflate's 160 KB threshold) without a Worker", async () => {
    (globalThis as { Worker?: unknown }).Worker = class {
      constructor() {
        throw new Error('a Web Worker was created: blocked by the production CSP');
      }
    };
    const many = Array.from({ length: 1700 }, (_v, i) =>
      doc({
        id: `d${i}`,
        name: `Лікар Номер${i} Іванович`,
        note: `Примітка ${'ж'.repeat(60)} ${i}`,
        hours: ['08:00–14:00', '08:00–14:00', '08:00–14:00', '08:00–14:00', '08:00–14:00'],
      }),
    );
    const bytes = await toBytes(await buildXlsxBlob(buildExportMatrix(many, floors)));
    const sheet = Object.entries(unzipSync(bytes)).find(([n]) => n.includes('sheet'))![1];
    expect(sheet.length).toBeGreaterThan(160 * 1024);
    const back = await readScheduleFile(new File([bytes as BlobPart], 'big.xlsx'));
    expect(back.ok && back.result.rows).toHaveLength(1700);
  });
});
