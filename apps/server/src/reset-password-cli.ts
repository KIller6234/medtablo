// Server owner tool: `reset-password <login>`. The new password is typed at a hidden prompt (or
// piped on stdin); it is never an argument (visible in `ps` and shell history) and never printed.
import { createPrisma } from './db.js';
import { readNewPassword } from './users/read-password.js';
import { resetPasswordByLogin } from './users/reset-password.js';

const [login, ...extra] = process.argv.slice(2);

if (!login || extra.length > 0) {
  console.error('Usage: reset-password <login>   (the password is asked for, never an argument)');
  process.exit(2);
}

const db = createPrisma();
try {
  await resetPasswordByLogin(db, login, await readNewPassword(process.stdin, process.stderr));
  console.log('Password changed. All sessions of this user are signed out.');
} catch (err) {
  console.error('reset-password failed:', err instanceof Error ? err.message : 'unknown error');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
