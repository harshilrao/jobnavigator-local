import { Router, type CookieOptions, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { register, login, refresh, logout, getMe, type AuthResult } from './auth.service';
import { REFRESH_TTL_SECONDS } from '../../config/auth';
import { getEnv } from '../../config/env';
import { requireAuth } from './auth.middleware';
import { rateLimiter } from '../../config/rate-limit';

const authRouter = Router();

const refreshCookieName = 'jn_refresh';

function isWebOrigin(req: Request): boolean {
  return req.get('origin') === (getEnv().WEB_ORIGIN ?? 'http://localhost:5173');
}

function refreshCookieOptions(req: Request): CookieOptions {
  return { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/api/auth' };
}

function readRefreshToken(req: Request): string | undefined {
  const provided = req.body?.refreshToken;
  if (typeof provided === 'string' && provided) return provided;
  if (!isWebOrigin(req)) return undefined;

  // JWTs contain only cookie-safe characters, so no decoding is needed.
  const prefix = `${refreshCookieName}=`;
  return req.get('cookie')?.split(';').map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
}

function sendAuth(req: Request, res: Response, status: number, result: AuthResult) {
  res.set('Cache-Control', 'no-store');
  if (!isWebOrigin(req)) {
    res.status(status).json(result);
    return;
  }
  const { refreshToken, ...session } = result;
  res.cookie(refreshCookieName, refreshToken, {
    ...refreshCookieOptions(req),
    maxAge: REFRESH_TTL_SECONDS * 1_000,
  });
  res.status(status).json(session);
}

const credentialsSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

function validateBody(schema: z.ZodSchema): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const err: Error & { statusCode?: number } = new Error('Validation error');
      err.statusCode = 400;
      // eslint-disable-next-line no-console
      console.error(result.error.flatten().fieldErrors);
      return next(err);
    }
    req.body = result.data;
    next();
  };
}

const publicLimiter = rateLimiter({ windowMs: 60 * 1000, max: 20 });

authRouter.post(
  '/register',
  publicLimiter,
  validateBody(credentialsSchema),
  async (req, res, next) => {
    try {
      const { email, password } = req.body as { email: string; password: string };
      sendAuth(req, res, 201, await register(email, password));
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post(
  '/login',
  publicLimiter,
  validateBody(credentialsSchema),
  async (req, res, next) => {
    try {
      const { email, password } = req.body as { email: string; password: string };
      sendAuth(req, res, 200, await login(email, password));
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post('/logout', async (req, res, next) => {
  try {
    const token = readRefreshToken(req);
    if (isWebOrigin(req)) res.clearCookie(refreshCookieName, refreshCookieOptions(req));
    await logout(token);
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', async (req, res, next) => {
  try {
    const refreshToken = readRefreshToken(req);
    if (!refreshToken) {
      res.status(isWebOrigin(req) ? 401 : 400).json({ error: 'request_error', message: 'No refresh session is available' });
      return;
    }
    sendAuth(req, res, 200, await refresh(refreshToken));
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 401 || status === 403) {
      if (isWebOrigin(req)) res.clearCookie(refreshCookieName, refreshCookieOptions(req));
      res.status(status).json({ error: 'request_error', message: 'Sign in again to continue' });
      return;
    }
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await getMe((req as { user?: { id: string } }).user!.id);
    res.status(200).json({
      id: user.id,
      email: user.email,
      role: user.role,
      accountStatus: user.accountStatus,
      preferences: user.preferences,
    });
  } catch (err) {
    next(err);
  }
});

export default authRouter;
