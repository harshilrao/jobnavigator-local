import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ResumeProfileSchema } from '@jobnavigator/shared';
import { getEnv } from '../../config/env';
import { requireAuth, type AuthenticatedRequest } from '../auth/auth.middleware';
import { detectAndCategorizeResumeSkills, pastedResumeSkillsInput } from '../resumes/tailor/resumeSkillCategories';
import { upsertPersona, getPersona } from './persona.service';
import { getResumeProfile, importResumeProfile, saveResumeProfile } from './resumeProfile.service';

const personaRouter = Router();
const uploadResume = multer({ storage: multer.memoryStorage(), limits: { fileSize: getEnv().UPLOAD_MAX_BYTES, files: 1 } });

const personaSchema = z.object({
  fullName: z.string().trim().optional(),
  email: z.union([z.string().email(), z.literal('')]).optional(),
  phone: z.string().trim().optional(),
  locations: z.array(z.any()).optional(),
  skills: z.array(z.string()).optional(),
  workAuthorization: z.string().optional(),
  eligibilityAnswers: z.record(z.string()).optional(),
  qaBank: z.array(z.object({ question: z.string(), answer: z.string() })).optional(),
  summary: z.string().optional(),
});

personaRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const ownerId = (req as { user?: { id: string } }).user!.id;
    const persona = await getPersona(ownerId);
    res.status(200).json(persona ?? null);
  } catch (err) {
    next(err);
  }
});

personaRouter.put('/', requireAuth, async (req, res, next) => {
  try {
    const ownerId = (req as { user?: { id: string } }).user!.id;
    const result = personaSchema.safeParse(req.body);
    if (!result.success) {
      const err: Error & { statusCode?: number } = new Error('Validation error');
      err.statusCode = 400;
      return next(err);
    }
    const persona = await upsertPersona(ownerId, result.data);
    res.status(200).json(persona);
  } catch (err) {
    next(err);
  }
});

personaRouter.get('/resume-profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    res.json(await getResumeProfile(req.user!.id));
  } catch (error) {
    next(error);
  }
});

personaRouter.put('/resume-profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const profile = ResumeProfileSchema.safeParse(req.body);
    if (!profile.success) {
      res.status(400).json({ error: profile.error.issues[0]?.message ?? 'Check the profile fields.' });
      return;
    }
    res.json(await saveResumeProfile(req.user!.id, profile.data));
  } catch (error) {
    next(error);
  }
});

personaRouter.post('/resume-profile/skill-categories', requireAuth, async (req: AuthenticatedRequest, res) => {
  const input = pastedResumeSkillsInput.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: input.error.issues[0]?.message ?? 'Check the skills text.' });
    return;
  }
  try {
    res.json({ skills: await detectAndCategorizeResumeSkills(req.user!.id, input.data.text) });
  } catch {
    res.status(502).json({ error: 'Could not categorize skills. Check your resume AI settings and try again.' });
  }
});

personaRouter.post('/resume-profile/import', requireAuth, (req: AuthenticatedRequest, res, next) => {
  uploadResume.single('file')(req, res, async (error: unknown) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'This resume exceeds the upload size limit.' });
      return;
    }
    if (error) return next(error);
    if (!req.file) {
      res.status(400).json({ error: 'Choose a resume to import.' });
      return;
    }
    try {
      res.json(await importResumeProfile(req.user!.id, req.file));
    } catch (failure) {
      next(failure);
    }
  });
});

export default personaRouter;
