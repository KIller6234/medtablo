import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { disconnectPrisma } from './db.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await buildApp({ config });

  if (config.sessionSecretIsEphemeral) {
    app.log.warn(
      'SESSION_SECRET is not set: using a random per-process secret (sessions reset on restart). Dev only.',
    );
  }

  let shuttingDown = false;
  const shutdown = async (reason: string, code: number): Promise<void> => {
    if (shuttingDown) return; // ignore repeated signals
    shuttingDown = true;
    app.log.info({ reason }, 'shutting down');
    // Hard stop if graceful close hangs (e.g. open keep-alive/WS connections).
    setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
    try {
      await app.close();
      await disconnectPrisma();
      process.exit(code);
    } catch (err) {
      app.log.error({ err }, 'shutdown failed');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  process.on('SIGINT', () => void shutdown('SIGINT', 0));
  process.on('unhandledRejection', (err) => {
    app.log.fatal({ err }, 'unhandled rejection');
    void shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (err) => {
    app.log.fatal({ err }, 'uncaught exception');
    void shutdown('uncaughtException', 1);
  });

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err: unknown) => {
  // Config errors contain variable names only, never values.
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
