import { Router, type RequestHandler } from 'express';
import { ApplicationContactSchema, ApplicationDraftSchema, RecordApplicationStatusSchema } from '@jobnavigator/shared';
import { requireAuth, type AuthenticatedRequest } from '../auth/auth.middleware';
import { ApplicationError, getApplicationWorkspace, listApplications, recordApplicationStatus, recordUnconfirmedAttempt, saveApplicationDraft } from './application.service';
import { getBucket } from '../documents/document.service';
import { GeneratedDocument } from '../resumes/resume.model';
import { Types } from 'mongoose';
import { continueApplicationAssist, getApplicationAssist, startApplicationAssist, stopApplicationAssist } from './application-assist.service';
import { getEnv } from '../../config/env';
import { controlApplicationRun, getApplicationRun, listApplicationRuns, previewApplicationKeywords, startApplicationRun } from './run.service';
import { beginGmailConnection, checkGmail, completeGmailConnection, confirmGmailReply, disconnectGmail, dismissGmailReply, gmailOAuthCookie, gmailStatus, setGmailSchedule } from './gmail.service';

export const applicationRouter = Router();
applicationRouter.get('/gmail/callback', async (req, res) => {
  const destination = new URL('/applications', getEnv().WEB_ORIGIN ?? 'http://localhost:5173');
  const binding = req.headers.cookie?.split(/;\s*/).find(cookie => cookie.startsWith(`${gmailOAuthCookie.name}=`))
    ?.slice(gmailOAuthCookie.name.length + 1);
  let result = 'connection_failed';
  if (typeof req.query.state === 'string' && typeof req.query.code === 'string') {
    try {
      await completeGmailConnection(req.query.state, req.query.code, binding);
      result = 'connected';
    } catch {
      // OAuth responses and token errors can contain credentials.
    }
  }
  destination.searchParams.set('gmail', result);
  res.clearCookie(gmailOAuthCookie.name, gmailOAuthCookie.options);
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).redirect(303, destination.href);
});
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
applicationRouter.get('/runs', endpoint(req => listApplicationRuns(req.user!.id)));
applicationRouter.post('/runs', endpoint(req => startApplicationRun(req.user!.id, req.body)));
applicationRouter.get('/runs/:id', endpoint(req => getApplicationRun(req.user!.id, req.params.id)));
applicationRouter.post('/runs/:id/keywords', endpoint(req => previewApplicationKeywords(req.user!.id, req.params.id, req.body)));
applicationRouter.post('/runs/:id', endpoint(req => controlApplicationRun(req.user!.id, req.params.id, req.body)));
applicationRouter.get('/gmail', endpoint(req => gmailStatus(req.user!.id)));
applicationRouter.put('/gmail/schedule', endpoint(req => {
  if (typeof req.body?.enabled !== 'boolean') throw new ApplicationError('Choose whether to enable Gmail checks.', 400);
  return setGmailSchedule(req.user!.id, req.body.enabled);
}));
applicationRouter.post('/gmail/connect', (req, res, next) => {
  try {
    const { url, binding, duration } = beginGmailConnection((req as AuthenticatedRequest).user!.id);
    res.cookie(gmailOAuthCookie.name, binding, { ...gmailOAuthCookie.options, maxAge: duration });
    res.set('Cache-Control', 'no-store').json({ url });
  } catch (error) {
    if (error instanceof ApplicationError) res.status(error.statusCode).json({ error: error.message });
    else next(error);
  }
});
applicationRouter.post('/gmail/check', endpoint(req => checkGmail(req.user!.id)));
applicationRouter.delete('/gmail/replies/:replyId', endpoint(req => dismissGmailReply(req.user!.id, req.params.replyId)));
applicationRouter.post('/gmail/replies/:replyId/confirm', endpoint(async req => {
  if (typeof req.body?.jobId !== 'string') throw new ApplicationError('Choose an application for this email.', 400);
  return confirmGmailReply(req.user!.id, req.params.replyId, req.body.jobId);
}));
applicationRouter.delete('/gmail', endpoint(req => disconnectGmail(req.user!.id)));
applicationRouter.get('/jobs/:jobId', endpoint(req => getApplicationWorkspace(req.user!.id, req.params.jobId)));
applicationRouter.post('/jobs/:jobId/unconfirmed', endpoint(req => {
  if (req.body?.attempted !== true) throw new ApplicationError('Confirm that you attempted submission.', 400);
  return recordUnconfirmedAttempt(req.user!.id, req.params.jobId);
}));
applicationRouter.get('/jobs/:jobId/files/:id', async (req, res, next) => {
  try {
    const { jobId, id } = req.params;
    const ownerId = (req as AuthenticatedRequest).user!.id;
    const doc = Types.ObjectId.isValid(id) && Types.ObjectId.isValid(jobId) &&
      await GeneratedDocument.findOne({ _id: id, ownerId, jobId, status: 'exported' }).lean();
    if (!doc || !doc.gridFsFileId || !doc.fileName || !/\.(pdf|docx)$/.test(doc.fileName)) {
      res.status(404).json({ error: 'Export unavailable.' });
      return;
    }
    res.set('Cache-Control', 'no-store').attachment(doc.fileName);
    getBucket().openDownloadStream(doc.gridFsFileId).on('error', next).pipe(res);
  } catch (error) {
    next(error);
  }
});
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
