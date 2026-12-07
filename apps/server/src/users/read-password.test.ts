import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { readNewPassword } from './read-password.js';

function run(text: string, isTTY: boolean) {
  const input = Object.assign(new PassThrough(), { isTTY, setRawMode: () => undefined });
  const output = new PassThrough();
  let shown = '';
  output.on('data', (d: Buffer) => (shown += d.toString()));
  const result = readNewPassword(input, output);
  input.end(text);
  return { result, shown: () => shown };
}

describe('readNewPassword', () => {
  it('takes the first line of piped input', async () => {
    const r = run('Piped-Secret-Pass\n', false);
    await expect(r.result).resolves.toBe('Piped-Secret-Pass');
    expect(r.shown()).toBe('');
  });

  it('on a terminal asks twice and never echoes the password', async () => {
    const r = run('Typed-Secret-Pass\rTyped-Secret-Pass\r', true);
    await expect(r.result).resolves.toBe('Typed-Secret-Pass');
    expect(r.shown()).toContain('Repeat it');
    expect(r.shown()).not.toContain('Secret');
  });

  it('refuses two different entries', async () => {
    const r = run('Typed-Secret-Pass\rTyped-Other-Pass1\r', true);
    await expect(r.result).rejects.toThrow(/do not match/);
  });
});
