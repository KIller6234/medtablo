/**
 * The last known `serverTime - deviceNow`, for code outside React (nightly reload window). The
 * session writes it on every fresh answer; offline it stays, so the clock keeps going from the
 * device clock with the last offset.
 */
let offsetMs = 0;
export const setClockOffset = (ms: number): void => {
  offsetMs = ms;
};
export const serverNow = (): number => Date.now() + offsetMs;
