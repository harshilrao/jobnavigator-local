import { createHash, randomBytes } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import mongoose, { Schema } from 'mongoose';
import { z } from 'zod';
import { requireAuth, type AuthenticatedRequest } from '../auth/auth.middleware';
import { User } from '../auth/user.model';
import { withUsage } from '../ai/usage';

const kind = z.enum(['mcp', 'extension']);
type Kind = z.infer<typeof kind>;
const schema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  kind: { type: String, enum: kind.options, required: true },
  digest: { type: String, required: true, unique: true, select: false },
  allowActions: { type: Boolean, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});
schema.index({ ownerId: 1, kind: 1 }, { unique: true });
export const Connection = mongoose.model('IntegrationConnection', schema);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export const connections = Router();
connections.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.headers.authorization?.startsWith('Bearer ')) { res.sendStatus(401); return; }
  next();
}, requireAuth);
connections.get('/', async (req: AuthenticatedRequest, res, next) => {
  try {
    res.json(await Connection.find({ ownerId: req.user!.id, expiresAt: { $gt: new Date() } })
      .select('kind expiresAt allowActions -_id').lean());
  } catch (error) { next(error); }
});
connections.post('/', async (req: AuthenticatedRequest, res, next) => {
  const parsed = z.object({ kind, allowActions: z.boolean().default(false) }).strict().safeParse(req.body);
  if (!parsed.success) { res.sendStatus(400); return; }
  const ownerId = req.user!.id;
  const token = 'jn_' + parsed.data.kind + '_' + randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 30 * 86400_000);
  try {
    if (!await User.exists({ _id: ownerId, accountStatus: 'active' })) { res.sendStatus(403); return; }
    await Connection.findOneAndUpdate({ ownerId, kind: parsed.data.kind },
      { $set: { digest: digest(token), expiresAt, allowActions: parsed.data.allowActions } }, { upsert: true });
    res.status(201).json({ token, expiresAt, ...parsed.data });
  } catch (error) { next(error); }
});
connections.delete('/:kind', async (req: AuthenticatedRequest, res, next) => {
  const parsed = kind.safeParse(req.params.kind);
  if (!parsed.success) { res.sendStatus(400); return; }
  try {
    await Connection.deleteOne({ ownerId: req.user!.id, kind: parsed.data });
    res.json({ revoked: true });
  } catch (error) { next(error); }
});

export function integrationAuth(target: Kind): RequestHandler {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    if (!local || !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.get('host') ?? '') ||
      (origin && !(target === 'extension' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin)))) {
      res.sendStatus(403); return;
    }
    const token = req.get('authorization')?.match(/^Bearer (jn_(?:extension|mcp)_[a-f0-9]{64})$/)?.[1];
    if (!token) { res.sendStatus(401); return; }
    try {
      const link = await Connection.findOne({ digest: digest(token), kind: target, expiresAt: { $gt: new Date() } }).lean();
      if (!link || !await User.exists({ _id: link.ownerId, accountStatus: 'active' })) { res.sendStatus(401); return; }
      res.locals.connection = { owner: String(link.ownerId), allowActions: link.allowActions };
      withUsage(String(link.ownerId), target, next);
    } catch (error) { next(error); }
  };
}
export function connection(res: Response): { owner: string; allowActions: boolean } {
  return res.locals.connection;
}
