import { describe, expect, it } from 'vitest';
import { createGate } from './gate.js';

describe('createGate', () => {
  it('lets in `max` holders and frees a place on release', () => {
    const gate = createGate(2);
    const a = gate.enter();
    const b = gate.enter();
    expect(a && b).toBeTruthy();
    expect(gate.enter()).toBeNull();
    a!();
    expect(gate.active).toBe(1);
    expect(gate.enter()).not.toBeNull();
  });

  it('a double release frees only one place', () => {
    const gate = createGate(1);
    const a = gate.enter()!;
    a();
    a();
    const b = gate.enter();
    expect(b).not.toBeNull();
    expect(gate.enter()).toBeNull();
  });
});
