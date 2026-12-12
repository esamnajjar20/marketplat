import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { authService } from './auth.service';
import { usersService } from '../users/users.service';
import { sessionRedis as redis } from '../../../config/redis';
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  mobileGoogleExchangeSchema,
  mobileGoogleDeleteStartSchema,
} from './auth.validation';
import { successResponse } from '../../../shared/types/api-response.types';
import { requireUser } from '../../../shared/auth/requireUser';
import { getBearerToken } from '../../../middlewares/auth.middleware';
import { verifyAccessToken, verifyRefreshToken } from '../../../shared/auth/jwt';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { UnauthorizedError } from '../../../shared/errors/UnauthorizedError';
import { AppError } from '../../../shared/errors/AppError';
import {
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
  getRefreshTokenFromCookie,
  setCsrfCookie,
  clearCsrfCookie,
  setSessionHintCookie,
  clearSessionHintCookie,
  getOAuthPurpose,
  clearOAuthPurpose,
  clearMobileOAuthFlowCookie,
} from '../../../shared/auth/authCookies';

import { getClientIp } from '../../../shared/http/getClientIp';
import { env } from '../../../config/env';
import { prisma } from '../../../config/prisma';
import { ROLES } from '../../../shared/constants/roles';
import { logger } from '../../../shared/observability/logger';

const timingCookie = 'mp_refresh_probe';
const timingKey = () => {
  const value = process.env.MP_ADMIN_REFRESH_TIMING_KEY ?? '';
  return process.env.MP_ADMIN_REFRESH_TIMING === '1' && /^[0-9a-f]{64}$/.test(value) ? Buffer.from(value, 'hex') : null;
};
const probeMac = (key: Buffer, purpose: string, value: string) => crypto.createHmac('sha256', key).update(`${purpose}:${value}`).digest('hex');
const equalHex = (value: string, expected: string) => /^[0-9a-f]{64}$/.test(value) &&
  crypto.timingSafeEqual(Buffer.from(value, 'hex'), Buffer.from(expected, 'hex'));
const verifyProbe = (req: Request) => {
  const key = timingKey();
  const cookie: unknown = req.cookies?.[timingCookie];
  const proof = req.get('x-mp-refresh-probe');
  if (!key || typeof cookie !== 'string' || !proof || cookie.length > 180) return null;
  const m = cookie.match(/^([0-9a-f]{32})\.(\d{13})\.([0-9a-f]{64})\.([0-9a-f]{64})$/);
  if (!m) return null;
  const [, run, rawExpiry, binding, signature] = m;
  const expiry = Number(rawExpiry), now = Date.now();
  if (expiry <= now || expiry > now + 90_000 || !equalHex(signature, probeMac(key, 'grant', `${run}.${rawExpiry}.${binding}`)) ||
      !equalHex(proof, probeMac(key, 'gateway-refresh', cookie))) return null;
  return { key, run, expiry, binding };
};

const getUserAgent = (req: Request): string => req.headers['user-agent'] ?? 'unknown';

/**
 * register/login/refresh previously returned
 * refreshToken as part of the JSON response body, and the frontend
 * stored it in localStorage. Now: refreshToken is set as an httpOnly
 * cookie (never appears in the JSON body at all — see
 * shared/auth/authCookies.ts) and a matching CSRF token is set in a
 * separate, readable cookie the frontend must echo back on
 * state-changing requests (see middlewares/csrf.middleware.ts).
 *
 * `accessToken` still comes back in the JSON body — unchanged, still
 * meant to be kept in memory only by the frontend (never persisted to
 * localStorage), exactly as before this fix.
 *
 * Generic over T so this works for both AuthResult (register/login —
 * has `user`) and the bare `{ tokens }` shape `authService.refresh()`
 * returns (no `user` field) — both share the same `tokens: {
 * accessToken, refreshToken }` shape, which is the only part this
 * function actually needs to inspect/rewrite.
 */
/**
 * extracted the cookie-setting from respondWithSession's
 * body so googleCallback (a top-level browser redirect, not a JSON XHR
 * response — see its own comment below) can set the exact same three
 * cookies (refreshToken, csrfToken, app_has_session) without
 * duplicating this logic. Returns the csrf token value since both
 * callers need it — respondWithSession puts it in the JSON body;
 * googleCallback has no body to put it in and doesn't use the return
 * value at all (the cookie itself is sufficient there).
 */
