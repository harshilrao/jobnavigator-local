import { Router, type RequestHandler } from 'express';
import { QueueApplicationSchema, RecordApplicationStatusSchema } from '@jobnavigator/shared';
import { requireAuth, type AuthenticatedRequest } from '../auth/auth.middleware';
import { ApplicationError, getApplicationWorkspace, listApplications, queueApplication, recordApplicationStatus } from './application.service';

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
applicationRouter.post('/jobs/:jobId/submit', endpoint(async req => {
  const parsed = QueueApplicationSchema.safeParse(req.body);
  if (!parsed.success) throw new ApplicationError('Select an approved resume.', 400);
  return queueApplication(req.user!.id, req.params.jobId, parsed.data);
}, 202));
applicationRouter.patch('/jobs/:jobId/status', endpoint(async req => {
  const parsed = RecordApplicationStatusSchema.safeParse(req.body);
  if (!parsed.success) throw new ApplicationError('Choose a valid application status.', 400);
  return recordApplicationStatus(req.user!.id, req.params.jobId, parsed.data.status);
}));
