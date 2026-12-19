import { Router, type RequestHandler } from 'express';
import { requireAuth } from '../auth/auth.middleware';
import { AuthenticatedRequest } from '../auth/auth.middleware';
import {
  listResumeTemplates,
  listCoverLetterTemplates,
  createResumeTemplate,
  createCoverLetterTemplate,
  updateResumeTemplate,
  updateCoverLetterTemplate,
  deleteResumeTemplate,
  deleteCoverLetterTemplate,
  getResumeTemplate,
  getCoverLetterTemplate,
  approveGeneratedDocument,
  exportGeneratedDocument,
  listGeneratedDocuments,
  getGeneratedDocument,
  previewGeneratedDocument,
  deleteGeneratedDocument,
  getResumeRevisions,
} from './resume.service';
import {
  getResumeWatch,
  tailorUploadedResume,
  launchTailorResume,
  isTailoringInFlight,
  generateCoverLetterDraft,
  launchGenerateCoverLetter,
  isGeneratingInFlight,
} from './tailor';
import { cleanupOldJobs, getJobByRunId } from '../jobs/monitor';
import { CanonicalResumeSchema } from '@jobnavigator/shared';
import { getVoicePresets } from '../settings/settings.service';
import { z } from 'zod';
import { GeneratedDocument } from './resume.model';
import { resumeSectionEditSchema, suggestResumeSectionEdit } from './tailor/resumeSectionEdit';
import { resumeSkillCategoryInput, suggestResumeSkillCategories } from './tailor/resumeSkillCategories';
import { LLMError, ModelReplyError } from '../ai/llm/llmClient';
import { ResumeIntegrityError } from './resumeValidation';
import { AutopilotError, controlAutopilot, getAutopilot, startAutopilot } from './autopilot/service';

const router = Router();
const objectId = z.string().regex(/^[0-9a-f]{24}$/i, 'Invalid ID');

// All routes require authentication
router.use(requireAuth);

const autopilotCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), draft: CanonicalResumeSchema, terms: z.array(z.string().max(80)).max(500).default([]) }),
  z.object({ action: z.enum(['pause', 'resume', 'stop']), runId: z.string().uuid() }),
]);

const handleAutopilot: RequestHandler = async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const ownerId = req.user!.id;
  const id = req.params.id;
  res.setHeader('Cache-Control', 'no-store');
  if (!objectId.safeParse(id).success) {
    res.status(400).json({ error: 'Invalid draft ID.' });
    return;
  }
  try {
    if (req.method === 'GET') {
      res.json(await getAutopilot(ownerId, id));
      return;
    }
    const parsed = autopilotCommand.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Check the draft and Autopilot command.' });
      return;
    }
    const command = parsed.data;
    const snapshot = command.action === 'start'
      ? await startAutopilot(ownerId, id, command.draft, command.terms)
      : await controlAutopilot(ownerId, id, command.runId, command.action);
    res.json(snapshot);
  } catch (error) {
    if (error instanceof AutopilotError) res.status(error.status).json({ error: error.message });
    else res.status(500).json({ error: 'Could not update Autopilot. Check the database and try again.' });
  }
};
router.route('/generated/:id/autopilot').get(handleAutopilot).post(handleAutopilot);

router.post('/generated/:id/skill-categories', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const input = resumeSkillCategoryInput.safeParse(req.body);
  if (!objectId.safeParse(req.params.id).success || !input.success) {
    res.status(400).json({ error: 'Enter between 1 and 160 skills to categorize.' });
    return;
  }
  const ownerId = req.user!.id;
  try {
    const draft = await GeneratedDocument.exists({ _id: req.params.id, ownerId, type: 'resume', status: 'draft' });
    if (!draft) {
      res.status(404).json({ error: 'Resume draft not found.' });
      return;
    }
    res.json({ skills: await suggestResumeSkillCategories(ownerId, input.data.skills, input.data.context) });
  } catch (error) {
    const status = error instanceof ModelReplyError ? 422 : error instanceof LLMError ? 503 : 502;
    res.status(status).json({ error: 'Could not categorize skills. Try again or review your current categories.' });
  }
}) as RequestHandler);

