import { type RequestHandler, type Request } from 'express';
import { withUsage } from '../ai/usage';
import { verifyAccessToken } from './auth.service';

export interface AuthenticatedRequest extends Request {
  user?: { id: string; email: string; role: string };
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers?.authorization;
  if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7);
  // Fallback: token in query param (for window.open preview/download)
  if (req.query?.token) return req.query.token as string;
  return null;
}

export const requireAuth: RequestHandler = (req, res, next) => {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'request_error', message: 'Authentication required' });
    return;
  }
  try {
    const payload = verifyAccessToken(token);
    (req as AuthenticatedRequest).user = { id: payload.sub, email: payload.email, role: payload.role ?? 'owner' };
  } catch {
    res.status(401).json({ error: 'request_error', message: 'Invalid or expired access token' });
    return;
  }
  withUsage((req as AuthenticatedRequest).user!.id, req.baseUrl.split('/')[2] || 'api', next);
};

export const optionalAuth: RequestHandler = (req, _res, next) => {
  try {
    const token = extractToken(req);
    if (token) {
      const payload = verifyAccessToken(token);
      (req as AuthenticatedRequest).user = {
        id: payload.sub,
        email: payload.email,
        role: payload.role ?? 'owner',
      };
    }
  } catch {
    // No user on unauthenticated requests — that's fine.
  }
  next();
};
