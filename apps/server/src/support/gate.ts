// A cap on the uploads decoded at the same time (ADR 0047). A message with files is up to ~8.4 MiB of
// base64 text that becomes up to 6 MiB of bytes; many of those at once would eat the memory of the
// process, whoever sends them. Past the cap a request is refused at once with 503 and Retry-After
// instead of queueing a body in memory.
import { PublicAppError } from '../http-errors.js';

export const MAX_PARALLEL_UPLOADS = 3;
const RETRY_AFTER_SEC = 5;

export class UploadGate {
  private busy = 0;

  constructor(private readonly max: number = MAX_PARALLEL_UPLOADS) {}

  /** Takes a slot or throws 503; the returned function gives the slot back (once). */
  enter(): () => void {
    if (this.busy >= this.max) {
      throw new PublicAppError(
        503,
        'support_busy',
        'Сервер зараз приймає багато файлів. Спробуйте за кілька секунд',
        { retryAfterSec: RETRY_AFTER_SEC },
      );
    }
    this.busy += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.busy -= 1;
    };
  }

  get inUse(): number {
    return this.busy;
  }
}

/** One gate for the whole process: the cabinet and the team share the same memory. */
export const sharedUploadGate = new UploadGate();

/** Runs `work` holding a slot, only when there is something to decode. */
export async function gated<T>(
  gate: UploadGate,
  hasFiles: boolean,
  work: () => Promise<T>,
): Promise<T> {
  if (!hasFiles) return work();
  const release = gate.enter();
  try {
    return await work();
  } finally {
    release();
  }
}
