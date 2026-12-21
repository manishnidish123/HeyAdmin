import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  acceptInvitationSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  tokenSchema,
} from '@hey-agent/shared';
import type { AppDeps } from '../../deps';
import { clearSessionCookie, setSessionCookie } from '../../lib/cookies';
import { requireAuth } from '../../middleware/session';
import * as agents from '../agents/agents.service';
import * as service from './auth.service';

/** Neutral reply for endpoints that must not reveal whether an account exists. */
const ACCEPTED = { message: 'If the details are valid, we have sent you an email.' };

export function authRoutes(deps: AppDeps): Router {
  const router = Router();
  const { windowMs, limit } = deps.authRateLimit ?? { windowMs: 15 * 60 * 1000, limit: 30 };
  // Per-IP throttle on every auth endpoint. Per-account lockout is handled in the service.
  router.use(
    rateLimit({
      windowMs,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: {
        error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
      },
    }),
  );
  const info = (req: { ip?: string; get(name: string): string | undefined }) => ({
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  router.post('/register', async (req, res) => {
    await service.register(deps, registerSchema.parse(req.body), info(req));
    res.status(202).json(ACCEPTED);
  });

  router.post('/verify-email', async (req, res) => {
    await service.verifyEmail(deps, tokenSchema.parse(req.body).token);
    res.json({ message: 'Email verified' });
  });

  router.post('/login', async (req, res) => {
    const result = await service.login(deps, loginSchema.parse(req.body), info(req));
    setSessionCookie(res, deps.env, result.sessionToken, result.expiresAt);
    res.json({ message: 'Signed in' });
  });

  router.post('/logout', requireAuth, async (req, res) => {
    const auth = req.auth!;
    await service.logout(deps, auth.sessionId, auth.userId, info(req));
    clearSessionCookie(res, deps.env);
    res.status(204).end();
  });

  router.post('/forgot-password', async (req, res) => {
    await service.forgotPassword(deps, forgotPasswordSchema.parse(req.body).email);
    res.status(202).json(ACCEPTED);
  });

  router.post('/reset-password', async (req, res) => {
    const { token, password } = resetPasswordSchema.parse(req.body);
    await service.resetPassword(deps, token, password, info(req));
    clearSessionCookie(res, deps.env);
    res.json({ message: 'Password updated' });
  });

  // Invitations: the token is the credential. Rate-limited with the rest of /auth.
  router.get('/invitation', async (req, res) => {
    const { token } = tokenSchema.parse({ token: req.query.token });
    res.json(await agents.previewInvitation(deps, token));
  });

  router.post('/accept-invitation', async (req, res) => {
    await agents.acceptAsNewUser(deps, acceptInvitationSchema.parse(req.body), info(req));
    res.status(201).json({ message: 'Account created. You can sign in now.' });
  });

  return router;
}
