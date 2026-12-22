// Checking and storing the logo bytes, shared by the cabinet and the superadmin (ADR 0016).
import { createHash, randomBytes } from 'node:crypto';
import { logoUrlOf, type LogoInfo, type LogoMime } from '@medtablo/shared';
import { AppError } from '../http-errors.js';
import type { LogoRefusal } from './image.js';
import { normalizeLogo, type LogoLogger, type NormalizeOptions } from './normalize.js';

const REFUSALS: Record<LogoRefusal, { status: number; message: string }> = {
  empty: { status: 400, message: 'Файл порожній' },
  too_large: { status: 413, message: 'Файл завеликий: не більше 1 МБ' },
  too_complex: {
    status: 400,
    message: 'Зображення занадто складне: спростіть його або зменште розміри',
  },
  unsupported_type: {
    status: 415,
    message: 'Непідтримуваний тип файлу: дозволені PNG, JPEG і WebP (SVG не підтримується)',
  },
  corrupt: { status: 400, message: 'Файл пошкоджений або не є зображенням' },
  dimensions: {
    status: 400,
    message: 'Розміри зображення завеликі: не більше 16 мегапікселів (наприклад, 4096×4096)',
  },
  animated: { status: 400, message: 'Анімовані зображення не підтримуються' },
};
const refusal = (r: LogoRefusal) =>
  new AppError(REFUSALS[r].status, `logo_${r}`, REFUSALS[r].message);

export const INFO = {
  mime: true,
  width: true,
  height: true,
  bytes: true,
  sha256: true,
  token: true,
  updatedAt: true,
} as const;
type Row = {
  token: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  updatedAt: Date;
};
export const infoOf = (row: Row | null): LogoInfo => ({
  logo: row
    ? {
        url: logoUrlOf(row.sha256, row.token),
        mime: row.mime as LogoMime,
        width: row.width,
        height: row.height,
        bytes: row.bytes,
        updatedAt: row.updatedAt.toISOString(),
      }
    : null,
});

/** Refuses a bad file; otherwise the columns to store, without the owner and the address token. */
export async function prepareLogo(
  input: Buffer,
  log?: LogoLogger,
  options: Omit<NormalizeOptions, 'log'> = {},
) {
  const result = await normalizeLogo(input, { ...options, log });
  if (!result.ok) throw refusal(result.reason);
  return {
    mime: result.mime,
    data: new Uint8Array(result.data),
    width: result.width,
    height: result.height,
    bytes: result.data.length,
    sha256: createHash('sha256').update(result.data).digest('hex'),
  };
}

type Prepared = Awaited<ReturnType<typeof prepareLogo>>;
type Fields = Prepared & { token: string };
/** The two calls `storeLogo` makes: met by the plain and by the tenant-scoped transaction. */
interface LogoWriter {
  organizationLogo: {
    findFirst(args: {
      where: { organizationId: string };
      select: typeof INFO;
    }): PromiseLike<Row | null>;
    upsert(args: {
      where: { organizationId: string };
      create: Fields & { organizationId: string };
      update: Fields;
      select: typeof INFO;
    }): PromiseLike<Row>;
  };
}

/** The same picture again changes nothing: `changed` is false and nothing is written. */
export async function storeLogo(tx: LogoWriter, organizationId: string, prepared: Prepared) {
  const prev = await tx.organizationLogo.findFirst({ where: { organizationId }, select: INFO });
  if (prev?.sha256 === prepared.sha256) return { row: prev, prev, changed: false };
  // A new address for every changed upload: unguessable, and a replaced logo has no old address.
  const fields = { ...prepared, token: randomBytes(16).toString('hex') };
  const row = await tx.organizationLogo.upsert({
    where: { organizationId },
    create: { organizationId, ...fields },
    update: fields,
    select: INFO,
  });
  return { row, prev, changed: true };
}
