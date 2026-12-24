// The template preview of the cabinet (ADR 0055) shows the same thirteen doctors as the demo seed: a copy in the
// shared package (the seed cannot be imported there), kept equal by this test.
import { PREVIEW_DOCTORS } from '../../../packages/shared/src/preview/medical-demo.js';
import { describe, expect, it } from 'vitest';
import { DEMO_DOCTORS } from './seed.js';

describe('the preview doctors', () => {
  it('are the demo doctors of the seed, row by row', () => {
    expect(PREVIEW_DOCTORS).toEqual(DEMO_DOCTORS);
  });
});
