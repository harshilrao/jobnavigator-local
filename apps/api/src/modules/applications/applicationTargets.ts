import type { ApplicationProvider } from '@jobnavigator/shared';

const greenhouseHosts = ['job-boards.greenhouse.io', 'boards.greenhouse.io', 'job-boards.eu.greenhouse.io', 'boards.eu.greenhouse.io'];
const leverHosts = ['jobs.lever.co', 'jobs.eu.lever.co'];

export interface ApplicationTarget {
  provider: ApplicationProvider;
  key: string;
  url: string;
}

export function publicUrl(value?: string): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch {
    // Invalid stored posting URLs are ignored.
  }
}

export function applicationTarget(value?: string): ApplicationTarget | undefined {
  const url = publicUrl(value);
  if (!url || url.protocol !== 'https:' || url.port) return;
  if (leverHosts.includes(url.hostname)) {
    const match = /^\/([\w-]+)\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\/(?:apply|thanks))?\/?$/i.exec(url.pathname);
    if (!match) return;
    const [, board, job] = match;
    url.pathname = `/${board}/${job}/apply`;
    url.hash = '';
    return { provider: 'lever', key: `lever:${url.hostname}:${board.toLowerCase()}:${job.toLowerCase()}`, url: url.href };
  }
  if (greenhouseHosts.includes(url.hostname)) {
    const match = /^\/([\w-]+)\/jobs\/(\d+)(?:\/apply)?\/?$/i.exec(url.pathname);
    if (!match) return;
    const [, board, job] = match;
    return { provider: 'greenhouse', key: `greenhouse:${board.toLowerCase()}:${job}`, url: url.href };
  }
}

export function providerHosts(target: ApplicationTarget): string[] {
  return target.provider === 'lever'
    ? [new URL(target.url).hostname, 'static.lever.co']
    : [...greenhouseHosts, 'boards-api.greenhouse.io', 'boards-api.eu.greenhouse.io', 'cdn.greenhouse.io', 'app.greenhouse.io'];
}
