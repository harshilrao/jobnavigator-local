import { Router } from 'express';
import { requireAuth } from '../../auth/auth.middleware';
import { getActiveJobs, getActiveJobsForOwner, getSemaphoreStatus, InFlightJob } from './jobMonitor';

const router = Router();
router.use(requireAuth);

/** Get all active background jobs (admin) */
router.get('/active', async (_req, res) => {
  const jobs = getActiveJobs();
  res.json(jobs);
});

/** Get active background jobs for current user */
router.get('/in-flight', async (req, res) => {
  const ownerId = (req as any).user.id;
  const jobs = getActiveJobsForOwner(ownerId);
  res.json(jobs);
});

/** Get semaphore status for all job types */
router.get('/semaphores', async (_req, res) => {
  const status = getSemaphoreStatus();
  res.json(status);
});

export default router;