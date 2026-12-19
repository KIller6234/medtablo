// The body of `send-test-mail` (docs/CLI.md): one mail through the configured SMTP server. The
// password comes only from the environment; the output carries no address in full and no secret.
import { loadConfig, type SmtpConfig } from '../config.js';
import { MailDeliveryError, maskEmail, SmtpTransport, type MailTransport } from './transport.js';

const USAGE = 'Usage: send-test-mail --to <email>   (SMTP_* settings come from the environment)';

export async function runTestMail(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  print: (line: string) => void,
  createTransport: (smtp: SmtpConfig, isProduction: boolean) => MailTransport = (
    smtp,
    isProduction,
  ) => new SmtpTransport(smtp, { isProduction }),
): Promise<number> {
  const [flag, to, ...rest] = args;
  if (flag !== '--to' || !to || !/^[^\s@,;<>"]+@[^\s@,;<>"]+$/.test(to) || rest.length > 0) {
    print(USAGE);
    return 2;
  }
  const config = loadConfig(env);
  if (!config.smtp) {
    print('SMTP is not configured: set SMTP_HOST and SMTP_FROM');
    return 3;
  }
  const { host, port } = config.smtp;
  print(`Sending to ${maskEmail(to)} through ${host}:${port} ...`);
  try {
    await createTransport(config.smtp, config.isProduction).send({
      to,
      subject: 'МедТабло: тестовий лист',
      text: 'Це тестовий лист системи МедТабло. Якщо ви його отримали, відправлення пошти працює.',
      kind: 'invitation',
    });
  } catch (err) {
    const reason = err instanceof MailDeliveryError ? err.message : 'mail delivery failed';
    print(reason);
    return 1;
  }
  print(
    'The server accepted the mail. Check the inbox (and spam) and the SPF, DKIM, DMARC headers.',
  );
  return 0;
}
