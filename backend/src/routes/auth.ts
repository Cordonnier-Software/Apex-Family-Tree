import { Router } from 'express';
import { UserRepository } from '../repositories/UserRepository.js';
import {
  hashPassword,
  verifyPassword,
  generateAccessToken,
  generateRefreshToken,
  hashToken,
  toSafeUser,
  getRefreshExpiryMs,
  validatePassword,
  type TokenPayload,
} from '../services/auth.js';
import { requireAuth } from '../middleware/auth.js';
import { setAuthCookies, clearAuthCookies } from '../services/session.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { InviteCodeRepository } from '../repositories/InviteCodeRepository.js';
import { recordChange } from '../services/audit.js';
import { clientIp, runWithContext } from '../services/requestContext.js';
import { getDatabase } from '../db/connection.js';
import { SettingsRepository } from '../repositories/SettingsRepository.js';
import { createEmailService, composeMessage } from '../services/email.js';
import { createNotificationService, emailChannel } from '../services/notifications.js';
import { createLogger } from '../services/logger.js';
import { getPublicTreeSettings } from '../services/publicTree/settings.js';

export const authRouter = Router();
const userRepo = new UserRepository();
const logger = createLogger();
const emailService = createEmailService(logger);
const notifications = createNotificationService(logger, [emailChannel(emailService)]);

/** #88: allow_registration lets people ask for an account without an invite;
 *  an admin approves each one. It never opens sign-up without approval. */
function selfRegistrationOpen(): boolean {
  return new SettingsRepository().getSettingValue('allow_registration') === 'true';
}

/* Told by email; neither may hold up or fail the request that caused it. */
function announceRegistration(user: { email: string; display_name: string }) {
  void notifications.notifyAdmins({
    title: 'New account request',
    body: [
      `${user.display_name} (${user.email}) has asked for an account.`,
      'They cannot sign in until an admin approves the request.',
    ],
    path: '/admin/users',
    linkLabel: 'Review requests',
  });
  void emailService
    .send(
      composeMessage(user.email, 'Your account request', [
        `Hello ${user.display_name},`,
        'Thanks for asking to join. An administrator will review your request, and you will get another email when your account is ready.',
      ]),
    )
    .catch((error) => logger.warn(`Registration receipt to ${user.email} not sent`, error));
}

/* Each request can email someone, so it is limited like sign-up is. */
const resetLimiter = rateLimit({
  limit: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Too many password reset attempts. Please wait 15 minutes and try again.',
});

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const sqlTime = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');

/**
 * POST /api/auth/forgot-password
 *
 * Answers the same whether or not the address has an account, and does not
 * wait for the email, so neither the reply nor how long it takes says who is
 * registered. Only active accounts get a link: a pending request has no
 * password worth recovering yet, and a suspended account stays shut.
 */
authRouter.post('/forgot-password', resetLimiter, (req, res) => {
  const reply = () =>
    res.json({ message: 'If an account with that email exists, a password reset link has been sent.' });
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const user = email ? userRepo.findByEmail(email) : undefined;
    if (!user || user.status !== 'active') {
      reply();
      return;
    }

    const rawToken = generateRefreshToken();
    const now = Date.now();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const id = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');

    const db = getDatabase();
    db.transaction(() => {
      // Only the newest link works; asking again retires the earlier ones.
      db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL').run(user.id);
      db.prepare(
        'INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(id, user.id, hashToken(rawToken), sqlTime(now + RESET_TOKEN_TTL_MS), sqlTime(now));
    })();

    void emailService.sendPasswordReset(user.email, rawToken);
    reply();
  } catch (error) {
    logger.error('Forgot-password request failed', error);
    reply();
  }
});

/**
 * POST /api/auth/reset-password
 *
 * Spends the emailed token and sets the new password. Every session the
 * account had is ended, as with an admin reset: whoever had the old password
 * should not stay signed in on the strength of it.
 */
