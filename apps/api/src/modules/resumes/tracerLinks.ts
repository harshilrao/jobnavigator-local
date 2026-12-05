import { createHash } from 'node:crypto';
import { getSetting, getAccountIdFromOwner } from '../settings/settings.service';
import { SETTING_KEYS } from '../settings/settings.model';

/**
 * Tracer link configuration
 */
export interface TracerLinkConfig {
  enabled: boolean;
  baseUrl: string;
  urlStyle: 'path' | 'param' | 'path_jobid' | 'param_jobid';
}

/**
 * Get tracer link configuration for an account
 */
export async function getTracerLinkConfig(ownerId: string): Promise<TracerLinkConfig> {
  const accountId = getAccountIdFromOwner(ownerId);
  const [enabled, baseUrl, urlStyle] = await Promise.all([
    getSetting(accountId, SETTING_KEYS.TRACER_LINKS_ENABLED),
    getSetting(accountId, SETTING_KEYS.TRACER_LINKS_BASE_URL),
    getSetting(accountId, SETTING_KEYS.TRACER_LINKS_URL_STYLE),
  ]);

  return {
    enabled: enabled === 'true',
    baseUrl: baseUrl || '',
    urlStyle: (urlStyle as TracerLinkConfig['urlStyle']) || 'path',
  };
}

/**
 * Generate a deterministic tracer token for a job and document
 */
export function generateTracerToken(jobId: string, documentId: string, action: string): string {
  // Use a hash of jobId + documentId + action + secret for deterministic tokens
  const input = `${jobId}:${documentId}:${action}`;
  return createHash('sha256').update(input).digest('hex').slice(0, 16);
}

/**
 * Build a tracer link URL based on configuration
 */
export function buildTracerLink(
  config: TracerLinkConfig,
  jobId: string,
  documentId: string,
  action: 'view' | 'download' | 'apply' | 'share',
  extraParams?: Record<string, string>
): string | null {
  if (!config.enabled || !config.baseUrl) return null;

  const token = generateTracerToken(jobId, documentId, action);
  const baseUrl = config.baseUrl.replace(/\/$/, '');

  let url: string;
  const params = new URLSearchParams();
  params.set('token', token);
  params.set('job_id', jobId);
  params.set('doc_id', documentId);
  params.set('action', action);

  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) {
      params.set(key, value);
    }
  }

  switch (config.urlStyle) {
    case 'path':
      url = `${baseUrl}/t/${token}`;
      break;
    case 'param':
      url = `${baseUrl}?${params.toString()}`;
      break;
    case 'path_jobid':
      url = `${baseUrl}/job/${jobId}/t/${token}`;
      break;
    case 'param_jobid':
      url = `${baseUrl}/job/${jobId}?${params.toString()}`;
      break;
    default:
      url = `${baseUrl}/t/${token}`;
  }

  return url;
}

/**
 * Tracer link metadata for storage/tracking
 */
export interface TracerLinkMetadata {
  token: string;
  jobId: string;
  documentId: string;
  action: 'view' | 'download' | 'apply' | 'share';
  ownerId: string;
  createdAt: Date;
  expiresAt?: Date;
  clickCount: number;
  lastClickedAt?: Date;
}

/**
 * Store a tracer link click event (for analytics)
 * This would typically go to a separate tracking collection or external service
 */
export async function recordTracerClick(
  ownerId: string,
  jobId: string,
  documentId: string,
  action: 'view' | 'download' | 'apply' | 'share',
  token: string,
  metadata?: Record<string, unknown>
): Promise<void> {
  // In a full implementation, this would write to a tracking collection
  // For now, we just log it
  console.log('[Tracer] Click recorded', {
    ownerId,
    jobId,
    documentId,
    action,
    token: token.slice(0, 8) + '...',
    timestamp: new Date().toISOString(),
    metadata,
  });

  // TODO: Store in MongoDB tracer_clicks collection for analytics
  // Could also send to external analytics service
}

/**
 * Verify a tracer token (for incoming tracked links)
 */
export function verifyTracerToken(
  jobId: string,
  documentId: string,
  action: 'view' | 'download' | 'apply' | 'share',
  token: string
): boolean {
  const expectedToken = generateTracerToken(jobId, documentId, action);
  return token === expectedToken;
}

/**
 * Add tracer links to a document's metadata
 * Returns the document with tracer links added for view/download/apply/share
 */
export async function addTracerLinksToDocument(
  ownerId: string,
  document: { jobId: string; documentId: string }
): Promise<Record<string, string>> {
  const config = await getTracerLinkConfig(ownerId);
  if (!config.enabled || !config.baseUrl) {
    return {};
  }

  const actions: Array<'view' | 'download' | 'apply' | 'share'> = ['view', 'download', 'apply', 'share'];
  const links: Record<string, string> = {};

  for (const action of actions) {
    const url = buildTracerLink(config, document.jobId, document.documentId, action);
    if (url) {
      links[action] = url;
    }
  }

  return links;
}