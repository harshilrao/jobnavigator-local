import './config/runtimeEnv';
import { connectDB, closeDB } from './config/mongodb';
import { getEnv } from './config/env';
import { startGmailScheduler } from './modules/applications/gmail.service';

const env = getEnv();

async function start(): Promise<void> {
  // Some routers read and cache the environment during module initialization.
  const { createApp } = await import('./app');
  await connectDB();
  const stopGmailScheduler = startGmailScheduler();
  const app = createApp();

  const server = app.listen(env.PORT, '127.0.0.1', () => {
    // eslint-disable-next-line no-console
    console.log(`[api] listening on http://localhost:${env.PORT} · FCC ${env.FCC_PROXY_ENABLED ? 'enabled' : 'disabled'}`);
  });

  const shutdown = async (signal: string): Promise<void> => {
    // eslint-disable-next-line no-console
    console.log(`[api] ${signal} received, shutting down...`);
    const gmailStopped = stopGmailScheduler();
    return new Promise<void>((resolve) => {
      server.close(() => {
        // eslint-disable-next-line no-console
        console.log('[api] HTTP server closed');
        resolve();
      });
    })
    .then(() => gmailStopped)
    .then(() => closeDB())
      .then(() => {
        // eslint-disable-next-line no-console
        console.log('[api] shutdown complete');
        process.exit(0);
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[api] shutdown error:', err);
        process.exit(1);
      });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

start().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error('[api] failed to start:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason: unknown) => {
  // eslint-disable-next-line no-console
  console.error('[api] UNHANDLED REJECTION:', reason);
});
process.on('uncaughtException', (err: Error) => {
  // eslint-disable-next-line no-console
  console.error('[api] UNCAUGHT EXCEPTION:', err);
});
