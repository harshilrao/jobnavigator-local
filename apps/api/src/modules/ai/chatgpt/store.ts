import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { PlanOptions } from '@jobnavigator/shared';

export interface Session {
  access: string;
  refresh?: string;
  identity: string;
  scopes: string[];
  expires: number;
}
export interface Profile {
  id: string;
  client: string;
  subject?: string;
  email?: string;
  session?: Session;
  // Older profiles and access errors store a plain message.
  paused?: string | { usageLimit: true; message: string };
  options: PlanOptions;
}
export interface Accounts {
  active?: string;
  welcomed?: boolean;
  profiles: Profile[];
}
export const current = (data: Accounts) => data.profiles.find(p => p.id === data.active);
export const granted = (profile?: Profile) => !!profile?.session?.scopes.includes('chatgpt.tokens.use.direct');

const folder = join(homedir(), '.jobnavigator', 'chatgpt');
function location(owner: string) {
  if (!/^[a-f0-9]{24}$/i.test(owner)) throw new Error('Invalid account');
  return join(folder, owner + '.session');
}
const fileError = (e: unknown, code: string) => (e as NodeJS.ErrnoException)?.code === code;

// On Windows the Unix mode bits do not protect a file. Bind the contents to the
// signed-in Windows user with DPAPI. No tokens in command arguments or output logs.
async function protect(data: Buffer, encrypt: boolean): Promise<Buffer> {
  if (process.platform !== 'win32') return data;
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$outputBytes = [Security.Cryptography.ProtectedData]::' + (encrypt ? 'Protect' : 'Unprotect')
      + '($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($outputBytes))',
  ].join('\n');
  return new Promise((resolve, reject) => {
    const child = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 10000, stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '';
    const fail = () => reject(new Error('Local credential protection failed'));
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stdout.on('data', chunk => { output += chunk; });
    child.once('close', code => code === 0 && output ? resolve(Buffer.from(output, 'base64')) : fail());
    child.stdin.end(data.toString('base64'));
  });
}

export async function accounts(owner: string): Promise<Accounts> {
  let bytes: Buffer;
  try { bytes = await readFile(location(owner)); }
  catch (e) { if (fileError(e, 'ENOENT')) return { profiles: [] }; throw e; }
  return JSON.parse((await protect(bytes, false)).toString('utf8'));
}

// The API and worker are separate processes. Serialize writes (especially
// single-use refresh grants) and publish the complete replacement atomically.
async function locked<T>(path: string, operation: () => Promise<T>) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const lock = path + '.lock';
  const deadline = Date.now() + 45000;
  for (;;) {
    try {
      await writeFile(lock, '', { flag: 'wx', mode: 0o600 });
      break;
    } catch (error) {
      if (!fileError(error, 'EEXIST') || Date.now() >= deadline) throw error;
      const info = await stat(lock).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs > 120000) await unlink(lock).catch(() => {});
      await wait(150);
    }
  }
  try { return await operation(); }
  finally { await unlink(lock); }
}
export function hostId() {
  const path = join(folder, 'host');
  return locked(path, async () => {
    try { return await readFile(path, 'utf8'); }
    catch (error) { if (!fileError(error, 'ENOENT')) throw error; }
    const id = 'urn:uuid:' + randomUUID();
    await writeFile(path, id, { mode: 0o600, flag: 'wx' });
    return id;
  });
}

export function update<T>(owner: string, edit: (data: Accounts) => T | Promise<T>) {
  const path = location(owner);
  return locked(path, async () => {
    const data = await accounts(owner);
    const result = await edit(data);
    const bytes = await protect(Buffer.from(JSON.stringify(data)), true);
    const temp = path + '.' + randomUUID();
    try {
      await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
      await rename(temp, path);
    } finally { await unlink(temp).catch(() => {}); }
    return result;
  });
}
