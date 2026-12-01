/** Pads a number to two digits: 5 -> "05". */
export function pad2(n: number): string {
  return String(Math.trunc(n)).padStart(2, '0');
}

/** Formats minutes since midnight as "HH:MM". Throws on values outside 0..1439. */
export function formatMinutes(minutes: number): string {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1439) {
    throw new RangeError(`minutes out of range: ${minutes}`);
  }
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}
