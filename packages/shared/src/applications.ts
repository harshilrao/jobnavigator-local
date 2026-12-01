import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-f]{24}$/i, 'Invalid ID');

export const RecordedApplicationStatusSchema = z.enum([
  'applied', 'assessment', 'interview', 'offer', 'accepted', 'rejected', 'withdrawn',
]);
export const ApplicationStatusSchema = z.enum([
  'queued', 'preparing', 'submitting', 'action_required', 'unconfirmed',
  ...RecordedApplicationStatusSchema.options,
]);
export type RecordedApplicationStatus = z.infer<typeof RecordedApplicationStatusSchema>;
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;
export type ApplicationProvider = 'greenhouse' | 'lever';

export const QueueApplicationSchema = z.object({
  resumeId: objectId,
  coverLetterId: objectId.optional(),
  generateCoverLetter: z.boolean().default(false),
});
export type QueueApplication = z.infer<typeof QueueApplicationSchema>;

export const RecordApplicationStatusSchema = z.object({
  status: RecordedApplicationStatusSchema,
});

export interface ApplicationEvent {
  status: ApplicationStatus;
  at: string;
  message: string;
}

export interface ApplicationView {
  jobId: string;
  title: string;
  company?: string;
  source: string;
  url?: string;
  provider?: ApplicationProvider;
  status: ApplicationStatus;
  resumeId?: string;
  coverLetterId?: string;
  updatedAt: string;
  timeline: ApplicationEvent[];
}

export interface ApplicationWorkspace {
  jobId: string;
  title: string;
  company?: string;
  source: string;
  url?: string;
  provider?: ApplicationProvider;
  unavailableReason?: string;
  application?: ApplicationView;
  documents: {
    id: string;
    type: 'resume' | 'cover-letter';
    templateName?: string;
    updatedAt: string;
  }[];
}
