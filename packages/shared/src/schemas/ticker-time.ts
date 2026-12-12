/**
 * Wall-clock time of Kyiv for the ticker period (task D1). The admin enters "YYYY-MM-DDTHH:mm" in
 * Kyiv time whatever the zone of the browser; the server and the board work with instants.
 */
export const TICKER_WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

function makeFormat(zone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
let format: Intl.DateTimeFormat | undefined;
function kyivFormat(): Intl.DateTimeFormat {
  if (!format) {
    try {
      format = makeFormat('Europe/Kyiv');
    } catch {
      format = makeFormat('Europe/Kiev'); // older ICU name
    }
  }
  return format;
}

/** Kyiv wall time of an instant, "YYYY-MM-DDTHH:mm". */
export function instantToKyivWall(ms: number): string {
  const p: Record<string, string> = {};
  for (const part of kyivFormat().formatToParts(new Date(ms))) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

const HOUR = 3_600_000;

/**
 * The instant of a Kyiv wall time, or null when it is not a real date. A wall time that does not
 * exist (spring forward gap) moves forward; one that happens twice (autumn) is the first occurrence.
 */
export function kyivWallToInstant(wall: string): number | null {
  const m = TICKER_WALL_RE.exec(wall);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  if (y < 2000 || h > 23 || mi > 59) return null;
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(guess);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  const wallOfGuess = wall;
  // Kyiv is UTC+2 or UTC+3: try summer first (the earlier instant), then winter.
  const valid = [guess - 3 * HOUR, guess - 2 * HOUR].filter(
    (t) => instantToKyivWall(t) === wallOfGuess,
  );
  return valid.length > 0 ? Math.min(...valid) : guess - 2 * HOUR;
}

/** Whether a ticker window (ISO instants, both optional) contains `nowMs`: start in, end out. */
export function tickerActive(
  w: { from?: string | undefined; to?: string | undefined },
  nowMs: number,
): boolean {
  const from = w.from ? Date.parse(w.from) : Number.NaN;
  const to = w.to ? Date.parse(w.to) : Number.NaN;
  if (!Number.isNaN(from) && nowMs < from) return false;
  if (!Number.isNaN(to) && nowMs >= to) return false;
  return true;
}
