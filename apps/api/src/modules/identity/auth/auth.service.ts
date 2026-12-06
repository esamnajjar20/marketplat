import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { authRepository } from './auth.repository';
import { prisma } from '../../../config/prisma';
import crypto from 'crypto';
import { hashPassword, comparePasswordOrDummy } from '../../../shared/auth/hash';
import {
  signTokenPair,
  rotateTokenPair,
  verifyRefreshToken,
  getTokenRemainingTTL,
  TokenPair,
} from '../../../shared/auth/jwt';
import { tokenStore } from '../../../shared/auth/tokenStore';
import { atomicRefreshRotate, RotateResult, hashToken } from '../../../shared/locks/refreshLock';
import { sessionRedis as redis } from '../../../config/redis';
import { userCache } from '../../../shared/cache/userCache';
import { auditLog, AuditEvent } from '../../../shared/audit/auditLog';
import { emailService } from '../../../shared/email/emailService';
import { sendSecurityAlert } from '../../../shared/auth/securityAlert';
import { withOAuthAccountResolutionLock } from '../../../shared/locks/oauthLock';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { UnauthorizedError } from '../../../shared/errors/UnauthorizedError';
import { TooManyRequestsError } from '../../../shared/errors/TooManyRequestsError';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { AppError } from '../../../shared/errors/AppError';
import { RegisterInput, LoginInput } from './auth.validation';
import { logger } from '../../../shared/observability/logger';
import { GoogleProfileData } from './google.strategy';
import { sleep } from '../../../shared/utils/sleep';
import type { UserRole } from '@marketplat/contracts';

const MAX_EMAIL_ATTEMPTS = 5;
// 500 attempts/hour avoids false lockouts on carrier-grade NAT while
// MAX_IP_DISTINCT_EMAILS remains the stronger credential-spray signal.
const MAX_IP_ATTEMPTS = 500;
// Distinct failed emails detect credential spraying without treating
// ordinary carrier-grade NAT password mistakes as a single attacker.
const MAX_IP_DISTINCT_EMAILS = 300;
const LOCKOUT_DURATION = 30 * 60;

/** Keep forgot-password responses from revealing account existence by timing. */
const FORGOT_PASSWORD_MIN_MS = 700;

/** Opaque auth tokens are persisted only as SHA-256 digests. Legacy plaintext
 * rows remain readable during their existing TTL and are converted to a digest
 * atomically when redeemed. */
function hashOpaqueToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

async function findPasswordResetRecord(token: string) {
  const tokenHash = hashOpaqueToken(token);
  const hashed = await prisma.passwordResetToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });
  if (hashed) return hashed;
  // Backward compatibility for links issued before the tokenHash migration.
  return prisma.passwordResetToken.findUnique({
    where: { token },
    include: { user: true },
  });
}

async function findEmailVerificationRecord(token: string) {
  const tokenHash = hashOpaqueToken(token);
  const hashed = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });
  if (hashed) return hashed;
  // Backward compatibility for links issued before the tokenHash migration.
  return prisma.emailVerificationToken.findUnique({
    where: { token },
    include: { user: true },
  });
}

export interface AuthResult {
  tokens: Omit<TokenPair, 'sessionId'>;
  // FEAT-GOOGLE-COMPLETE-PROFILE: optional, present (and meaningful)
  // only from loginWithGoogle — register()/login() never set it, so
  // it's simply absent/falsy there, matching those accounts always
  // having needsProfileCompletion=false. authController.googleCallback
  // reads this to pick the post-login redirect target.
  user: {
    id: string;
    name: string;
    email: string;
    role: UserRole;
    needsProfileCompletion?: boolean;
    // FIX FEAT-EMAIL-VERIFY: present on every response. Frontend uses
    // this to render a "verify your email" banner. Google-signup
    // users come through as true (see authRepository.createWithGoogle);
    // local registrations default to false until the verify-email
    // link is clicked.
    emailVerified?: boolean;
  };
}

/**
 * Issues a new session for a user who just registered or logged in:
 * signs the token pair, persists the refresh token, warms the user cache,
 * and shapes the AuthResult. register() and login() differ only in which
 * audit event they log (and login's also includes the sessionId), so this
 * shared setup is factored out rather than duplicated in both places.
 */
async function issueSession(
  user: {
    id: string;
    name: string;
    email: string;
    role: UserRole;
    needsProfileCompletion?: boolean;
    emailVerified?: boolean;
  },
  ip: string,
  userAgent: string
): Promise<{ result: AuthResult; sessionId: string }> {
  const tokens = signTokenPair(user.id);

  try {
    await tokenStore.saveRefreshToken(user.id, tokens.sessionId, tokens.refreshToken, {
      userAgent,
      rawIp: ip,
      ip,
      createdAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
    });

    await userCache.set({
      id: user.id,
      role: user.role,
      isActive: true,
      emailVerified: user.emailVerified,
      needsProfileCompletion: Boolean(user.needsProfileCompletion),
    });
  } catch (error) {
    // Session persistence and cache warming span Redis commands. If either
    // fails, remove the unique session id even when the Redis write timed out
    // after committing; this avoids leaving a refresh credential that the
    // caller never received. This is deliberately scoped to this new session.
    await Promise.allSettled([
      tokenStore.deleteRefreshToken(user.id, tokens.sessionId),
      userCache.invalidate(user.id),
    ]);
    throw error;
  }

  return {
    sessionId: tokens.sessionId,
    result: {
      tokens: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
      },
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        needsProfileCompletion: user.needsProfileCompletion,
        emailVerified: user.emailVerified,
      },
    },
  };
}