authRouter.post('/reset-password', resetLimiter, async (req, res) => {
  try {
    const { token, password } = req.body ?? {};
    if (typeof token !== 'string' || !token.trim()) {
      res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
      return;
    }
    const passwordError = validatePassword(password);
    if (passwordError) {
      res.status(400).json({ error: passwordError });
      return;
    }

    const db = getDatabase();
    const row = db
      .prepare('SELECT id, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = ?')
      .get(hashToken(token.trim())) as
      | { id: string; user_id: string; expires_at: string; used_at: string | null }
      | undefined;
    const now = sqlTime(Date.now());
    const user = row ? userRepo.findById(row.user_id) : undefined;
    if (!row || row.used_at || row.expires_at <= now || !user || user.status !== 'active') {
      res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
      return;
    }

    const passwordHash = await hashPassword(password as string);
    const spent = db.transaction(() => {
      // Conditional, so two submissions of one link cannot both succeed.
      const used = db
        .prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL')
        .run(now, row.id).changes;
      if (used === 0) return false;
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, now, user.id);
      db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL').run(user.id);
      db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(user.id);
      return true;
    })();
    if (!spent) {
      res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
      return;
    }

    runWithContext({ userId: user.id, ipAddress: clientIp(req) }, () => {
      recordChange('update', 'user', user.id, { password_reset: false }, { password_reset: true }, {
        label: user.email,
        via: 'reset_link',
      });
    });

    res.json({ message: 'Password updated. You can sign in with it now.' });
  } catch (error) {
    logger.error('Password reset failed', error);
    res.status(500).json({ error: 'Password reset failed' });
  }
});

/* GET /api/auth/registration — what the sign-in and sign-up pages may offer
   besides signing in: "request an account", and the public tree (#95). */
authRouter.get('/registration', (_req, res) => {
  const publicTree = getPublicTreeSettings();
  res.json({
    selfRegistration: selfRegistrationOpen(),
    publicTree: publicTree.enabled && publicTree.login_link,
  });
});