router.post('/generated/:id/section-suggestion', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = resumeSectionEditSchema.safeParse(req.body);
  if (!objectId.safeParse(req.params.id).success || !parsed.success) {
      res.status(400).json({ error: 'Choose a section and check your selected keywords or wording.' });
    return;
  }
  const ownerId = req.user!.id;
  try {
    const draft = await GeneratedDocument.exists({ _id: req.params.id, ownerId, type: 'resume', status: 'draft' });
    if (!draft) {
      res.status(404).json({ error: 'Resume draft not found.' });
      return;
    }
    const suggestion = await suggestResumeSectionEdit(ownerId, parsed.data);
    if (suggestion.error) {
      res.status(422).json(suggestion);
      return;
    }
    res.json(suggestion);
  } catch (error) {
    if (error instanceof ModelReplyError) {
      res.status(422).json({ error: 'The model returned unusable wording. Try a smaller section or edit the current wording directly.' });
      return;
    }
    if (error instanceof LLMError) {
      const message = error.provider === 'ollama'
        ? 'Ollama could not draft the wording. Check that it is running and that the model selected for resume tailoring is installed.'
        : 'Your resume-tailoring AI provider could not complete the request. Check its model and credentials in Settings.';
      res.status(503).json({ error: message });
      return;
    }
    res.status(502).json({ error: 'Could not draft the wording. You can edit the current wording directly.' });
  }
}) as RequestHandler);

/**
 * GET /api/resumes/templates/resume
 * List resume templates
 */
router.get('/templates/resume', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const templates = await listResumeTemplates(req.user!.id);
  res.json(templates);
}) as RequestHandler);

/**
 * GET /api/resumes/templates/cover-letter
 * List cover letter templates
 */
router.get('/templates/cover-letter', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const templates = await listCoverLetterTemplates(req.user!.id);
  res.json(templates);
}) as RequestHandler);

/**
 * POST /api/resumes/templates/resume
 * Create a custom resume template
 */
const createResumeTemplateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  htmlTemplate: z.string().min(1),
  cssTemplate: z.string().min(1),
  isDefault: z.boolean().optional(),
});

router.post('/templates/resume', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = createResumeTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
    return;
  }
  const template = await createResumeTemplate(req.user!.id, parsed.data);
  res.status(201).json(template);
}) as RequestHandler);

/**
 * POST /api/resumes/templates/cover-letter
 * Create a custom cover letter template
 */
const createCoverLetterTemplateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  htmlTemplate: z.string().min(1),
  cssTemplate: z.string().min(1),
  isDefault: z.boolean().optional(),
});

router.post('/templates/cover-letter', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = createCoverLetterTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
    return;
  }
  const template = await createCoverLetterTemplate(req.user!.id, parsed.data);
  res.status(201).json(template);
}) as RequestHandler);

/**
 * PATCH /api/resumes/templates/resume/:id
 * Update a resume template
 */
const updateResumeTemplateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  htmlTemplate: z.string().optional(),
  cssTemplate: z.string().optional(),
  isDefault: z.boolean().optional(),
});

router.patch('/templates/resume/:id', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = updateResumeTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
    return;
  }
  const template = await updateResumeTemplate(req.user!.id, req.params.id, parsed.data);
  if (!template) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }
  res.json(template);
}) as RequestHandler);

/**
 * PATCH /api/resumes/templates/cover-letter/:id
 * Update a cover letter template
 */
const updateCoverLetterTemplateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  htmlTemplate: z.string().optional(),
  cssTemplate: z.string().optional(),
  isDefault: z.boolean().optional(),
});

router.patch('/templates/cover-letter/:id', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = updateCoverLetterTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
    return;
  }
  const template = await updateCoverLetterTemplate(req.user!.id, req.params.id, parsed.data);
  if (!template) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }
  res.json(template);
}) as RequestHandler);

/**
 * GET /api/resumes/templates/resume/:id
 * Get a single resume template with full content
 */
router.get('/templates/resume/:id', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const template = await getResumeTemplate(req.user!.id, req.params.id);
  if (!template) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }
  res.json({
    id: template._id.toString(),
    ownerId: template.ownerId.toString(),
    name: template.name,
    description: template.description,
    htmlTemplate: template.htmlTemplate,
    cssTemplate: template.cssTemplate,
    isDefault: template.isDefault,
    isSystem: template.isSystem,
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  });
}) as RequestHandler);

