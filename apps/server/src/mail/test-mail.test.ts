import { describe, expect, it, vi } from 'vitest';
import { runTestMail } from './test-mail.js';
import { MailDeliveryError } from './transport.js';

const env = {
  SMTP_HOST: 'mail.example.org',
  SMTP_PORT: '465',
  SMTP_USER: 'display@example.org',
  SMTP_PASS: 'S3cret-pass@',
  SMTP_FROM: 'display@example.org',
};
const run = async (args: string[], e: NodeJS.ProcessEnv, send = vi.fn()) => {
  const out: string[] = [];
  const code = await runTestMail(
    args,
    e,
    (line) => out.push(line),
    () => ({ send }),
  );
  return { code, out: out.join('\n'), send };
};

describe('test mail command', () => {
  it('sends to the given address and prints it masked', async () => {
    const r = await run(['--to', 'olena@example.org'], env);
    expect(r.code).toBe(0);
    expect(r.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'olena@example.org' }));
    expect(r.out).toContain('o***@example.org');
    expect(r.out).not.toContain('olena');
  });

  it.each([[[]], [['--to']], [['--to', 'not-an-address']], [['--password', 'x']]])(
    'answers the usage line to %j',
    async (args) => {
      const r = await run(args, env);
      expect(r.code).toBe(2);
      expect(r.send).not.toHaveBeenCalled();
    },
  );

  it('refuses without SMTP settings', async () => {
    const r = await run(['--to', 'olena@example.org'], {});
    expect(r.code).toBe(3);
    expect(r.send).not.toHaveBeenCalled();
  });

  it('prints only the code of a failure', async () => {
    const send = vi.fn().mockRejectedValue(new MailDeliveryError('EAUTH', 535));
    const r = await run(['--to', 'olena@example.org'], env, send);
    expect(r.code).toBe(1);
    expect(r.out).toContain('EAUTH 535');
    expect(r.out).not.toContain('S3cret');
    expect(r.out).not.toContain('olena');
  });
});