// POST /api/auth/setup — Create admin account (first-run only)
authRouter.post('/setup', async (req, res) => {
  try {
    if (userRepo.hasAdmin()) {
      res.status(409).json({ error: 'Admin account already exists' });
      return;
    }

    const { email, display_name, password } = req.body;

    if (!email || !display_name || !password) {
      res.status(400).json({ error: 'Email, display_name, and password are required' });
      return;
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      res.status(400).json({ error: passwordError });
      return;
    }

    const passwordHash = await hashPassword(password);
    const user = userRepo.create({ email, display_name, password_hash: passwordHash, role: 'admin' });

    const payload: TokenPayload = { userId: user.id, email: user.email, role: user.role };
    const accessToken = generateAccessToken(payload);
    const rawRefreshToken = generateRefreshToken();
    const refreshExpiryMs = getRefreshExpiryMs();

    const db = getDatabase();
    const now = new Date().toISOString().replace('T', ' ').replace('Z', '');
    const expiresAt = new Date(Date.now() + refreshExpiryMs).toISOString().replace('T', ' ').replace('Z', '');
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const tokenId = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');

    db.prepare(
      'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(tokenId, user.id, hashToken(rawRefreshToken), expiresAt, now);

    userRepo.updateLastLogin(user.id);
    setAuthCookies(res, accessToken, rawRefreshToken, refreshExpiryMs);
    res.status(201).json({ user: toSafeUser(user) });
  } catch {
    res.status(500).json({ error: 'Failed to create admin account' });
  }
});


/* Guessing an eight-character code is the whole attack on self-registration, so
   the endpoint is slowed down rather than the code lengthened past what anyone
   will type. Login gets the same treatment: it had no limit at all. */
const registerLimiter = rateLimit({
  limit: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Too many sign-up attempts. Please wait 15 minutes and try again.',
});

/**
 * POST /api/auth/register
 *
 * Accepts either the short invite code an admin reads out, or the long token
 * from an emailed invitation link. They are the same transaction from here on:
 * both say which role the new account gets, and both are spent as the account
 * is created.
 */
authRouter.post('/register', registerLimiter, async (req, res) => {
  try {
    const { code, token, email, display_name, password } = req.body ?? {};

    if (!email || typeof email !== 'string' || !email.includes('@')) {
      res.status(400).json({ error: 'A valid email address is required' });
      return;
    }
    if (!display_name || typeof display_name !== 'string' || !display_name.trim()) {
      res.status(400).json({ error: 'Display name is required' });
      return;
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      res.status(400).json({ error: passwordError });
      return;
    }

    const db = getDatabase();
    const codeRepo = new InviteCodeRepository();

    // Resolve whichever credential was offered into a role to grant.
    let role: string;
    let via: 'invite_code' | 'invite_token';
    let inviteCodeId: string | null = null;
    let inviteTokenId: string | null = null;

    if (typeof code === 'string' && code.trim()) {
      const invite = codeRepo.findByCode(code);
      const reason = codeRepo.rejectionReason(invite);
      if (reason || !invite) {
        res.status(400).json({ error: reason ?? 'That invite code is not valid' });
        return;
      }
      role = invite.role;
      via = 'invite_code';
      inviteCodeId = invite.id;
    } else if (typeof token === 'string' && token.trim()) {
      // invite_tokens stores the hash; the raw token is what was emailed.
      const invite = db.prepare(
        'SELECT id, email, role, expires_at, used_at FROM invite_tokens WHERE token = ?',
      ).get(hashToken(token.trim())) as
        { id: string; email: string; role: string; expires_at: string; used_at: string | null } | undefined;

      const now = new Date().toISOString().replace('T', ' ').replace('Z', '');
      if (!invite || invite.used_at || invite.expires_at <= now) {
        res.status(400).json({ error: 'That invitation is not valid or has expired' });
        return;
      }
      // The invitation named an address; it is not transferable.
      if (invite.email.toLowerCase() !== email.trim().toLowerCase()) {
        res.status(400).json({ error: 'This invitation was issued to a different email address' });
        return;
      }
      role = invite.role;
      via = 'invite_token';
      inviteTokenId = invite.id;
    } else if (selfRegistrationOpen()) {
      return requestAccount(req, res, email.trim(), (display_name as string).trim(), password as string);
    } else {
      res.status(400).json({ error: 'An invite code is required' });
      return;
    }

    if (userRepo.findByEmail(email.trim())) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    const passwordHash = await hashPassword(password as string);
    const now = new Date().toISOString().replace('T', ' ').replace('Z', '');

    /* Spending the invitation and creating the account are one write. If they
       were not, a failure between them would either consume a code without
       producing an account or -- worse -- leave a single-use code spendable
       twice. consume() carries its own conditions, so two people redeeming the
       last use at the same moment cannot both succeed. */
    const rawRefreshToken = generateRefreshToken();
    const refreshExpiryMs = getRefreshExpiryMs();
    const refreshExpiresAt = new Date(Date.now() + refreshExpiryMs).toISOString().replace('T', ' ').replace('Z', '');
    const refreshBytes = new Uint8Array(16);
    crypto.getRandomValues(refreshBytes);
    const refreshTokenId = Array.from(refreshBytes).map(b => b.toString(16).padStart(2, '0')).join('');

    let user: ReturnType<typeof userRepo.create> | undefined;
    const redeem = db.transaction(() => {
      if (inviteCodeId && !codeRepo.consume(inviteCodeId)) {
        throw new Error('invite_spent');
      }
      if (inviteTokenId) {
        const spent = db.prepare(
          'UPDATE invite_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL',
        ).run(now, inviteTokenId).changes > 0;
        if (!spent) throw new Error('invite_spent');
      }

      user = userRepo.create({
        email: email.trim(),
        display_name: (display_name as string).trim(),
        password_hash: passwordHash,
        role: role as 'admin' | 'editor' | 'limited_editor' | 'viewer',
      });

      /* Inside the transaction with the rest. Written afterwards, a failure
         here would leave the account created and the code spent while the
         caller got a 500 and no cookie -- unable to sign in, unable to sign
         up again, and holding a code that now says it has been used. */
      db.prepare(
        'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(refreshTokenId, user.id, hashToken(rawRefreshToken), refreshExpiresAt, now);
    });

    try {
      redeem();
    } catch (error) {
      if (error instanceof Error && error.message === 'invite_spent') {
        res.status(400).json({ error: 'That invite code has already been used' });
        return;
      }
      throw error;
    }

    const created = user!;
    const payload: TokenPayload = { userId: created.id, email: created.email, role: created.role };
    const accessToken = generateAccessToken(payload);

    /* /auth is mounted before the context middleware, so the audit layer would
       otherwise record no address at all. The actor is genuinely nobody: the
       account did not exist when the request began. */
    runWithContext({ userId: null, ipAddress: clientIp(req) }, () => {
      recordChange('create', 'user', created.id, null, toSafeUser(created), {
        label: created.email,
        via,
        role: created.role,
      });
    });

    userRepo.updateLastLogin(created.id);
    setAuthCookies(res, accessToken, rawRefreshToken, refreshExpiryMs);
    res.status(201).json({ user: toSafeUser(created) });
  } catch {
    res.status(500).json({ error: 'Registration failed' });
  }
});

/**
 * Self-registration (#88): the account is created 'pending', with the lowest
 * role, and no session -- the person cannot sign in until an admin approves
 * them (POST /admin/users/:id/approve), which is also where the role is set.
 */
async function requestAccount(
  req: import('express').Request,
  res: import('express').Response,
  email: string,
  displayName: string,
  password: string,
) {
  if (userRepo.findByEmail(email)) {
    res.status(409).json({ error: 'An account with this email already exists' });
    return;
  }

  const user = userRepo.create({
    email,
    display_name: displayName,
    password_hash: await hashPassword(password),
    role: 'viewer',
    status: 'pending',
  });

  runWithContext({ userId: null, ipAddress: clientIp(req) }, () => {
    recordChange('create', 'user', user.id, null, toSafeUser(user), {
      label: user.email,
      via: 'self_registration',
      role: user.role,
    });
  });

  announceRegistration(user);
  res.status(202).json({ pending: true });
}

// POST /api/auth/login
authRouter.post(
  '/login',
  rateLimit({ limit: 10, windowMs: 15 * 60 * 1000, message: 'Too many sign-in attempts. Please wait and try again.' }),
  async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const user = userRepo.findByEmail(email);
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    if (user.status !== 'active' && user.status !== 'pending') {
      res.status(403).json({ error: 'Account is disabled' });
      return;
    }

    const validPassword = await verifyPassword(user.password_hash, password);
    if (!validPassword) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    /* Only after the password: otherwise this would tell anyone which
       addresses have a request waiting. */
    if (user.status === 'pending') {
      res.status(403).json({
        error: 'Your account is waiting for an administrator to approve it.',
        code: 'pending_approval',
      });
      return;
    }

    const payload: TokenPayload = { userId: user.id, email: user.email, role: user.role };
    const accessToken = generateAccessToken(payload);
    const rawRefreshToken = generateRefreshToken();
    const refreshExpiryMs = getRefreshExpiryMs();

    const db = getDatabase();
    const now = new Date().toISOString().replace('T', ' ').replace('Z', '');
    const expiresAt = new Date(Date.now() + refreshExpiryMs).toISOString().replace('T', ' ').replace('Z', '');
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const tokenId = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');

    db.prepare(
      'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(tokenId, user.id, hashToken(rawRefreshToken), expiresAt, now);

    userRepo.updateLastLogin(user.id);
    setAuthCookies(res, accessToken, rawRefreshToken, refreshExpiryMs);
    res.json({ user: toSafeUser(user) });
  } catch {
    res.status(500).json({ error: 'Login failed' });
  }
});

// POST /api/auth/logout
authRouter.post('/logout', (req, res) => {
  try {
    const refreshToken = req.cookies?.refresh_token;
    if (refreshToken) {
      const db = getDatabase();
      db.prepare('DELETE FROM refresh_tokens WHERE token_hash = ?').run(hashToken(refreshToken));
    }

    clearAuthCookies(res);
    res.json({ message: 'Logged out' });
  } catch {
    clearAuthCookies(res);
    res.json({ message: 'Logged out' });
  }
});

// POST /api/auth/refresh
authRouter.post('/refresh', (req, res) => {
  try {
    const rawRefreshToken = req.cookies?.refresh_token;
    if (!rawRefreshToken) {
      res.status(401).json({ error: 'Refresh token required' });
      return;
    }

    const db = getDatabase();
    const tokenHash = hashToken(rawRefreshToken);
    const storedToken = db
      .prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?')
      .get(tokenHash) as { id: string; user_id: string; expires_at: string } | undefined;

    if (!storedToken) {
      clearAuthCookies(res);
      res.status(401).json({ error: 'Invalid refresh token' });
      return;
    }

    const now = new Date().toISOString().replace('T', ' ').replace('Z', '');
    if (storedToken.expires_at < now) {
      db.prepare('DELETE FROM refresh_tokens WHERE id = ?').run(storedToken.id);
      clearAuthCookies(res);
      res.status(401).json({ error: 'Refresh token expired' });
      return;
    }

    const user = userRepo.findById(storedToken.user_id);
    if (!user || user.status !== 'active') {
      db.prepare('DELETE FROM refresh_tokens WHERE id = ?').run(storedToken.id);
      clearAuthCookies(res);
      res.status(401).json({ error: 'User not found or disabled' });
      return;
    }

    // Rotate refresh token
    db.prepare('DELETE FROM refresh_tokens WHERE id = ?').run(storedToken.id);

    const payload: TokenPayload = { userId: user.id, email: user.email, role: user.role };
    const newAccessToken = generateAccessToken(payload);
    const newRawRefreshToken = generateRefreshToken();
    const refreshExpiryMs = getRefreshExpiryMs();

    const expiresAt = new Date(Date.now() + refreshExpiryMs).toISOString().replace('T', ' ').replace('Z', '');
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const tokenId = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');

    db.prepare(
      'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(tokenId, user.id, hashToken(newRawRefreshToken), expiresAt, now);

    setAuthCookies(res, newAccessToken, newRawRefreshToken, refreshExpiryMs);
    res.json({ user: toSafeUser(user) });
  } catch {
    res.status(500).json({ error: 'Token refresh failed' });
  }
});

// GET /api/auth/me
authRouter.get('/me', requireAuth, (req, res) => {
  try {
    const user = userRepo.findById(req.user!.userId);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    res.json({ user: toSafeUser(user) });
  } catch {
    res.status(500).json({ error: 'Failed to fetch user' });
  }
});
