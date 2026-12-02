import { Router, type RequestHandler } from 'express';
import { ApplicationContactSchema, ApplicationDraftSchema, RecordApplicationStatusSchema } from '@jobnavigator/shared';
import { requireAuth, type AuthenticatedRequest } from '../auth/auth.middleware';
import { ApplicationError, getApplicationWorkspace, listApplications, recordApplicationStatus, saveApplicationDraft } from './application.service';
import { continueApplicationAssist, getApplicationAssist, startApplicationAssist, stopApplicationAssist } from './application-assist.service';

export const applicationRouter = Router();
applicationRouter.use(requireAuth);

function endpoint(handler: (req: AuthenticatedRequest) => Promise<unknown>, status = 200): RequestHandler {
  return async (req, res, next) => {
    try {
      const data = await handler(req as AuthenticatedRequest);
      res.set('Cache-Control', 'no-store').status(status).json(data);
    } catch (error) {
      if (error instanceof ApplicationError) res.status(error.statusCode).json({ error: error.message });
      else next(error);
    }
  };
}

applicationRouter.get('/', endpoint(req => listApplications(req.user!.id)));
applicationRouter.get('/jobs/:jobId', endpoint(req => getApplicationWorkspace(req.user!.id, req.params.jobId)));
applicationRouter.get('/jobs/:jobId/assist', endpoint(async req => getApplicationAssist(req.user!.id, req.params.jobId)));
applicationRouter.post('/jobs/:jobId/assist', endpoint(async req => {
  const contact = ApplicationContactSchema.safeParse(req.body);
  if (!contact.success) throw new ApplicationError('Select the saved contact details you want to fill.', 400);
  return startApplicationAssist(req.user!.id, req.params.jobId, contact.data);
}));
applicationRouter.post('/jobs/:jobId/assist/continue', endpoint(async req => {
  if (req.body?.confirmedReview !== true) throw new ApplicationError('Confirm you reviewed the form before continuing.', 400);
  return continueApplicationAssist(req.user!.id, req.params.jobId);
}));
applicationRouter.delete('/jobs/:jobId/assist', endpoint(req => stopApplicationAssist(req.user!.id, req.params.jobId)));
applicationRouter.put('/jobs/:jobId/draft', endpoint(async req => {
  const parsed = ApplicationDraftSchema.safeParse(req.body);
  if (!parsed.success) throw new ApplicationError('Check the selected documents, notes, and answers.', 400);
  return saveApplicationDraft(req.user!.id, req.params.jobId, parsed.data);
}));
applicationRouter.post('/jobs/:jobId/submit', endpoint(async () => {
  throw new ApplicationError('Open the posting to apply and record the outcome here.', 410);
}));
applicationRouter.patch('/jobs/:jobId/status', endpoint(async req => {
  const parsed = RecordApplicationStatusSchema.safeParse(req.body);
  if (!parsed.success) throw new ApplicationError('Choose a valid application status.', 400);
  if (parsed.data.status === 'applied' && !parsed.data.confirmedSubmission) {
    throw new ApplicationError('Confirm that you submitted the application before marking it Applied.', 400);
  }
  return recordApplicationStatus(req.user!.id, req.params.jobId, parsed.data.status);
}));