export const authService = {
  register: async (
    input: RegisterInput,
    ip = 'unknown',
    userAgent = 'unknown'
  ): Promise<AuthResult> => {
    const existingEmail = await authRepository.findByEmail(input.email);
    if (existingEmail) throw new BadRequestError('Email already in use', 'EMAIL_ALREADY_EXISTS');

    if (input.phone) {
      const existingPhone = await authRepository.findByPhone(input.phone);
      if (existingPhone)
        throw new BadRequestError('Phone number already in use', 'PHONE_ALREADY_EXISTS');
    }

    const passwordHash = await hashPassword(input.password);
    const user = await authRepository.create({
      name: input.name,
      email: input.email,
      passwordHash,
      phone: input.phone,
      city: input.city,
    });

    // FIX M-001: user creation (PostgreSQL) and issueSession (Redis: refresh
    // token save + cache warm) are not covered by a single transaction —
    // they can't be, since they hit two different data stores. If Redis
    // (or anything else inside issueSession) fails after the user row above
    // already committed, the user would be left orphaned: present in
    // PostgreSQL with no valid session, unable to log in (no session to
    // reach) and unable to register again (email already taken). Since a
    // true distributed transaction isn't available here, we compensate:
    // on any issueSession failure, best-effort delete the just-created
    // user so the email becomes free again and the caller gets a clean
    // error to retry against, instead of a permanently stuck account.
    let result: AuthResult;
    try {
      ({ result } = await issueSession(user, ip, userAgent));
    } catch (err) {
      try {
        await authRepository.deleteById(user.id);
      } catch (cleanupErr) {
        logger.error('Failed to clean up orphaned user after issueSession failure', {
          userId: user.id,
          cleanupError: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
        });
      }
      logger.error('issueSession failed during registration', {
        userId: user.id,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new AppError('Registration failed, please try again', 503);
    }

    auditLog({ event: AuditEvent.REGISTER, userId: user.id, ip, userAgent }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
    );

    // FIX FEAT-EMAIL-VERIFY: fire-and-forget (same contract as
    // forgotPassword's dispatch) — a slow or failing verification
    // email must never block the registration response. Failure is
    // logged; the user can request a re-send from the banner.
    void (async () => {
      try {
        const token = crypto.randomBytes(32).toString('hex');
        const expiry = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h

        // Clear any prior unused tokens for this user — same
        // bounded-table pattern as forgotPassword.
        await prisma.emailVerificationToken.deleteMany({
          where: { userId: user.id, used: false },
        });
        await prisma.emailVerificationToken.create({
          data: { token: null, tokenHash: hashOpaqueToken(token), userId: user.id, expiresAt: expiry },
        });

        await emailService.sendVerificationEmail(user.email, token);
        logger.info('Verification email dispatched', { userId: user.id });
      } catch (err) {
        logger.error('Failed to dispatch verification email', {
          userId: user.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();

    return result;
  },

  login: async (input: LoginInput, ip = 'unknown', userAgent = 'unknown'): Promise<AuthResult> => {
    // FIX LOGIN-EMAIL-NORMALIZE: the lockout/attempt machinery below
    // keys off this string; authRepository.findByEmail normalizes
    // internally but Redis keys do not. Without normalizing here, an
    // attacker defeats MAX_EMAIL_ATTEMPTS entirely by cycling the
    // case of a victim's email — "Victim@x.com", "victim@x.com",
    // "VICTIM@X.COM" — each variant maps to a different Redis key,
    // none of them ever reaches 5, and the account never locks. The
    // same string is used for clearFailedLogins on success, so a
    // legitimately-typed login with different casing from the stored
    // form previously left the failure counter from another variant
    // still standing. 256 case-permutations of an 8-char local part ×
    // 5 attempts = ~1280 tries per 30-minute window before the real
    // (case-sensitive) lockout fires on any one key.
    const normalizedEmail = input.email.trim().toLowerCase();

    const [isEmailLocked, rawIpStats] = await Promise.all([
      tokenStore.isAccountLocked(normalizedEmail),
      tokenStore.getIpStats(ip),
    ]);
    // A missing result must not crash authentication (for example when a
    // Redis adapter is temporarily unavailable or a partial test double is
    // used). The real tokenStore already normalizes Redis command errors to
    // zero counts; keep the same fail-open contract at this boundary too.
    const ipStats = rawIpStats ?? { attempts: 0, distinctEmails: 0 };

    if (isEmailLocked) {
      throw new TooManyRequestsError(
        'Account temporarily locked. Try again in 30 minutes',
        'ACCOUNT_LOCKED'
      );
    }

    // FIX IP-NAT-SMART-COUNTER: two independent signals.
    //
    // 1) Volume — MAX_IP_ATTEMPTS (500). Same meaning as before, just
    //    raised 10x. On a NAT tower the counter is cleared by any
    //    successful login from that IP (see clearFailedLogins), so
    //    ordinary user churn keeps it far below this ceiling.
    //
    // 2) Spray signature — MAX_IP_DISTINCT_EMAILS (300). The number
    //    of DISTINCT emails that failed from this IP within the hour.
    //    A busy tower's failures concentrate on a handful of
    //    forgetful subscribers; a credential-stuffing run hits
    //    hundreds of unrelated addresses. This is the signal the
    //    plain counter cannot provide, and the only one that actually
    //    catches spraying during a busy window.
    //
    // Both branches log the discriminating field so a real attack or
    // a false positive leaves a visible trail in the app logs.
    if (ipStats.attempts >= MAX_IP_ATTEMPTS) {
      logger.warn('IP locked: volume threshold reached', {
        ip,
        attempts: ipStats.attempts,
        distinctEmails: ipStats.distinctEmails,
      });
      throw new TooManyRequestsError(
        'Too many requests from this network. Please try again later',
        'TOO_MANY_ATTEMPTS_FROM_IP'
      );
    }

    if (ipStats.distinctEmails >= MAX_IP_DISTINCT_EMAILS) {
      logger.warn('IP locked: distinct-email spray signature', {
        ip,
        attempts: ipStats.attempts,
        distinctEmails: ipStats.distinctEmails,
      });
      throw new TooManyRequestsError(
        'Too many requests from this network. Please try again later',
        'TOO_MANY_ATTEMPTS_FROM_IP'
      );
    }

    const user = await authRepository.findByEmail(normalizedEmail);

    // FIX LOGIN-TIMING-01: run a bcrypt compare unconditionally, using a
    // fixed dummy hash when the target user (or that user's passwordHash)
    // does not exist. Before this, the "no such user" branch returned
    // in a few milliseconds while "user exists, password wrong" cost a
    // full bcrypt comparison (~250ms at SALT_ROUNDS=12, ~half that at
    // the current 11 — see AUTH-PERF-01 in hash.ts). The gap is
    // trivially measurable over the wire and lets an unauthenticated
    // attacker enumerate registered emails by submitting candidates and
    // reading response latency — CWE-208. See comparePasswordOrDummy's
    // own docblock in hash.ts for the exact mechanism.
    //
    // Note the OAUTH-01 "Google-only account" case (user exists, but
    // passwordHash is null) now takes the same wall-clock time as a
    // wrong-password attempt, closing the same leak for that branch
    // too.
    const hashToCheck = user?.passwordHash ?? null;
    const isPasswordValid = await comparePasswordOrDummy(input.password, hashToCheck);

    if (!user || !user.passwordHash) {
      // FIX LOGIN-EMAIL-NORMALIZE + FIX LOGIN-AUDIT-NOUSER: two issues
      // in this branch.
      //
      // 1) Used to key on the raw input email while findByEmail
      //    normalized — see FIX LOGIN-EMAIL-NORMALIZE above. Now uses
      //    the same normalized key throughout this handler so the
      //    counter actually accumulates across case variants.
      //
      // 2) Used to skip auditLog entirely when the email did not
      //    match any account. The wrong-password branch below DOES
      //    log (with userId set). That left a monitoring blind spot:
      //    an email-enumeration scan against unknown addresses was
      //    invisible in the audit table, and a brute-force attempt
      //    against a real email that happened to be typed slightly
      //    wrong never triggered a security alert. Now emits a
      //    LOGIN_FAILED row with no userId (the account genuinely
      //    isn't known at this point) and fires the same security
      //    alert as the wrong-password branch once the lockout
      //    threshold is crossed.
      const { emailAttempts } = await tokenStore.incrementFailedLogins(normalizedEmail, ip);

      auditLog({
        event: AuditEvent.LOGIN_FAILED,
        ip,
        userAgent,
        details: { emailAttempts, reason: 'no_such_account' },
      }).catch(error =>
        reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
      );

      if (emailAttempts >= MAX_EMAIL_ATTEMPTS) {
        await tokenStore.lockAccount(normalizedEmail, LOCKOUT_DURATION);
        logger.warn('Account locked (no matching user)', { email: normalizedEmail, ip });
        // No sendSecurityAlert here: without a userId there is no
        // "account" to alert the owner of. The audit row above is the
        // only durable record — which is exactly what was missing.
        throw new TooManyRequestsError(
          'Account temporarily locked. Try again in 30 minutes',
          'ACCOUNT_LOCKED'
        );
      }
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    if (!isPasswordValid) {
      const { emailAttempts } = await tokenStore.incrementFailedLogins(normalizedEmail, ip);

      auditLog({
        event: AuditEvent.LOGIN_FAILED,
        userId: user.id,
        ip,
        userAgent,
        details: { emailAttempts },
      }).catch(error =>
        reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
      );

      if (emailAttempts >= MAX_EMAIL_ATTEMPTS) {
        await tokenStore.lockAccount(normalizedEmail, LOCKOUT_DURATION);
        logger.warn('Account locked', { email: normalizedEmail, ip });

        sendSecurityAlert({
          userId: user.id,
          ip,
          event: 'ACCOUNT_LOCKED',
          details: { email: normalizedEmail },
        }).catch(error =>
          reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
        );

        throw new TooManyRequestsError(
          'Account temporarily locked. Try again in 30 minutes',
          'ACCOUNT_LOCKED'
        );
      }
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    // FIX LOGIN-DEACTIVATED-ORACLE-01: this check used to sit BEFORE the
    // password check. Anyone who only knew an email address (no password)
    // could therefore tell "this account exists AND was deactivated" apart
    // from every other failure — an enumeration oracle that also exposed
    // an account's moderation state. It now runs only once the caller has
    // proven the password, so a wrong password on a deactivated account is
    // indistinguishable from a wrong password on any other account (and is
    // counted by the same lockout machinery above), while the real owner
    // still gets the specific, actionable ACCOUNT_DEACTIVATED message.
    if (!user.isActive) {
      throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
    }

    await tokenStore.clearFailedLogins(normalizedEmail, ip);

    const { result, sessionId } = await issueSession(user, ip, userAgent);

    auditLog({
      event: AuditEvent.LOGIN_SUCCESS,
      userId: user.id,
      ip,
      userAgent,
      sessionId,
    }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
    );

    return result;
  },

  /**
   * FIX OAUTH-01 — Google OAuth login/signup/link.
   *
   * Called from auth.controller.ts's googleCallback handler with the
   * profile data google.strategy.ts's verify callback attached to
   * req.user. Three cases, checked in this order:
   *
   *   1. googleId already linked to a user  -> plain login.
   *   2. No googleId match, but the email already has a (local or
   *      previously-Google) account -> link this Google identity onto
   *      that existing account (never creates a duplicate user for an
   *      email that already exists — same "email is the one true
   *      identity key" rule register() already enforces for local
   *      signup).
   *   3. Neither matches -> brand-new user, provider='google', no
   *      passwordHash. Deliberately does NOT create a SellerProfile
   *      (see auth.repository.ts's createWithGoogle comment) —
   *      becoming a seller stays an explicit opt-in via POST /sellers
   *      for every account regardless of how it was created,
   *      unchanged from existing behavior.
   *
   * Reuses issueSession() (the same helper register()/login() call)
   * for the actual token-issuing/session-establishing step, so a
   * Google-authenticated session is byte-for-byte the same shape (JWT
   * pair, refresh token persisted via tokenStore, user cache warmed)
   * as a local one — auth.controller.ts's respondWithSession,
   * /auth/refresh, /auth/logout, session listing/revocation, and the
   * frontend's AuthHydrationProvider all keep working completely
   * unchanged for a Google-originated session.
   *
   * Wrapped in withOAuthAccountResolutionLock keyed by email: two
   * concurrent callbacks for the same email (double-click, two tabs)
   * must not both pass the "no existing account" check and both
   * attempt to create/link — see oauthLock.ts's own comment.
   */
  /**
   * Step-up proof for an irreversible account deletion. The Google subject
   * must already be linked to this exact marketplace account; matching only
   * an email address is deliberately insufficient. The refresh cookie must
   * also belong to a currently-live session for the same user.
   */
  /**
   * Validate a native Google step-up against the exact session that initiated
   * the flow. The session is checked again after the external browser round-trip
   * so logout/revocation during consent invalidates the pending deletion.
   */
  verifyGoogleReauthForSessionIdentity: async (
    userId: string,
    sessionId: string,
    profile: GoogleProfileData
  ): Promise<string> => {
    if (!(await tokenStore.isSessionActive(userId, sessionId))) {
      throw new UnauthorizedError('Session expired. Please login again', 'SESSION_EXPIRED');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, googleId: true, isActive: true },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
    }
    if (
      !user.googleId ||
      user.googleId !== profile.googleId ||
      user.email.trim().toLowerCase() !== profile.email.trim().toLowerCase()
    ) {
      throw new UnauthorizedError(
        'The Google identity is not linked to this account',
        'GOOGLE_REAUTH_MISMATCH'
      );
    }
    return user.id;
  },

  /** Refuse to start native deletion re-auth unless this exact user has a linked Google identity. */
  assertGoogleDeletionAvailable: async (userId: string, sessionId: string): Promise<void> => {
    if (!(await tokenStore.isSessionActive(userId, sessionId))) {
      throw new UnauthorizedError('Session expired. Please login again', 'SESSION_EXPIRED');
    }
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { googleId: true, isActive: true },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
    }
    if (!user.googleId) {
      throw new BadRequestError(
        'No linked Google account is available for re-authentication',
        'GOOGLE_REAUTH_UNAVAILABLE'
      );
    }
  },

  verifyGoogleReauthForSession: async (
    refreshToken: string,
    profile: GoogleProfileData
  ): Promise<string> => {
    const genericError = new UnauthorizedError(
      'Session expired. Please login again',
      'SESSION_EXPIRED'
    );
    let payload;
    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      throw genericError;
    }

    if (!(await tokenStore.isSessionActive(payload.userId, payload.sessionId))) {
      throw genericError;
    }
    const valid = await tokenStore.validateRefreshToken(
      payload.userId,
      payload.sessionId,
      refreshToken
    );
    if (!valid) throw genericError;

    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, email: true, googleId: true, isActive: true },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
    }
    if (
      !user.googleId ||
      user.googleId !== profile.googleId ||
      user.email.trim().toLowerCase() !== profile.email.trim().toLowerCase()
    ) {
      throw new UnauthorizedError(
        'The Google identity is not linked to this account',
        'GOOGLE_REAUTH_MISMATCH'
      );
    }

    return user.id;
  },

  /**
   * Link a verified Google identity to the currently authenticated
   * session represented by the refresh-token cookie. This is used only
   * by the explicit Settings -> Security flow; it never creates a
   * session and never links by email alone.
   */
  linkGoogleFromRefreshToken: async (
    refreshToken: string,
    profile: GoogleProfileData
  ): Promise<void> => {
    const genericError = new UnauthorizedError(
      'Session expired. Please login again',
      'SESSION_EXPIRED'
    );
    let payload;
    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      throw genericError;
    }

    if (!(await tokenStore.isSessionActive(payload.userId, payload.sessionId))) {
      throw genericError;
    }
    const valid = await tokenStore.validateRefreshToken(
      payload.userId,
      payload.sessionId,
      refreshToken
    );
    if (!valid) throw genericError;

    const user = await authRepository.findByEmail(profile.email);
    if (!user || user.id !== payload.userId) {
      throw new BadRequestError(
        'The Google account email must match the email on your marketplace account',
        'GOOGLE_LINK_EMAIL_MISMATCH'
      );
    }
    if (!user.isActive) {
      throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
    }

    return withOAuthAccountResolutionLock(profile.email, async () => {
      const existingGoogleUser = await authRepository.findByGoogleId(profile.googleId);
      if (existingGoogleUser && existingGoogleUser.id !== user.id) {
        throw new BadRequestError(
          'This Google account is already linked to another marketplace account',
          'GOOGLE_ALREADY_LINKED_ELSEWHERE'
        );
      }

      if (user.googleId === profile.googleId) return;

      await authRepository.linkGoogleAccount(user.id, profile.googleId);
      await userCache.invalidate(user.id);
      auditLog({
        event: AuditEvent.OAUTH_ACCOUNT_LINKED,
        userId: user.id,
        sessionId: payload.sessionId,
        details: { provider: 'google', source: 'settings' },
      }).catch(error =>
        reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
      );
    });
  },

  loginWithGoogle: async (
    profile: GoogleProfileData,
    ip = 'unknown',
    userAgent = 'unknown'
  ): Promise<AuthResult> => {
    return withOAuthAccountResolutionLock(profile.email, async () => {
      // Case 1: this Google account has already signed in here before.
      const byGoogleId = await authRepository.findByGoogleId(profile.googleId);

      if (byGoogleId) {
        if (!byGoogleId.isActive) {
          throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
        }

        const { result, sessionId } = await issueSession(byGoogleId, ip, userAgent);

        auditLog({
          event: AuditEvent.OAUTH_LOGIN,
          userId: byGoogleId.id,
          ip,
          userAgent,
          sessionId,
          details: { provider: 'google' },
        }).catch(error =>
          reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
        );

        return result;
      }

      // Case 2: no googleId match — but does this email already exist?
      // See the collision guard below for why we no longer link blindly.
      const byEmail = await authRepository.findByEmail(profile.email);

      if (byEmail) {
        if (!byEmail.isActive) {
          throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
        }

        // FIX OAUTH-EMAIL-COLLISION-01: the previous behavior linked
        // the Google identity to whatever account already held this
        // email, on the assumption that "email exists in our DB"
        // implied "the requester owns that email." That assumption is
        // false here: register() has no email-verification step, so
        // anyone can pre-register a LOCAL account under any email they
        // like. An attacker who knows a victim's email could register
        // locally with that email (choosing their own password), wait
        // for the victim to click "Sign in with Google," and the
        // victim's first Google sign-in would silently link their
        // Google identity onto the attacker's local account. The
        // attacker retains the local password they chose, giving
        // permanent account access: read messages, change password,
        // impersonate. Requiring proof of a prior Google link on the
        // account closes this without breaking any legitimate flow.
        if (byEmail.googleId && byEmail.googleId !== profile.googleId) {
          // The account is already linked to a DIFFERENT Google identity.
          // Silently replacing one Google identity with another is not
          // something this app supports — googleId is a single-value
          // link. Refuse and let an operator resolve manually.
          logger.warn(
            'Google sign-in blocked: account already linked to a different Google identity',
            { userId: byEmail.id }
          );
          throw new UnauthorizedError(
            'This account is already linked to a different Google identity',
            'GOOGLE_ALREADY_LINKED_ELSEWHERE'
          );
        }

        if (!byEmail.googleId) {
          // Local-only account (no Google identity ever attached). The
          // requester has proven ownership of the Google account with
          // this email — but this local account was created without
          // proving anything about email ownership, so we have no way
          // to know the two belong to the same person. Refuse and
          // redirect the legitimate owner to the password flow, then
          // an explicit link from Settings.
          logger.warn(
            'Google sign-in blocked: local account exists with this email but has no Google link',
            { userId: byEmail.id }
          );
          throw new UnauthorizedError(
            'An account already exists with this email. Sign in with your password, then link Google from Settings.',
            'OAUTH_EMAIL_ALREADY_REGISTERED'
          );
        }

        // Defensive fallthrough — byEmail.googleId === profile.googleId
        // would have been matched by Case 1's findByGoogleId above and
        // returned early. Kept for the (theoretical) race where the two
        // lookups see different DB states; if it does fire, the user
        // has legitimately proven control of both identities, so
        // linking is correct.
        const linked = await authRepository.linkGoogleAccount(byEmail.id, profile.googleId);
        // GET /users/me includes provider/googleId; invalidate the private
        // profile representation before warming the auth/session projection.
        await userCache.invalidate(linked.id);
        const { result, sessionId } = await issueSession(linked, ip, userAgent);

        auditLog({
          event: AuditEvent.OAUTH_ACCOUNT_LINKED,
          userId: linked.id,
          ip,
          userAgent,
          sessionId,
          details: { provider: 'google', previousProvider: byEmail.provider },
        }).catch(error =>
          reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
        );

        logger.info('Linked Google account to existing user', { userId: linked.id });

        return result;
      }

      // Case 3: brand-new user. No SellerProfile — see this function's
      // own doc comment and createWithGoogle's.
      const created = await authRepository.createWithGoogle({
        name: profile.name,
        email: profile.email,
        googleId: profile.googleId,
        avatarUrl: profile.avatarUrl,
      });

      const { result, sessionId } = await issueSession(created, ip, userAgent);

      auditLog({
        event: AuditEvent.OAUTH_SIGNUP,
        userId: created.id,
        ip,
        userAgent,
        sessionId,
        details: { provider: 'google' },
      }).catch(error =>
        reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
      );

      return result;
    });
  },

  refresh: async (refreshToken: string): Promise<Omit<TokenPair, 'sessionId'>> => {
    // Unified message for every failure case — we don't reveal the reason
    const genericError = new UnauthorizedError(
      'Session expired. Please login again',
      'SESSION_EXPIRED'
    );

    let payload;
    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      throw genericError;
    }

    /**
     * BUGFIX (found during a post-implementation code audit): this
     * function previously never checked user.isActive anywhere in its
     * path — a deactivated account (via usersService.deleteMe, or an
     * admin's adminService.toggleUserActive) could keep minting fresh
     * access tokens off a still-valid refresh token for up to its full
     * 7-day lifetime. auth.middleware.ts DOES check isActive on every
     * authenticated request, which limits some of the practical impact
     * (a token minted here would still be rejected on its next use if
     * the account is already inactive by then) — but that's a
     * different, narrower protection than actually refusing to issue
     * the token in the first place, and it doesn't help at all for the
     * brief window between deactivation and this check's absence
     * being the ONLY thing standing between "account is deactivated"
     * and "still-valid session keeps working." Both toggleUserActive
     * and deleteMe already call tokenStore.deleteAllRefreshTokens() on
     * deactivation, but that's best-effort cleanup (a transient Redis
     * failure, or simply a token grabbed a moment before deactivation
     * completed, both bypass it) — it should never have been the ONLY
     * layer keeping a deactivated account from refreshing, the same
     * way isActive is independently re-checked on every request rather
     * than trusting that logout/deleteMe always successfully revoked
     * everything. This check is deliberately placed before
     * atomicRefreshRotate — no reason to spend an atomic Redis
     * rotation on a token that's going to be rejected regardless once
     * we already know the account is inactive.
     *
     * Uses userCache.getOrFetch (same helper + same cached field
     * auth.middleware.ts already relies on for this exact check on
     * every request) rather than a fresh prisma.user.findUnique — this
     * is now called on every /auth/refresh, a genuinely high-traffic
     * path since PROD-FIX-15 (every page load attempts a refresh), so
     * reusing the existing cache (with its Single-Flight dedup and
     * explicit invalidation from deleteMe/toggleUserActive on
     * deactivation) avoids adding a fresh DB round-trip per refresh
     * call. The up-to-~5-minute cache staleness window this trades
     * away is the same one auth.middleware.ts already accepts for the
     * identical check, and both deactivation paths already call
     * userCache.invalidate() explicitly, so a real deactivation is
     * reflected immediately rather than waiting out the TTL.
     */
    // Refuse legacy/orphan refresh credentials without their authoritative
    // session metadata; otherwise refresh could succeed only to issue an Access
    // Token that the next authenticated API request immediately rejects.
    // REFRESH-PARALLEL-01: isSessionActive (Redis) and the userCache read
    // (Redis hit on the warm path) are independent — fire both together and
    // save one serial round trip on every /auth/refresh. Failure semantics
    // are unchanged: either one failing rejects the Promise.all and lands in
    // the same catch path as before (a Redis error surfaces as a 5xx via the
    // controller, exactly like the previous serial awaits).
    const [sessionActive, cachedUser] = await Promise.all([
      tokenStore.isSessionActive(payload.userId, payload.sessionId),
      userCache.getOrFetch(payload.userId),
    ]);
    if (!sessionActive) {
      throw genericError;
    }

    if (!cachedUser || !cachedUser.isActive) {
      throw genericError;
    }

    const newTokens = rotateTokenPair(payload.userId, payload.sessionId);

    const result = await atomicRefreshRotate(
      payload.userId,
      payload.sessionId,
      refreshToken,
      newTokens.refreshToken
    );

    switch (result) {
      case RotateResult.SUCCESS: {
        // REFRESH-GRACE-01: cache the freshly-issued pair under the OLD
        // token's hash for 60s. A concurrent refresh (SW replay vs page,
        // two tabs, rapid F5) that arrives with the same old token after
        // the first rotation completed is a race, not theft. Without this
        // the second caller hits TOKEN_MISMATCH and the whole session is
        // revoked + a security alert is emailed.
        //
        // REFRESH-PARALLEL-01: the grace write and the two bookkeeping
        // writes (FIX M-026: extendSession / updateSessionLastSeen are
        // secondary bookkeeping on top of a rotation that has *already*
        // succeeded) are independent Redis ops — they now run in parallel
        // instead of three serial round trips. All three are still
        // awaited before the response: the grace key in particular must
        // exist before a fast concurrent retry can arrive, and awaiting
        // the bookkeeping keeps its failure window identical to before
        // (best-effort + log, never masks a successful refresh).
        const graceKey = `refresh:grace:${payload.userId}:${payload.sessionId}:${hashToken(refreshToken)}`;
        const [graceResult, extendResult, lastSeenResult] = await Promise.allSettled([
          redis.setex(graceKey, 60, JSON.stringify(newTokens)),
          tokenStore.extendSession(payload.userId, payload.sessionId),
          tokenStore.updateSessionLastSeen(payload.userId, payload.sessionId),
        ]);
        if (graceResult.status === 'rejected') {
          logger.warn('Failed to write refresh grace key', {
            userId: payload.userId,
            error: graceResult.reason instanceof Error ? graceResult.reason.message : String(graceResult.reason),
          });
        }
        if (extendResult.status === 'rejected' || lastSeenResult.status === 'rejected') {
          const failure = (extendResult.status === 'rejected' ? extendResult : lastSeenResult) as PromiseRejectedResult;
          logger.warn(
            'Failed to extend session / update last-seen after successful token rotation',
            {
              userId: payload.userId,
              sessionId: payload.sessionId,
              error: failure.reason instanceof Error ? failure.reason.message : String(failure.reason),
            }
          );
        }
        auditLog({
          event: AuditEvent.TOKEN_REFRESHED,
          userId: payload.userId,
          sessionId: payload.sessionId,
        }).catch(error =>
          reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
        );
        return newTokens;
      }

      case RotateResult.TOKEN_MISMATCH: {
        // REFRESH-GRACE-01: before treating this as theft, check the
        // grace cache. If the SAME old token was rotated within the
        // last 60s, this is a concurrent caller (SW + page, two tabs,
        // F5) — return the same tokens the first caller got.
        try {
          const graceKey = `refresh:grace:${payload.userId}:${payload.sessionId}:${hashToken(refreshToken)}`;
          const cached = await redis.get(graceKey);
          if (cached) {
            logger.info('Refresh grace hit — returning cached rotation', {
              userId: payload.userId,
              sessionId: payload.sessionId,
            });
            return JSON.parse(cached) as Omit<TokenPair, 'sessionId'>;
          }
        } catch (err) {
          logger.warn('Refresh grace lookup failed', {
            userId: payload.userId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        // Fall through to the real theft-handling path below.
        // سرقة محتملة — نلغي كل الجلسات
        await tokenStore.deleteAllRefreshTokens(payload.userId);
        await userCache.invalidate(payload.userId);

        Promise.all([
          auditLog({
            event: AuditEvent.TOKEN_REUSE_DETECTED,
            userId: payload.userId,
            sessionId: payload.sessionId,
          }),
          sendSecurityAlert({
            userId: payload.userId,
            sessionId: payload.sessionId,
            event: 'TOKEN_REUSE',
          }),
        ]).catch(error =>
          reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
        );

        logger.warn('Refresh token reuse detected — all sessions invalidated', {
          userId: payload.userId,
        });
        throw genericError;
      }

      case RotateResult.TOKEN_NOT_FOUND:
        // الجلسة انتهت — لا نعاقب المستخدم
        throw genericError;

      case RotateResult.REDIS_ERROR:
        logger.error('Redis error during token rotation', { userId: payload.userId });
        throw new AppError('Service temporarily unavailable', 503);
    }
  },

  logout: async (
    userId: string,
    sessionId: string,
    accessToken: string,
    ip = 'unknown'
  ): Promise<void> => {
    const ttl = getTokenRemainingTTL(accessToken);

    await Promise.all([
      tokenStore.deleteRefreshToken(userId, sessionId),
      ttl > 0 ? tokenStore.blacklistAccessToken(accessToken, ttl) : Promise.resolve(),
    ]);

    auditLog({ event: AuditEvent.LOGOUT, userId, sessionId, ip }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
    );
  },

  logoutAll: async (userId: string, accessToken: string, ip = 'unknown'): Promise<void> => {
    const ttl = getTokenRemainingTTL(accessToken);

    await Promise.all([
      tokenStore.deleteAllRefreshTokens(userId),
      userCache.invalidate(userId),
      ttl > 0 ? tokenStore.blacklistAccessToken(accessToken, ttl) : Promise.resolve(),
    ]);

    auditLog({ event: AuditEvent.LOGOUT_ALL, userId, ip }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
    );
  },

  revokeSession: async (userId: string, targetSessionId: string): Promise<void> => {
    // Fix 3 — تحقق من وجود الجلسة
    const meta = await tokenStore.getSessionMetadata(userId, targetSessionId);
    if (!meta) throw new NotFoundError('Session not found or already expired');

    await tokenStore.deleteRefreshToken(userId, targetSessionId);

    auditLog({
      event: AuditEvent.SESSION_REVOKED,
      userId,
      sessionId: targetSessionId,
    }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
    );
  },

  getSessions: async (userId: string, currentSessionId: string) =>
    tokenStore.getAllSessions(userId, currentSessionId),

  /**
   * Send password reset email.
   * In this implementation we return success regardless of whether the email
   * exists (prevents email enumeration). The token would normally be sent via
   * email — log it for now until an email provider is wired up.
   */
  // ── FEAT-GOOGLE-VERIFY-RESET ────────────────────────────────────
  // Two helpers used by auth.controller.ts's googleCallback when the
  // flow was started with ?purpose=verify or ?purpose=reset. Both
  // operate on the email that Google's extractGoogleProfile() has
  // already proven to be verified (that function rejects any profile
  // whose email_verified claim is not exactly true), so reaching here
  // means Google itself has vouched for this email's ownership.

  /**
   * Marks the account holding `email` as email-verified. Called when
   * the user clicks "تأكيد عبر Google" from the verify-email page —
   * equivalent in effect to clicking the link in the signup email,
   * without requiring a working outbound email provider.
   *
   * Idempotent: an already-verified user gets { alreadyVerified: true }
   * and the callback redirects to /dashboard without the toast. A
   * missing account throws UnauthorizedError (not NotFoundError) so
   * the same catch block in googleCallback handles it as a normal
   * OAuth failure rather than a 500.
   *
   * Deactivated accounts are rejected on the same principle as the
   * login path: an unverified deactivated user must not be able to
   * change state by proving Google ownership alone.
   */
  verifyEmailViaGoogle: async (email: string): Promise<{ alreadyVerified: boolean }> => {
    // Resolve through the shared case-insensitive repository boundary.
    const user = await authRepository.findByEmail(email);

    if (!user) {
      throw new UnauthorizedError(
        'No account found with this email',
        'GOOGLE_VERIFY_USER_NOT_FOUND'
      );
    }
    if (!user.isActive) {
      throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
    }
    if (user.emailVerified) {
      return { alreadyVerified: true };
    }

    // FIX VERIFY-GOOGLE-CLEANUP-TOKENS: also sweep any outstanding
    // email-verification tokens for this user. Two reasons: (a) a
    // verification email that was already in flight before the user
    // chose the Google path is now pointless, and (b) leaving it
    // marked used:false means the token lives until its 24h expiry —
    // if it ever leaks, it still marks the account verified later,
    // which is a no-op but writes an extra EMAIL_VERIFIED audit row
    // with no cause. Same pattern as verifyEmail's own single-use
    // treatment, just applied across all the user's pending tokens.
    await prisma.$transaction([
      prisma.emailVerificationToken.updateMany({
        where: { userId: user.id, used: false },
        data: { used: true },
      }),
      prisma.user.update({
        where: { id: user.id },
        data: { emailVerified: true, emailVerifiedAt: new Date() },
      }),
    ]);

    // Drop the cached user so the next request sees the new flag —
    // same pattern every other state change on User follows (see
    // issueSession's userCache.set above and loginWithGoogle's link
    // path).
    await userCache.invalidate(user.id);

    // FIX AUDIT-EVENT-VERIFY-GOOGLE: AuditEvent.EMAIL_VERIFIED already
    // exists in the Prisma enum (see schema.prisma's AuditEventType),
    // and verifyEmail() uses it for the email-link path. This helper
    // was writing LOGIN_SUCCESS with an action tag when it was first
    // added, on the assumption no dedicated constant existed. Aligned
    // with the email-link path now so audit queries that filter on
    // EMAIL_VERIFIED pick up both verification channels.
    auditLog({
      event: AuditEvent.EMAIL_VERIFIED,
      userId: user.id,
      ip: 'unknown',
      userAgent: 'unknown',
      details: { provider: 'google' },
    }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
    );

    return { alreadyVerified: false };
  },

  /**
   * Mints a password-reset token for the account holding `email` and
   * returns the raw token (to be put in the redirect URL). Mirrors
   * forgotPassword's token creation exactly (randomBytes(32), 1h
   * expiry, delete-prior-unused) — the only difference is the delivery
   * channel: instead of emailing the token, the caller already proved
   * ownership of the email via Google, so we hand it back inline.
   *
   * Returns null (rather than throwing) when there is no active
   * account, so the callback can redirect to /forgot-password with a
   * generic error without revealing whether the email exists — same
   * enumeration protection forgotPassword's timing floor provides.
   */
  issueResetTokenViaGoogle: async (email: string): Promise<string | null> => {
    // Resolve through the shared case-insensitive repository boundary.
    const user = await authRepository.findByEmail(email);

    if (!user || !user.isActive) {
      return null;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    // Same "at most one live token per user" rule as forgotPassword.
    await prisma.passwordResetToken.deleteMany({
      where: { userId: user.id, used: false },
    });

    await prisma.passwordResetToken.create({
      data: { token: null, tokenHash: hashOpaqueToken(token), userId: user.id, expiresAt: expiry },
    });

    auditLog({
      event: AuditEvent.LOGIN_SUCCESS,
      userId: user.id,
      ip: 'unknown',
      userAgent: 'unknown',
      details: { action: 'password_reset_via_google', provider: 'google' },
    }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
    );

    return token;
  },

  forgotPassword: async (email: string): Promise<void> => {
    // FIX FORGOT-PASSWORD-TIMING-01: start the clock before the DB
    // lookup so the sleep at the end accounts for whatever time was
    // already spent. See FORGOT_PASSWORD_MIN_MS's own comment.
    const startedAt = Date.now();

    // The repository owns email normalization and case-insensitive lookup.
    // Keep the timing floor around this shared lookup so existing and
    // non-existing addresses remain indistinguishable by response timing.
    const user = await authRepository.findByEmail(email);
    if (!user || !user.isActive) {
      // Silent — do not reveal existence. Enforce the timing floor
      // before returning so this branch is indistinguishable from the
      // "user exists" branch by response latency.
      const elapsed = Date.now() - startedAt;
      if (elapsed < FORGOT_PASSWORD_MIN_MS) {
        await sleep(FORGOT_PASSWORD_MIN_MS - elapsed);
      }
      return;
    }

    // FIX AUDIT-V3-04: randomBytes(32) (256-bit entropy) is the
    // conventional choice for security tokens like this, vs.
    // crypto.randomUUID() (122-bit, UUID v4). The practical risk
    // difference is negligible given the 3/hour rate limit on this
    // endpoint, but this is a zero-cost, zero-tradeoff change to the
    // more standard primitive — worth doing even though the previous
    // version was not meaningfully exploitable.
    const token = crypto.randomBytes(32).toString('hex');
    const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    // FIX AUDIT-V3-01: previously every forgotPassword call created a new
    // row with no cleanup of the user's prior unused tokens — a user who
    // forgets their password repeatedly accumulates one row per attempt
    // forever, with only the newest token ever valid. Deleting unused
    // tokens for this user before creating the new one keeps the table
    // bounded to at most one live token per user (used tokens are kept
    // as an audit trail, only unused/superseded ones are cleared).
    await prisma.passwordResetToken.deleteMany({
      where: { userId: user.id, used: false },
    });

    await prisma.passwordResetToken.create({
      data: { token: null, tokenHash: hashOpaqueToken(token), userId: user.id, expiresAt: expiry },
    });

    // FIX EMAIL-01: previously only logged — users had no way to
    // actually receive the reset link. emailService falls back to
    // logging on its own if SMTP isn't configured, so this call is
    // safe in any environment (dev/test/CI included).
    //
    // FIX FORGOT-PASSWORD-TIMING-01: intentionally NOT awaited. The
    // response no longer blocks on the SMTP round trip, so the
    // endpoint returns in a predictable (and floored) amount of time
    // regardless of SMTP provider health. The .catch() is essential —
    // an unhandled rejection here would crash the process on strict
    // Node, and the caller already told the user "if this email is
    // registered, a link will arrive" — a send failure is not
    // actionable there anyway. Logged so a real SMTP outage is
    // visible in the logs.
    emailService.sendPasswordResetEmail(user.email, token).catch(err => {
      logger.error('Failed to send password reset email', {
        userId: user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    // FIX AUDIT-V3-05 (reviewed, not changed): forgotPassword
    // intentionally does NOT revoke the account's existing sessions —
    // only resetPassword does, after the password has actually been
    // changed. Revoking sessions at the *request* stage (before any
    // verification that the requester is the account owner) would let
    // anyone who merely knows a victim's email address force-logout
    // their active session by hitting "forgot password" — a trivial
    // denial-of-service with no proof of account ownership required.
    // The actual mitigation already exists at the right point:
    // resetPassword revokes all sessions once the new password is set.
    logger.info('Password reset token generated and email dispatched', { userId: user.id });

    // FIX FORGOT-PASSWORD-TIMING-01: apply the same floor here so both
    // branches (existing vs nonexistent email) land within a few ms of
    // each other — see FORGOT_PASSWORD_MIN_MS's own comment. Since the
    // email send above is now fire-and-forget, the elapsed time on
    // this path is dominated by the DB write, which is well under the
    // floor on typical hardware.
    const elapsed = Date.now() - startedAt;
    if (elapsed < FORGOT_PASSWORD_MIN_MS) {
      await sleep(FORGOT_PASSWORD_MIN_MS - elapsed);
    }
  },

  resetPassword: async (token: string, newPassword: string): Promise<void> => {
    const record = await findPasswordResetRecord(token);

    if (!record || !record.user.isActive || record.expiresAt < new Date() || record.used) {
      throw new BadRequestError(
        'Password reset link is invalid or has expired',
        'INVALID_RESET_TOKEN'
      );
    }

    const passwordHash = await hashPassword(newPassword);

    // Revoke sessions before committing the password change. If Redis is not
    // available, fail before consuming the reset token or changing credentials;
    // this prevents old Access Tokens from surviving a post-commit Redis error.
    await tokenStore.deleteAllRefreshTokens(record.userId);

    // SEC-FIX: the initial `!record.used` check above reads the token's
    // state, but the password/token updates below don't happen until
    // after an `await hashPassword`. Two concurrent requests with the
    // same still-valid token both pass the check before either write
    // lands — classic check-then-act race — so both would proceed to
    // update the password, silently undoing whichever "wins" last.
    // Folding `used: false` into the token's own update as a
    // conditional WHERE (via updateMany, since Prisma's typed `update`
    // can't express a non-PK filter) makes the claim atomic: only the
    // request that actually flips used=false first gets count === 1
    // and is allowed to also write the new password. The loser's
    // updateMany matches zero rows and is rejected here — no password
    // update happens for it at all.
    // Claim the token and change the password in one database transaction.
    // The expiry predicate is repeated in the atomic claim: a token can expire
    // while password hashing runs, and the earlier read alone must not grant
    // a reset after its deadline. The transaction also prevents a DB failure
    // during the user update from consuming the token without changing the
    // password (or changing the password while leaving the token reusable).
    await prisma.$transaction(async tx => {
      const claim = await tx.passwordResetToken.updateMany({
        where: { id: record.id, used: false, expiresAt: { gt: new Date() } },
        data: { used: true, token: null, tokenHash: hashOpaqueToken(token) },
      });

      if (claim.count === 0) {
        throw new BadRequestError(
          'Password reset link is invalid or has expired',
          'INVALID_RESET_TOKEN'
        );
      }

      await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
    });

    // Sessions were revoked before the credential transaction above. Clear
    // the cached account projection only after the new password is committed.
    await userCache.invalidate(record.userId);

    // FIX AUTH-RESET-UNLOCK-01: the reset proves control of the mailbox, so
    // a lockout caused by earlier wrong-password attempts must not keep the
    // owner out for up to 30 more minutes. Best-effort: the password is
    // already changed and every session revoked — failing to lift the lock
    // must never turn a successful reset into an error response.
    try {
      await tokenStore.clearLoginLockout(record.user.email.trim().toLowerCase());
    } catch (err) {
      logger.warn('Failed to lift login lockout after password reset', {
        userId: record.userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    logger.info('Password reset completed', { userId: record.userId });
  },
  /**
   * FIX FEAT-EMAIL-VERIFY: consumes a token from the verification
   * email. Mirrors resetPassword's shape (single-use token, TTL
   * enforced at the row level). On success marks the user's
   * emailVerified = true and emailVerifiedAt = now. The token row is
   * marked used=true (kept as an audit trail, same as password reset).
   */
  verifyEmail: async (token: string): Promise<void> => {
    const record = await findEmailVerificationRecord(token);
    if (!record) {
      throw new BadRequestError(
        'Verification link is invalid or has expired',
        'INVALID_VERIFICATION_TOKEN'
      );
    }

    // Clicking a successfully consumed link again is idempotent. Expired or
    // consumed links do not grant verification unless the account is already
    // verified (for example, a second browser/device opened the same link).
    if (record.user.emailVerified) return;
    if (record.expiresAt < new Date() || record.used || !record.user.isActive) {
      throw new BadRequestError(
        'Verification link is invalid or has expired',
        'INVALID_VERIFICATION_TOKEN'
      );
    }

    await prisma.$transaction(async tx => {
      const claim = await tx.emailVerificationToken.updateMany({
        where: { id: record.id, used: false, expiresAt: { gt: new Date() } },
        data: { used: true, token: null, tokenHash: hashOpaqueToken(token) },
      });
      if (claim.count === 0) {
        const latest = await tx.user.findUnique({
          where: { id: record.userId },
          select: { emailVerified: true },
        });
        if (latest?.emailVerified) return;
        throw new BadRequestError(
          'Verification link is invalid or has expired',
          'INVALID_VERIFICATION_TOKEN'
        );
      }
      await tx.user.update({
        where: { id: record.userId },
        data: { emailVerified: true, emailVerifiedAt: new Date() },
      });
    });

    await userCache.invalidate(record.userId);
    auditLog({ event: AuditEvent.EMAIL_VERIFIED, userId: record.userId }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/auth/auth.service.ts', error)
    );
  },

  /**
   * FIX FEAT-EMAIL-VERIFY: re-sends the verification email for the
   * authenticated user. 3/hour rate limit applied at the route layer.
   * Idempotent for unverified users (clears old unused tokens, creates
   * a fresh one). Rejects with a clear error if the user is already
   * verified, rather than silently no-op'ing — the frontend banner
   * wouldn't be shown in that case anyway.
   */
  resendVerification: async (userId: string): Promise<void> => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, emailVerified: true, isActive: true },
    });
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    if (!user.isActive) {
      throw new UnauthorizedError('Account is deactivated', 'ACCOUNT_DEACTIVATED');
    }
    if (user.emailVerified) {
      throw new BadRequestError('Email is already verified', 'EMAIL_ALREADY_VERIFIED');
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiry = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await prisma.emailVerificationToken.deleteMany({
      where: { userId: user.id, used: false },
    });
    await prisma.emailVerificationToken.create({
      data: { token: null, tokenHash: hashOpaqueToken(token), userId: user.id, expiresAt: expiry },
    });

    await emailService.sendVerificationEmail(user.email, token);
    logger.info('Verification email re-sent', { userId: user.id });
  },
};
