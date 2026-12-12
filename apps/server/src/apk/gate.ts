// A counting gate: at most `max` holders at once. `enter` returns a release function (safe to call
// twice) or null when the gate is full. Used for the concurrent downloads and the single upload.
export interface Gate {
  enter(): (() => void) | null;
  readonly active: number;
}

export function createGate(max: number): Gate {
  let active = 0;
  return {
    enter() {
      if (active >= max) return null;
      active += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        active -= 1;
      };
    },
    get active() {
      return active;
    },
  };
}