/**
 * GET /api/resumes/templates/cover-letter/:id
 * Get a single cover letter template with full content
 */
router.get('/templates/cover-letter/:id', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const template = await getCoverLetterTemplate(req.user!.id, req.params.id);
  if (!template) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }
  res.json({
    id: template._id.toString(),
    ownerId: template.ownerId.toString(),
    name: template.name,
    description: template.description,
    htmlTemplate: template.htmlTemplate,
    cssTemplate: template.cssTemplate,
    isDefault: template.isDefault,
    isSystem: template.isSystem,
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  });
}) as RequestHandler);

/**
 * DELETE /api/resumes/templates/resume/:id
 * Delete a custom resume template
 */
router.delete('/templates/resume/:id', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const deleted = await deleteResumeTemplate(req.user!.id, req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Template not found or cannot delete system template' });
    return;
  }
  res.status(204).send();
}) as RequestHandler);

/**
 * DELETE /api/resumes/templates/cover-letter/:id
 * Delete a custom cover letter template
 */
router.delete('/templates/cover-letter/:id', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const deleted = await deleteCoverLetterTemplate(req.user!.id, req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Template not found or cannot delete system template' });
    return;
  }
  res.status(204).send();
}) as RequestHandler);

/**
 * POST /api/resumes/tailor
 * Compatibility endpoint. The web app uses /tailor/async.
 */
const tailorResumeSchema = z.object({
  originalResumeId: objectId,
  jobId: objectId,
  matchReportId: objectId.optional(),
  templateId: objectId.optional(),
  instructions: z.string().trim().max(4000).optional(),
});

router.post('/tailor', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = tailorResumeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
    return;
  }
  try {
    const result = await tailorUploadedResume(req.user!.id, parsed.data);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to tailor resume';
    const statusCode = message.includes('not found') || message.includes('missing') ? 404 : 500;
    res.status(statusCode).json({ error: message });
  }
}) as RequestHandler);

/**
 * POST /api/resumes/cover-letter
 * Generate a cover letter for a specific job
 */
const coverLetterOptions = z.object({
  matchReportId: objectId.optional(),
  templateId: objectId.optional(),
  recipientName: z.string().trim().max(150).optional(),
  recipientTitle: z.string().trim().max(150).optional(),
  companyAddress: z.string().trim().max(300).optional(),
  instructions: z.string().trim().max(4000).optional(),
});

const generateCoverLetterSchema = coverLetterOptions.extend({
  originalResumeId: objectId,
  jobId: objectId,
  tone: z.enum(['professional', 'enthusiastic', 'confident', 'conversational']).default('professional'),
  length: z.enum(['short', 'medium', 'long']).default('medium'),
});

router.post('/cover-letter', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = generateCoverLetterSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
    return;
  }
  try {
    const { originalResumeId, tone, length, ...options } = parsed.data;
    const lengths = { short: 'concise', medium: 'standard', long: 'detailed' } as const;
    const result = await generateCoverLetterDraft({
      ...options,
      ownerId: req.user!.id,
      resumeId: originalResumeId,
      voiceId: tone,
      length: lengths[length],
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate cover letter';
    const statusCode = message.includes('not found') || message.includes('missing') ? 404 : 500;
    res.status(statusCode).json({ error: message });
  }
}) as RequestHandler);

/**
 * POST /api/resumes/generated/:id/approve
 * Approve a generated document (move from draft to approved)
 */
router.post('/generated/:id/approve', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = z.object({
    canonicalResume: CanonicalResumeSchema.optional(),
    confirmedCorrections: z.array(z.object({ field: z.string().max(100), before: z.string(), after: z.string() })).optional(),
  }).safeParse(req.body ?? {});
  if (!parsed.success || !objectId.safeParse(req.params.id).success) {
    res.status(400).json({ error: 'Invalid generated document or resume content' });
    return;
  }
  try {
    const doc = await approveGeneratedDocument(req.user!.id, req.params.id, parsed.data.canonicalResume, parsed.data.confirmedCorrections);
    if (!doc) {
      res.status(404).json({ error: 'Generated document not found' });
      return;
    }
    res.json(doc);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to approve document';
    const status = error instanceof ResumeIntegrityError ? 422
      : message.startsWith('Stop Autopilot') ? 409
      : message.startsWith('Only a draft') || message.startsWith('Review the tailored resume') ? 409 : 500;
    res.status(status).json({ error: message });
  }
}) as RequestHandler);

