import { config } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Both entry points import this first, before any module can cache getEnv().
// Find the same workspace from src/config and dist/src/config, regardless of cwd.
function workspaceRoot() {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (dirname(dir) !== dir) {
    if (existsSync(join(dir, 'apps', 'api', 'package.json'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

const root = workspaceRoot();
config({ path: [join(root, '.env'), join(root, '.env.local')], override: true });
