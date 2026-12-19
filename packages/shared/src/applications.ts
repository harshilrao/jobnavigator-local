import { z } from 'zod';

export const RecordedApplicationStatusSchema = z.enum([
  'applied', 'assessment', 'interview', 'offer', 'accepted', 'rejected', 'withdrawn',
]);
export const ApplicationStatusSchema = z.enum([
  'saved', 'queued', 'preparing', 'ready_for_review', 'submitting', 'action_required', 'unconfirmed',
  ...RecordedApplicationStatusSchema.options,
]);
export type RecordedApplicationStatus = z.infer<typeof RecordedApplicationStatusSchema>;
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;
export type ApplicationProvider = 'greenhouse' | 'lever';

export const RecordApplicationStatusSchema = z.object({
  status: RecordedApplicationStatusSchema,
  confirmedSubmission: z.literal(true).optional(),
});

export const ApplicationDraftSchema = z.object({
  status: z.enum(['saved', 'preparing', 'ready_for_review']),
  resumeId: z.string().regex(/^[a-f0-9]{24}$/i).nullable(),
  coverLetterId: z.string().regex(/^[a-f0-9]{24}$/i).nullable(),
  notes: z.string().trim().max(4000),
  answers: z.string().trim().max(8000),
});
export type ApplicationDraft = z.infer<typeof ApplicationDraftSchema>;

export const ApplicationContactSchema = z.object({
  fullName: z.string().trim().min(1).max(160).optional(),
  email: z.string().trim().email().max(160).optional(),
  phone: z.string().trim().min(1).max(160).optional(),
}).strict().refine(contact => Object.values(contact).some(Boolean));
export type ApplicationContact = z.infer<typeof ApplicationContactSchema>;
export interface ApplicationAssistView {
  state: 'review' | 'manual' | 'closed';
  filled: Array<keyof ApplicationContact>;
  skipped: Array<keyof ApplicationContact>;
}

export interface ApplicationEvent {
  status: ApplicationStatus;
  at: string;
  message: string;
  sourceUrl?: string;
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
  notes?: string;
  answers?: string;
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
  assistUrl?: string;
  resumeContact?: ApplicationContact;
  application?: ApplicationView;
  documents: {
    id: string;
    type: 'resume' | 'cover-letter';
    templateName?: string;
    fileName?: string;
    updatedAt: string;
  }[];
}
