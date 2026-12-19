// Server owner tool: `npm run send-test-mail -- --to <email>` (docs/CLI.md).
import { runTestMail } from './mail/test-mail.js';

try {
  process.exitCode = await runTestMail(process.argv.slice(2), process.env, (line) =>
    console.log(line),
  );
} catch (err) {
  // loadConfig names the wrong variables, never their values.
  console.error('send-test-mail failed:', err instanceof Error ? err.message : 'unknown');
  process.exitCode = 1;
}