/**
 * POST /api/resumes/generated/:id/export
 * Export a generated document to PDF/DOCX/HTML
 */
const exportSchema = z.object({
  format: z.enum(['pdf', 'docx', 'html']).default('pdf'),
  margins: z.object({
    top: z.number().min(0).max(70).default(20),
    right: z.number().min(0).max(70).default(20),
    bottom: z.number().min(0).max(70).default(20),
    left: z.number().min(0).max(70).default(20),
  }).optional(),
  pageSize: z.enum(['A4', 'Letter']).default('Letter'),
});

router.post('/generated/:id/export', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = exportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
    return;
  }
  try {
    const { buffer, fileName, contentType } = await exportGeneratedDocument(req.user!.id, req.params.id, parsed.data);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to export document';
    const statusCode = err instanceof ResumeIntegrityError ? 422
      : message.includes('not found') ? 404 : message.includes('must be approved') ? 400 : 500;
    res.status(statusCode).json({ error: message });
  }
}) as RequestHandler);

/**
 * GET /api/resumes/generated
 * List generated documents (optionally filtered by jobId)
 */
router.get('/generated', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const jobId = req.query.jobId as string | undefined;
  const docs = await listGeneratedDocuments(req.user!.id, jobId);
  res.json(docs);
}) as RequestHandler);

/**
 * GET /api/resumes/generated/:id
 * Get a single generated document
 */
router.get('/generated/:id', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const doc = await getGeneratedDocument(req.user!.id, req.params.id);
  if (!doc) {
    res.status(404).json({ error: 'Generated document not found' });
    return;
  }
  res.json(doc);
}) as RequestHandler);

/** Render the saved document with its selected template for preview. */
router.get('/generated/:id/preview', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  if (!objectId.safeParse(req.params.id).success) {
    res.status(400).json({ error: 'Invalid document ID' });
    return;
  }
  try {
    const html = await previewGeneratedDocument(req.user!.id, req.params.id);
    if (html === null) {
      res.status(404).json({ error: 'Generated document not found' });
      return;
    }
    res.json({ html });
  } catch {
    res.status(500).json({ error: 'Could not render the saved document template' });
  }
}) as RequestHandler);

/**
 * DELETE /api/resumes/generated/:id
 * Delete a generated document
 */
router.delete('/generated/:id', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const deleted = await deleteGeneratedDocument(req.user!.id, req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Generated document not found' });
    return;
  }
  res.json({ ok: true });
}) as RequestHandler);

/**
 * GET /api/resumes/revisions/:resumeId
 * Get revision history for a tailored resume
 */
router.get('/revisions/:resumeId', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const { resumeId } = req.params;
  try {
    const revisions = await getResumeRevisions(req.user!.id, resumeId);
    res.json({ revisions });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch revisions';
    res.status(500).json({ error: message });
  }
}) as RequestHandler);

/**
 * POST /api/resumes/tailor/async
 * Launch background resume tailoring (returns runId immediately, 202)
 */
const tailorAsyncSchema = z.object({
  autopilot: z.boolean().optional(),
  editorOnly: z.boolean().optional(),
  autoTailor: z.boolean().optional(),
  baseResumeId: z.union([objectId, z.literal('persona'), z.literal('job-description')]).default('job-description'),
  jobId: objectId.optional(),
  jdText: z.string().trim().min(1).optional(),
  templateId: objectId.optional(),
  matchReportId: objectId.optional(),
  instructions: z.string().trim().max(4000).optional(),
}).refine(data => data.jobId || data.jdText, { message: 'Provide a job ID or description' })
  .refine(data => !data.autopilot || (data.jobId && !data.jdText && !data.autoTailor && !data.editorOnly),
    { message: 'Autopilot requires a saved job and a base resume or profile.' })
  .refine(data => data.baseResumeId !== 'job-description' || data.autoTailor, { message: 'Choose a resume or use AI Auto Tailor.' })
  .refine(data => !(data.editorOnly && data.autoTailor), { message: 'Choose manual or automatic tailoring.' });

