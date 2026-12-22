import './config/runtimeEnv';
import { setTimeout as delay } from 'node:timers/promises';
import { getEnv } from './config/env';
import { closeDB, connectDB, isDBConnected } from './config/mongodb';
import { processApplicationStep } from './modules/applications/run.worker';

let stopped = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopped = true; });

async function main() {
  await connectDB();
  if (!isDBConnected()) throw new Error('Application worker requires MongoDB.');
  process.stdout.write(`[worker] ready · FCC ${getEnv().FCC_PROXY_ENABLED ? 'enabled' : 'disabled'}\n`);
  try {
    while (!stopped) {
      try {
        const worked = await processApplicationStep();
        if (process.argv.includes('--once')) return;
        if (!worked) await delay(2000);
      } catch {
        if (process.argv.includes('--once')) throw new Error('Worker step failed');
        process.stderr.write('[worker] Cannot poll application runs. Retrying in five seconds.\n');
        await delay(5000);
      }
    }
  } finally {
    await closeDB();
  }
}

main().catch(() => {
  process.stderr.write('[worker] Could not start. Check the database settings.\n');
  process.exitCode = 1;
});
