// Test helper: a tiny in-process SMTP server (STARTTLS or implicit TLS) with a throwaway
// self-signed certificate made by openssl. Never used by the server itself.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

export function selfSignedCert(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'mt-smtp-'));
  try {
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
        ...['-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
        ...['-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')],
      ],
      { stdio: 'ignore' },
    );
    return {
      key: readFileSync(join(dir, 'key.pem'), 'utf8'),
      cert: readFileSync(join(dir, 'cert.pem'), 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface ReceivedMail {
  from: string;
  to: string[];
  data: string;
  secure: boolean;
  auth: { user: string; pass: string } | null;
}

export interface FakeSmtpOptions {
  key: string;
  cert: string;
  implicitTls?: boolean;
  /** false = the server does not offer STARTTLS. */
  startTls?: boolean;
  /** Reply to RCPT TO, e.g. `451 4.3.0 later` or `550 5.1.1 no such user`. */
  rcptReply?: () => string | undefined;
}

export async function startFakeSmtp(o: FakeSmtpOptions) {
  const mails: ReceivedMail[] = [];
  const commands: string[] = [];
  const sockets = new Set<net.Socket>();

  function serve(socket: net.Socket, secure: boolean, greet: boolean): void {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    let buffer = '';
    let mail = { from: '', to: [] as string[] };
    let auth: ReceivedMail['auth'] = null;
    let data: string[] | null = null;
    const reply = (line: string) => socket.write(`${line}\r\n`);
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8');
      let eol: number;
      while ((eol = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        if (data) {
          if (line === '.') {
            mails.push({ ...mail, data: data.join('\n'), secure, auth });
            data = null;
            reply('250 2.0.0 ok');
          } else data.push(line.startsWith('..') ? line.slice(1) : line);
          continue;
        }
        const verb = line.split(' ')[0]!.toUpperCase();
        commands.push(verb);
        if (verb === 'EHLO' || verb === 'HELO') {
          const caps = ['localhost', 'AUTH PLAIN'];
          if (!secure && o.startTls !== false) caps.push('STARTTLS');
          caps.forEach((c, i) => reply(`250${i === caps.length - 1 ? ' ' : '-'}${c}`));
        } else if (verb === 'STARTTLS' && o.startTls !== false) {
          reply('220 2.0.0 ready');
          socket.removeListener('data', onData);
          const upgraded = new tls.TLSSocket(socket, {
            isServer: true,
            key: o.key,
            cert: o.cert,
          });
          serve(upgraded, true, false);
          return;
        } else if (verb === 'AUTH') {
          const [, user = '', pass = ''] = Buffer.from(line.split(' ')[2] ?? '', 'base64')
            .toString('utf8')
            .split('\0');
          auth = { user, pass };
          reply('235 2.7.0 ok');
        } else if (verb === 'MAIL') {
          mail = { from: /<([^>]*)>/.exec(line)?.[1] ?? '', to: [] };
          reply('250 2.1.0 ok');
        } else if (verb === 'RCPT') {
          const refusal = o.rcptReply?.();
          if (refusal) reply(refusal);
          else {
            mail.to.push(/<([^>]*)>/.exec(line)?.[1] ?? '');
            reply('250 2.1.5 ok');
          }
        } else if (verb === 'DATA') {
          data = [];
          reply('354 go');
        } else if (verb === 'QUIT') {
          reply('221 2.0.0 bye');
          socket.end();
        } else if (verb === 'STARTTLS') reply('502 5.5.1 no');
        else reply('250 2.0.0 ok');
      }
    };
    socket.on('data', onData);
    if (greet) reply('220 localhost ESMTP');
  }

  const server = o.implicitTls
    ? tls.createServer({ key: o.key, cert: o.cert }, (s) => serve(s, true, true))
    : net.createServer((s) => serve(s, false, true));
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    mails,
    commands,
    async close(): Promise<void> {
      sockets.forEach((s) => s.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
