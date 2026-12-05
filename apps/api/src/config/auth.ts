import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Secret, SignOptions } from 'jsonwebtoken';

const require = createRequire(import.meta.url);

// jsonwebtoken is CommonJS; use createRequire so ESM typecheck/runtime resolve it.
const jwt = require('jsonwebtoken');

const accessSecret = (): Secret => process.env.JWT_ACCESS_SECRET ?? 'dev-access-secret-change-me';
const refreshSecret = (): Secret => process.env.JWT_REFRESH_SECRET ?? 'dev-refresh-secret-change-me';

export const ACCESS_TTL = '7h';
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface TokenPayload {
  sub: string; // userId
  email: string;
  role?: string;
}

export function signAccessToken(payload: TokenPayload): string {
  return jwt.sign(payload, accessSecret(), { expiresIn: ACCESS_TTL } as SignOptions);
}

export function signRefreshToken(payload: TokenPayload): string {
  return jwt.sign(payload, refreshSecret(), { expiresIn: REFRESH_TTL_SECONDS, jwtid: randomUUID() } as SignOptions);
}

export function verifyAccessToken(token: string): TokenPayload {
  return jwt.verify(token, accessSecret(), { algorithms: ['HS256'] }) as TokenPayload;
}

export function verifyRefreshToken(token: string): TokenPayload {
  return jwt.verify(token, refreshSecret(), { algorithms: ['HS256'] }) as TokenPayload;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isDev(): boolean {
  return process.env.NODE_ENV === 'development';
}
