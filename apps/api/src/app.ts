import { connections } from './modules/integrations/access';
import { mcpRouter } from './modules/integrations/mcp';
import { extensionRouter } from './modules/integrations/extension';
import express, { type Application } from 'express';
import cors from 'cors';
import { requestIdMiddleware } from './middleware/request-id';
import { errorMiddleware } from './middleware/error';
import { healthRouter } from './modules/health/health.route';
import { demoRouter } from './routes/demo.route';
import authRouter from './modules/auth/auth.route';
import personaRouter from './modules/persona/persona.route';
import documentsRouter from './modules/documents/document.route';
import jobsRouter from './modules/jobs/job.route';
import scrapeRouter from './modules/scraping/scrape.route';
import aiRouter from './modules/ai/ai.route';
import { resumeRouter } from './modules/resumes/resume.route';
import settingsRouter from './modules/settings/settings.route';
import { applicationRouter } from './modules/applications/application.route';
import { monitorRouter } from './modules/jobs/monitor';
import { getEnv, getWebOrigins } from './config/env';

export function createApp(): Application {
  const env = getEnv();
  const app = express();

  app.set('trust proxy', 1);

  // Allow credentials for the trusted web origins used by auth.
  app.use(
    cors({
      origin: getWebOrigins(env),
      credentials: true,
      exposedHeaders: ['Content-Disposition'],
    })
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Every request gets a correlation id echoed back as x-request-id.
  app.use(requestIdMiddleware);

  app.get('/api/_ping', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.use('/api/health', healthRouter);
  app.use('/api/connections', connections);
  app.use('/api/mcp', mcpRouter);
  app.use('/api/extension', extensionRouter);

  // Public auth routes (register/login/logout/refresh/me).
  app.use('/api/auth', authRouter);

  // Protected user routes (require valid access token).
  app.use('/api/persona', personaRouter);
  app.use('/api/documents', documentsRouter);
  app.use('/api/jobs', jobsRouter);
  app.use('/api/applications', applicationRouter);

// Protected scraping routes (require valid access token).
app.use('/api/scrape', scrapeRouter);

// Protected AI routes (require valid access token).
app.use('/api/ai', aiRouter);

// Protected resume routes (require valid access token).
app.use('/api/resumes', resumeRouter);

// Protected settings routes (require valid access token).
app.use('/api/settings', settingsRouter);

// Protected monitor routes (require valid access token).
app.use('/api/monitor', monitorRouter);

  // Development-only demo endpoint (harmless deterministic fixtures).
  if (env.NODE_ENV === 'development') {
    app.use('/api/demo', demoRouter);
  }

  // 404 for anything else under /api.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'API route not found' });
  });

  app.use(errorMiddleware);

  return app;
}
