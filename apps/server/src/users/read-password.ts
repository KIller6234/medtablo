// Reads a new password without echoing it. On a terminal it is asked twice; piped input is the
// first line of stdin.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export async function readNewPassword(
  input: NodeJS.ReadableStream & { isTTY?: boolean },
  prompt: NodeJS.WritableStream,
): Promise<string> {
  const tty = input.isTTY === true;
  // readline echoes what is typed to its output: give it one that swallows everything.
  const mute = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input, output: mute, terminal: tty });
  rl.on('SIGINT', () => {
    rl.close();
    process.exit(130);
  });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (label: string): Promise<string> => {
    if (tty) prompt.write(label);
    const next = await lines.next();
    if (tty) prompt.write('\n');
    return next.done ? '' : next.value;
  };
  try {
    const password = await ask('New password: ');
    if (tty && (await ask('Repeat it: ')) !== password) throw new Error('Passwords do not match');
    return password;
  } finally {
    rl.close();
  }
}