router.post('/tailor/async', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = tailorAsyncSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  const { runId, deduplicated } = await launchTailorResume({ ...parsed.data, ownerId: req.user!.id });
  res.status(deduplicated ? 200 : 202).json({ runId, deduplicated });
}) as RequestHandler);

/**
 * GET /api/resumes/tailor/status
 * Check if tailoring is in-flight for a scope
 */
router.get('/tailor/status', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const { baseResumeId, jobId } = req.query as { baseResumeId: string; jobId?: string };
  if (!baseResumeId) {
    res.status(400).json({ error: 'baseResumeId query parameter required' });
    return;
  }
  const inFlight = isTailoringInFlight(req.user!.id, baseResumeId, jobId);
  res.json({ inFlight });
}) as RequestHandler);

/**
 * POST /api/resumes/cover-letter/async
 * Launch background cover letter generation (returns runId immediately, 202)
 */
const coverLetterAsyncSchema = coverLetterOptions.extend({
  resumeId: z.union([objectId, z.literal('persona')]),
  jobId: objectId.optional(),
  jdText: z.string().trim().min(1).max(30000).optional(),
  voiceId: z.string().trim().min(1).max(100).optional(),
  length: z.enum(['concise', 'standard', 'detailed']).default('standard'),
}).refine(data => data.jobId || data.jdText, { message: 'Provide a job ID or description' });

router.post('/cover-letter/async', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const parsed = coverLetterAsyncSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  const { runId, deduplicated } = await launchGenerateCoverLetter({ ...parsed.data, ownerId: req.user!.id });
  res.status(deduplicated ? 200 : 202).json({ runId, deduplicated });
}) as RequestHandler);

/**
 * GET /api/resumes/cover-letter/status
 * Check if cover letter generation is in-flight for a scope
 */
router.get('/cover-letter/status', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const { resumeId, jobId, voiceId, length } = req.query as { resumeId: string; jobId?: string; voiceId?: string; length?: string };
  if (!resumeId) {
    res.status(400).json({ error: 'resumeId query parameter required' });
    return;
  }
  const inFlight = isGeneratingInFlight(req.user!.id, resumeId, jobId, voiceId, length);
  res.json({ inFlight });
}) as RequestHandler);

/**
 * GET /api/resumes/tailor/result/:runId
 * Get the result of a background tailoring job by runId
 */
router.get('/tailor/result/:runId', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const { runId } = req.params;
  cleanupOldJobs();
  const job = getJobByRunId(runId);

  if (!job || job.jobType !== 'tailor_resume') {
    res.status(404).json({ error: 'Job not found or result expired' });
    return;
  }
  if (job.ownerId !== req.user!.id) {
    res.status(403).json({ error: 'Not authorized to access this job' });
    return;
  }

  res.set('Cache-Control', 'no-store');
  res.json({ status: job.status, runId, progress: job.meta?.progress, watch: getResumeWatch(job.meta), result: job.result, error: job.error });
}) as RequestHandler);

/**
 * GET /api/resumes/cover-letter/result/:runId
 * Get the result of a background cover letter generation job by runId
 */
router.get('/cover-letter/result/:runId', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const { runId } = req.params;
  cleanupOldJobs();
  const job = getJobByRunId(runId);

  if (!job || job.jobType !== 'generate_cover_letter') {
    res.status(404).json({ error: 'Job not found or result expired' });
    return;
  }

  if (job.ownerId !== req.user!.id) {
    res.status(403).json({ error: 'Not authorized to access this job' });
    return;
  }

  res.set('Cache-Control', 'no-store');
  res.json({ status: job.status, runId, result: job.result, error: job.error });
}) as RequestHandler);

/**
 * GET /api/resumes/voice-presets
 * Get available voice presets for cover letters
 */
router.get('/voice-presets', (async (_req, res) => {
  const req = _req as AuthenticatedRequest;
  const presets = await getVoicePresets(req.user!.id);
  res.json(presets);
}) as RequestHandler);

export { router as resumeRouter };