function setSessionCookies(res: Response, refreshToken: string): string {
  setRefreshTokenCookie(res, refreshToken);
  const csrfToken = setCsrfCookie(res);
  // see authCookies.ts's own doc comment on this
  // function — lets middleware.ts distinguish "no session at all" from
  // "session exists, just needs a silent refresh" on a fresh page load.
  setSessionHintCookie(res);
  return csrfToken;
}

function respondWithSession<T extends { tokens: { accessToken: string; refreshToken: string } }>(
  res: Response,
  status: number,
  message: string,
  result: T
): void {
  const csrfToken = setSessionCookies(res, result.tokens.refreshToken);

  // refreshToken deliberately stripped from the response body — the
  // cookie is now the only place it lives. csrfToken IS included in
  // the body (in addition to its own cookie) purely as a convenience
  // so the frontend doesn't have to parse document.cookie itself on
  // first load; it's not a secret (that's the whole point of the
  // double-submit pattern — see csrf.middleware.ts).
  const { refreshToken: _omit, ...tokensWithoutRefresh } = result.tokens;
  void _omit;

  res.status(status).json(
    successResponse(message, {
      ...result,
      tokens: tokensWithoutRefresh,
      csrfToken,
    })
  );
}

export const authController = {
  register: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { body } = registerSchema.parse({ body: req.body });
      const result = await authService.register(body, getClientIp(req), getUserAgent(req));
      respondWithSession(res, 201, 'Registration successful', result);
    } catch (error) {
      next(error);
    }
  },

  login: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { body } = loginSchema.parse({ body: req.body });
      const result = await authService.login(body, getClientIp(req), getUserAgent(req));
      respondWithSession(res, 200, 'Login successful', result);
    } catch (error) {
      next(error);
    }
  },

  refreshProbeReady: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      if (!timingKey()) { res.sendStatus(404); return; }
      const { userId } = requireUser(req);
      const current = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, isActive: true } });
      res.status(current?.isActive && (current.role === ROLES.ADMIN || current.role === ROLES.SUPER_ADMIN) ? 204 : 404).end();
    } catch (error) { next(error); }
  },

  armRefreshProbe: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const key = timingKey();
      if (!key) { res.sendStatus(404); return; }
      if (req.get('origin') !== new URL(env.frontendUrl).origin) { res.sendStatus(403); return; }
      const who = requireUser(req);
      const refresh = getRefreshTokenFromCookie(req);
      if (!refresh) { res.sendStatus(403); return; }
      let session;
      try { session = verifyRefreshToken(refresh); } catch { res.sendStatus(403); return; }
      if (session.sessionId !== who.sessionId || session.userId !== who.userId) { res.sendStatus(403); return; }
      const current = await prisma.user.findUnique({ where: { id: who.userId }, select: { role: true, isActive: true } });
      if (!current?.isActive || (current.role !== ROLES.ADMIN && current.role !== ROLES.SUPER_ADMIN)) { res.sendStatus(403); return; }
      const run = crypto.randomBytes(16).toString('hex'), expiry = Date.now() + 60_000;
      const payload = `${run}.${expiry}.${probeMac(key, 'session', `${run}.${session.sessionId}`)}`;
      res.cookie(timingCookie, `${payload}.${probeMac(key, 'grant', payload)}`, {
        httpOnly: true, secure: env.nodeEnv === 'production' || env.security.cookieSameSite === 'none',
        sameSite: env.security.cookieSameSite, path: '/api/v1/auth/refresh', maxAge: 60_000,
      });
      res.status(204).end();
    } catch (error) { next(error); }
  },

  refresh: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // refreshToken now comes from the httpOnly cookie,
      // never from the request body — there's no longer any client-
      // readable JavaScript value to send back on this endpoint at
      // all, which is the entire point of moving it into an httpOnly
      // cookie in the first place.
      const refreshToken = getRefreshTokenFromCookie(req);
      if (!refreshToken) {
        throw new UnauthorizedError('No refresh token provided');
      }

      const probe = req.get('origin') === new URL(env.frontendUrl).origin && req.query.bootstrap === '1' ? verifyProbe(req) : null;
      const measure = probe !== null;
      const tokenStart = measure ? performance.now() : 0;
      const tokens = await authService.refresh(refreshToken);
      const tokenMs = measure ? performance.now() - tokenStart : 0;
      let bootstrapMs: number | undefined;

      // BOOTSTRAP-CHAIN-01: with ?bootstrap=1 the refresh response also
      // carries the /users/me/bootstrap payload. On a cold page load the
      // frontend has no persisted access token, so refresh -> bootstrap
      // is inherently serial; inlining bootstrap here saves one full
      // round trip on every page load. Soft: a bootstrap failure must
      // never fail the refresh itself (the client falls back to the
      // standalone /users/me/bootstrap call).
      let bootstrap: unknown = null;
      if (req.query.bootstrap === '1') {
        const bootstrapStart = measure ? performance.now() : 0;
        try {
          const payload = verifyAccessToken(tokens.accessToken);
          // BOOTSTRAP-TIMEOUT-01: getBootstrap fans out across Redis/DB with
          // no internal deadline; the try/catch below only catches REJECTIONS,
          // so one stalled branch used to hang the whole refresh response past
          // the frontend's 20s auth-path abort ("server slow" on hard
          // navigations). Bootstrap is soft by design — race it against an 8s
          // budget and fall back to null so token rotation always answers.
          const BOOTSTRAP_BUDGET_MS = 8000;
          bootstrap = await Promise.race([
            usersService.getBootstrap(payload.userId),
            new Promise<null>(resolve => setTimeout(() => resolve(null), BOOTSTRAP_BUDGET_MS)),
          ]);
        } catch {
          bootstrap = null;
        } finally {
          if (measure) bootstrapMs = performance.now() - bootstrapStart;
        }
      }

      if (probe && bootstrapMs !== undefined && Date.now() < probe.expiry) {
        const { sessionId, userId } = verifyAccessToken(tokens.accessToken);
        if (equalHex(probe.binding, probeMac(probe.key, 'session', `${probe.run}.${sessionId}`))) {
          let deadline: ReturnType<typeof setTimeout> | undefined;
          try {
            const current = await Promise.race([
              prisma.user.findUnique({ where: { id: userId }, select: { role: true, isActive: true } }),
              new Promise<null>(resolve => { deadline = setTimeout(() => resolve(null), 250); }),
            ]);
            if (Date.now() < probe.expiry && current?.isActive && (current.role === ROLES.ADMIN || current.role === ROLES.SUPER_ADMIN)) {
              res.setHeader('X-MP-Internal-Refresh-Timing', `${tokenMs.toFixed(2)},${bootstrapMs.toFixed(2)}`);
            }
          } catch { /* diagnostics must not change the refresh result */ }
          finally { if (deadline !== undefined) clearTimeout(deadline); }
        }
      }
      respondWithSession(res, 200, 'Token refreshed', bootstrap ? { tokens, bootstrap } : { tokens });
    } catch (error) {
      // Clear the session only when the refresh credential is actually
      // rejected. Infrastructure failures (for example Redis/DB outages)
      // must not erase a still-valid browser session: doing so turns a
      // transient 5xx into a forced logout and prevents a retry from
      // recovering transparently. authService.refresh reports invalid,
      // expired, revoked, and replayed credentials as AppError(401).
      if (error instanceof AppError && error.statusCode === 401) {
        clearRefreshTokenCookie(res);
        clearCsrfCookie(res);
        clearSessionHintCookie(res);
      }
      next(error);
    }
  },

  logout: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      // getBearerToken returns undefined
      // for a missing/malformed header instead of throwing.
      const accessToken = getBearerToken(req);
      if (!accessToken) throw new UnauthorizedError('No token provided');
      await authService.logout(user.userId, user.sessionId, accessToken, getClientIp(req));
      clearRefreshTokenCookie(res);
      clearCsrfCookie(res);
      clearSessionHintCookie(res); // AUDIT-FIX C-1
      res.status(200).json(successResponse('Logged out successfully'));
    } catch (error) {
      next(error);
    }
  },

  logoutAll: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      // see logout above.
      const accessToken = getBearerToken(req);
      if (!accessToken) throw new UnauthorizedError('No token provided');
      await authService.logoutAll(user.userId, accessToken, getClientIp(req));
      clearRefreshTokenCookie(res);
      clearCsrfCookie(res);
      clearSessionHintCookie(res); // AUDIT-FIX C-1
      res.status(200).json(successResponse('Logged out from all devices'));
    } catch (error) {
      next(error);
    }
  },

  getSessions: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const sessions = await authService.getSessions(user.userId, user.sessionId);
      res.status(200).json(successResponse('Sessions fetched', sessions));
    } catch (error) {
      next(error);
    }
  },

  revokeSession: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { sessionId } = req.params;

      if (!sessionId) throw new BadRequestError('Session ID is required');

      if (sessionId === user.sessionId) {
        throw new BadRequestError('Cannot revoke current session. Use /logout instead');
      }

      await authService.revokeSession(user.userId, sessionId);
      res.status(200).json(successResponse('Session revoked'));
    } catch (error) {
      next(error);
    }
  },

  forgotPassword: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { body } = forgotPasswordSchema.parse({ body: req.body });
      await authService.forgotPassword(body.email);
      // Always return 200 to prevent email enumeration
      res
        .status(200)
        .json(
          successResponse(
            'If this email is registered, a password reset link will arrive within minutes'
          )
        );
    } catch (error) {
      next(error);
    }
  },

  resetPassword: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { body } = resetPasswordSchema.parse({ body: req.body });
      await authService.resetPassword(body.token, body.newPassword);
      res.status(200).json(successResponse('Password reset successfully'));
    } catch (error) {
      next(error);
    }
  },

  /**
   * GET /auth/google/callback.
   *
   * Unlike every other handler in this file, this one is reached after
   * a top-level browser redirect (Google -> this endpoint), not an XHR
   * call from the frontend SPA — there is no frontend JS running on
   * this exact page load to receive a JSON response. So instead of
   * respondWithSession's res.json(...), this sets the identical
   * session cookies (via the same setSessionCookies helper) and issues
   * an HTTP redirect back into the frontend app. The already-global
   * AuthHydrationProvider (mounted in providers/AppProviders.tsx, see
   * its own header comment) then does exactly what it already does on
   * any fresh page load: read the httpOnly refreshToken cookie via
   * /auth/refresh and populate the client-side auth state — no
   * frontend changes were needed for this to work.
   *
   * passport.authenticate('google', { session: false }) (see
   * auth.routes.ts's custom callback) has already run by the time this
   * handler executes and populated req.googleProfile with whatever
   * google.strategy.ts's verify callback passed to done() — the
   * GoogleProfileData shape (NOT a full User row; the actual
   * find-or-create/link happens in authService.loginWithGoogle,
   * called here).
   */
  googleCallback: async (req: Request, res: Response): Promise<void> => {
    const base = `${env.frontendUrl}${env.frontendUrl.endsWith('/') ? '' : '/'}`;
    const loginRedirect = `${base}login`;

    // read purpose before the try block so
    // the failure path can return the user to the page they started
    // from. Previously a failed verify — e.g. the Google account's
    // email does not match any marketplace account, or a transient DB
    // error — redirected to /login even though the user was on
    // /verify-email, so a click on "verify via Google" could drop them
    // on a login page they never asked for. Same for reset. The
    // default sign-in flow keeps using loginRedirect.
    const purpose = getOAuthPurpose(req);
    clearOAuthPurpose(res);
    const mobileOAuth = res.locals.mobileOAuth as { flowId: string; challenge: string; purpose?: 'delete'; userId?: string; sessionId?: string } | undefined;

    const cleanupMobileOAuth = async (): Promise<void> => {
      clearMobileOAuthFlowCookie(res);
      if (mobileOAuth?.flowId) {
        await redis.del(`auth:google:mobile-flow:${mobileOAuth.flowId}`);
      }
    };
    const errorRedirect = (query: string): string => {
      if (mobileOAuth) return 'marketplat://oauth/callback?error=google_auth_failed';
      if (purpose === 'verify') return `${base}verify-email${query}`;
      if (purpose === 'reset') return `${base}forgot-password${query}`;
      if (purpose === 'link') return `${base}settings?tab=security${query}`;
      if (purpose === 'delete') {
        const suffix = query ? query.replace(/^\?/, '&') : '';
        return `${base}settings?tab=account&delete=failed${suffix}`;
      }
      return `${loginRedirect}${query}`;
    };

    try {
      const profile = req.googleProfile;
      if (!profile) {
        // passport.authenticate's own failureRedirect (see
        // auth.routes.ts) handles the common "user denied consent on
        // Google's screen" case before this handler is ever reached —
        // reaching here with no profile at all means something more
        // unusual happened (e.g. Google returned no email — see
        // google.strategy.ts's extractGoogleProfile). Same
        // fail-safe/fail-visible treatment as every other unexpected
        // case below.
        logger.warn('Google OAuth callback reached with no profile on req.googleProfile');
        if (mobileOAuth) await cleanupMobileOAuth().catch(() => undefined);
        res.redirect(errorRedirect('?error=google_auth_failed'));
        return;
      }

      // Native account deletion is bound to the app session that initiated
      // the PKCE flow. It never creates a replacement login session.
      if (mobileOAuth?.purpose === 'delete') {
        if (!mobileOAuth.userId || !mobileOAuth.sessionId) {
          throw new UnauthorizedError('Invalid account deletion flow', 'INVALID_OAUTH_FLOW');
        }
        const userId = await authService.verifyGoogleReauthForSessionIdentity(
          mobileOAuth.userId,
          mobileOAuth.sessionId,
          profile
        );
        // Create the one-time PKCE receipt before committing deletion. If Redis
        // is unavailable, the account remains intact and the user can retry.
        const ticket = crypto.randomBytes(32).toString('base64url');
        const ticketHash = crypto.createHash('sha256').update(ticket, 'utf8').digest('hex');
        const stored = await redis.set(
          `auth:google:mobile-delete-ticket:${ticketHash}`,
          JSON.stringify({ challenge: mobileOAuth.challenge, accountDeleted: true }),
          'EX',
          90,
          'NX'
        );
        if (stored !== 'OK') throw new Error('Unable to create native account deletion receipt');
        await usersService.deleteMe(userId);
        await cleanupMobileOAuth();
        res.redirect(`marketplat://oauth/callback?ticket=${encodeURIComponent(ticket)}&action=deleted`);
        return;
      }

      // (purpose and base are read above, before the try, so the
      // failure path can be context-aware — see errorRedirect's own
      // comment. The purpose cookie was cleared there too, so a
      // replayed callback URL cannot re-enter the same branch.)
      if (purpose === 'link') {
        const refreshToken = getRefreshTokenFromCookie(req);
        if (!refreshToken) {
          res.redirect(errorRedirect('?error=session_expired'));
          return;
        }
        await authService.linkGoogleFromRefreshToken(refreshToken, profile);
        res.redirect(`${base}settings?tab=security&google=linked`);
        return;
      }

      if (purpose === 'delete') {
        const refreshToken = getRefreshTokenFromCookie(req);
        if (!refreshToken) {
          res.redirect(`${base}settings?tab=account&delete=reauth_required`);
          return;
        }
        const userId = await authService.verifyGoogleReauthForSession(refreshToken, profile);
        await usersService.deleteMe(userId);
        clearRefreshTokenCookie(res);
        clearCsrfCookie(res);
        clearSessionHintCookie(res);
        res.redirect(`${base}login?account=deleted`);
        return;
      }

      if (purpose === 'verify') {
        // Google has already proven the email is verified
        // (extractGoogleProfile only accepts email_verified === true).
        // Mark the account verified and drop the user on /dashboard
        // with ?verified=1 so the banner can show a one-shot
        // confirmation toast; no session is issued.
        const { alreadyVerified } = await authService.verifyEmailViaGoogle(profile.email);
        const suffix = alreadyVerified ? '' : '?verified=1';
        res.redirect(`${base}dashboard${suffix}`);
        return;
      }

      if (purpose === 'reset') {
        // Issue a reset token and hand the user straight to
        // /reset-password; the token in the URL is the only proof
        // required, exactly as if they had clicked a link in a reset
        // email. Null return (no such active account) redirects to a
        // generic error without revealing whether the email exists.
        const token = await authService.issueResetTokenViaGoogle(profile.email);
        if (!token) {
          res.redirect(`${base}forgot-password?error=email_not_found`);
          return;
        }
        res.redirect(`${base}reset-password?token=${token}&via=google`);
        return;
      }

      // Default flow: sign-in (or sign-up), unchanged.
      const result = await authService.loginWithGoogle(
        profile,
        getClientIp(req),
        getUserAgent(req)
      );
      if (mobileOAuth) {
        // Never expose JWTs or refresh cookies through a custom-scheme URL.
        // Store the session server-side and return only a one-time 90-second
        // ticket bound to the PKCE challenge generated by the native app.
        const ticket = crypto.randomBytes(32).toString('base64url');
        const ticketHash = crypto.createHash('sha256').update(ticket, 'utf8').digest('hex');
        const stored = await redis.set(
          `auth:google:mobile-ticket:${ticketHash}`,
          JSON.stringify({ challenge: mobileOAuth.challenge, result }),
          'EX',
          90,
          'NX'
        );
        if (stored !== 'OK') throw new Error('Unable to create native OAuth handoff ticket');
        await cleanupMobileOAuth();
        res.redirect(`marketplat://oauth/callback?ticket=${encodeURIComponent(ticket)}`);
        return;
      }

      setSessionCookies(res, result.tokens.refreshToken);

      // FEAT-GOOGLE-COMPLETE-PROFILE: a brand-new Google signup (Case 3
      // in loginWithGoogle) comes back with needsProfileCompletion true
      // — send them to the completion step instead of the home page so
      // they confirm their name and pick a city before using the app.
      // Existing/linked accounts (Case 1/2) are always false here and
      // land on the home page exactly as before.
      const postLoginPath = result.user.needsProfileCompletion ? 'complete-profile' : '';
      res.redirect(`${env.frontendUrl}${env.frontendUrl.endsWith('/') ? '' : '/'}${postLoginPath}`);
    } catch (error) {
      // Deliberately does NOT call next(error): this request came from
      // a top-level browser navigation with no frontend JS listening
      // for a JSON error body on this exact response — errorMiddleware
      // would just render a bare JSON blob in the user's address bar.
      // A redirect back to /login with an error flag is the correct
      // failure UX for a redirect-based flow, mirroring how e.g.
      // GitHub/Google's own OAuth-consumer examples handle this.
      logger.error('Google OAuth callback failed', {
        error: error instanceof Error ? error.message : error,
      });
      // pass the specific AppError.code
      // through so the login page can show a targeted message. The key
      // case is OAUTH_EMAIL_ALREADY_REGISTERED: without this, a user who
      // tries Google first sees only "google_auth_failed" and has no
      // way to know they should sign in with their existing password
      // instead. Falls back to the generic error flag when the code is
      // unknown, matching prior behavior for non-AppError throws.
      const code = error instanceof AppError ? error.code : undefined;
      const suffix = code ? `&code=${encodeURIComponent(code)}` : '';
      if (mobileOAuth) await cleanupMobileOAuth().catch(() => undefined);
      res.redirect(errorRedirect(`?error=google_auth_failed${suffix}`));
    }
  },
  /** Create a short-lived native Google step-up flow bound to this live session. */
  mobileGoogleDeleteStart: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { body } = mobileGoogleDeleteStartSchema.parse({ body: req.body });
      await authService.assertGoogleDeletionAvailable(user.userId, user.sessionId);
      const flowId = crypto.randomBytes(32).toString('hex');
      const stored = await redis.set(
        `auth:google:mobile-flow:${flowId}`,
        JSON.stringify({
          challenge: body.codeChallenge,
          purpose: 'delete',
          userId: user.userId,
          sessionId: user.sessionId,
        }),
        'EX',
        600,
        'NX'
      );
      if (stored !== 'OK') throw new Error('Unable to create native Google deletion flow');
      res.status(201).json(successResponse('Google re-authentication flow created', { flowId }));
    } catch (error) {
      next(error);
    }
  },

  /** Consume the one-time PKCE receipt for a completed native account deletion. */
  mobileGoogleDeleteExchange: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { body } = mobileGoogleExchangeSchema.parse({ body: req.body });
      const challenge = crypto
        .createHash('sha256')
        .update(body.verifier, 'utf8')
        .digest('base64url');
      const ticketHash = crypto.createHash('sha256').update(body.ticket, 'utf8').digest('hex');
      const ticketKey = `auth:google:mobile-delete-ticket:${ticketHash}`;
      const consumeScript = `
        local raw = redis.call('GET', KEYS[1])
        if not raw then return false end
        local payload = cjson.decode(raw)
        if payload.challenge ~= ARGV[1] or payload.accountDeleted ~= true then return false end
        redis.call('DEL', KEYS[1])
        return raw
      `;
      const raw = await redis.eval(consumeScript, 1, ticketKey, challenge);
      if (typeof raw !== 'string') {
        throw new UnauthorizedError('Google deletion receipt is invalid, expired, or already used');
      }
      clearRefreshTokenCookie(res);
      clearCsrfCookie(res);
      clearSessionHintCookie(res);
      res.status(200).json(successResponse('Account deleted', { accountDeleted: true }));
    } catch (error) {
      next(error);
    }
  },

  /**
   * POST /auth/mobile/google/exchange — exchange a short-lived, PKCE-bound
   * native OAuth ticket for the ordinary cookie-backed mobile session.
   * The ticket is consumed atomically so concurrent/replayed exchanges fail.
   */
  mobileGoogleExchange: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { body } = mobileGoogleExchangeSchema.parse({ body: req.body });
      const challenge = crypto
        .createHash('sha256')
        .update(body.verifier, 'utf8')
        .digest('base64url');
      const ticketHash = crypto.createHash('sha256').update(body.ticket, 'utf8').digest('hex');
      const ticketKey = `auth:google:mobile-ticket:${ticketHash}`;
      const consumeScript = `
        local raw = redis.call('GET', KEYS[1])
        if not raw then return false end
        local payload = cjson.decode(raw)
        if payload.challenge ~= ARGV[1] then return false end
        redis.call('DEL', KEYS[1])
        return raw
      `;
      const raw = await redis.eval(consumeScript, 1, ticketKey, challenge);
      if (typeof raw !== 'string') {
        throw new UnauthorizedError('Google sign-in ticket is invalid, expired, or already used');
      }
      const payload = JSON.parse(raw) as {
        challenge?: string;
        result?: {
          tokens?: { accessToken?: string; refreshToken?: string };
          user?: { id?: string };
        };
      };
      if (
        payload.challenge !== challenge ||
        typeof payload.result?.tokens?.accessToken !== 'string' ||
        typeof payload.result.tokens.refreshToken !== 'string' ||
        typeof payload.result.user?.id !== 'string'
      ) {
        throw new UnauthorizedError('Google sign-in ticket is invalid');
      }
      respondWithSession(
        res,
        200,
        'Google login successful',
        payload.result as unknown as { tokens: { accessToken: string; refreshToken: string } }
      );
    } catch (error) {
      next(error);
    }
  },

  /**
   * POST /auth/verify-email — public, no auth
   * required. The token itself IS the proof of ownership; the user
   * might not be logged in (e.g. clicked the link from a phone).
   */
  verifyEmail: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { body } = verifyEmailSchema.parse({ body: req.body });
      await authService.verifyEmail(body.token);
      res.status(200).json(successResponse('Email verified', { emailVerified: true }));
    } catch (error) {
      next(error);
    }
  },

  /**
   * POST /auth/resend-verification — requires
   * auth. Rate-limited at the route layer. The service rejects with
   * EMAIL_ALREADY_VERIFIED if the user is already verified.
   */
  resendVerification: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      await authService.resendVerification(user.userId);
      res.status(200).json(successResponse('Verification email sent'));
    } catch (error) {
      next(error);
    }
  },
};
