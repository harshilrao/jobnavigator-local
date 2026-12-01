import { ScrapeSourceSchema, type ScrapeSourceAdapter, type ScrapeSourceDescriptor } from '@jobnavigator/shared';
import { createJobSpyAdapter, getJobSpyDescriptor, isJobSpySource } from './jobspy';

export function listAdapters(): ScrapeSourceDescriptor[] {
  return ScrapeSourceSchema.options.map(getJobSpyDescriptor);
}

export const isSourceSupported = isJobSpySource;

export function createAdapter(sourceId: string): ScrapeSourceAdapter | undefined {
  return isJobSpySource(sourceId) ? createJobSpyAdapter(sourceId) : undefined;
}

export type { ScrapeSourceAdapter, ScrapeSourceDescriptor };
