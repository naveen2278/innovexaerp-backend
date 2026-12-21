import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import {
  Employee,
  Notification,
  RolePermission,
  ROLES,
  User,
  UserSession,
} from '../models/index.js';
import { ENV } from '../config/env.js';
import {
  CSRF_COOKIE,
  hashToken,
  requireAuth,
  requireCsrf,
  SESSION_COOKIE,
} from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { logActivity } from '../utils/audit.js';

const router = Router();

const MAX_FAILED = 5;
const LOCK_MS = 15 * 60 * 1000;

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required'),
  password: z.string().min(1, 'Password is required'),
  rememberMe: z.boolean().optional().default(false),
  tabSession: z.boolean().optional().default(false),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(6, 'New password must be at least 6 characters')
    .max(128, 'Password too long'),
});

function setSessionCookies(res, rawSid, csrfToken, maxAge) {
  const base = {
    sameSite: 'lax',
    secure: ENV.isProd,
    path: '/',
    maxAge,
  };
  res.cookie(SESSION_COOKIE, rawSid, { ...base, httpOnly: true });
  res.cookie(CSRF_COOKIE, csrfToken, { ...base, httpOnly: false });
}

async function buildAuthPayload(user, employee, csrfToken, sessionToken = undefined) {
  const perms = await RolePermission.find({ roleCode: user.role, allowed: true })
    .select('module action -_id')
    .lean();
  const permissionMap = {};
  for (const p of perms) {
    if (!permissionMap[p.module]) permissionMap[p.module] = [];
    permissionMap[p.module].push(p.action);
  }
  const unreadNotifications = await Notification.countDocuments({ userId: user._id, isRead: false });
  return {
    user: {
      id: user._id,
      username: user.username,
      role: user.role,
      isActive: user.isActive,
      mustChangePassword: employee?.employmentType === 'TEMPORARY' ? false : user.mustChangePassword,
      canChangePassword: employee?.employmentType !== 'TEMPORARY',
      lastLoginAt: user.lastLoginAt,
    },
    employee: employee
      ? {
          id: employee._id,
          employeeCode: employee.employeeCode,
          fullName: employee.fullName,
          email: employee.email,
          mobile: employee.mobile,
          role: employee.role,
          employmentType: employee.employmentType || 'PERMANENT',
          departmentCode: employee.departmentCode,
          designationCode: employee.designationCode,
          profileImage: employee.profileImage,
          status: employee.status,
        }
      : null,
    permissions: permissionMap,
    csrfToken,
    ...(sessionToken ? { sessionToken } : {}),
    unreadNotifications,
  };
}

router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { username, password, rememberMe, tabSession } = parseZod(loginSchema, req.body);
    const uname = username.toLowerCase();
    const user = await User.findOne({ username: uname, deletedAt: null });

    if (!user) {
      await logActivity({ req, action: 'LOGIN_FAILED', module: 'auth', description: `Unknown username: ${uname}` });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }

    if (user.lockUntil && user.lockUntil > new Date()) {
      const mins = Math.ceil((user.lockUntil.getTime() - Date.now()) / 60000);
      throw new AppError(429, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again in ${mins} minute(s).`);
    }

    if (!user.isActive) {
      await logActivity({ req, user, action: 'LOGIN_BLOCKED', module: 'auth', description: 'Inactive account login attempt' });
      throw new AppError(403, 'ACCOUNT_INACTIVE', 'Your account has been deactivated. Contact Super Admin.');
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      if (user.failedLoginAttempts >= MAX_FAILED) {
        user.lockUntil = new Date(Date.now() + LOCK_MS);
      }
      await user.save();
      await logActivity({ req, user, action: 'LOGIN_FAILED', module: 'auth', description: 'Invalid password' });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }

    const employee =
      user.role === ROLES.SUPER_ADMIN
        ? null
        : await Employee.findOne({ userId: user._id, deletedAt: null }).lean();

    if (user.role !== ROLES.SUPER_ADMIN && (!employee || employee.status !== 'ACTIVE')) {
      throw new AppError(403, 'ACCOUNT_INACTIVE', 'Employee account is inactive.');
    }

    // Reset lockout & create new session (session rotation)
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    user.lastLoginAt = new Date();
    user.lastLoginIp = req.ip || '';
    await user.save();

    const rawSid = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const absoluteMs = rememberMe ? ENV.sessionRememberMs : ENV.sessionAbsoluteMs;

    await UserSession.create({
      sessionTokenHash: hashToken(rawSid),
      csrfToken,
      userId: user._id,
      ip: req.ip || '',
      userAgent: req.headers['user-agent'] || '',
      rememberMe,
      lastActivityAt: new Date(now),
      idleExpiresAt: new Date(now + ENV.sessionIdleMs),
      absoluteExpiresAt: new Date(now + absoluteMs),
    });

    const isTabMode = tabSession || req.headers['x-tab-session'] === '1';
    if (!isTabMode) {
      setSessionCookies(res, rawSid, csrfToken, absoluteMs);
    }
    await logActivity({ req, user, action: 'LOGIN', module: 'auth', recordId: user._id, description: 'User logged in' });

    const payload = await buildAuthPayload(user, employee, csrfToken, rawSid);
    return ok(res, payload);
  })
);

router.post(
  '/logout',
  requireAuth,
  requireCsrf,
  asyncHandler(async (req, res) => {
    req.session.revokedAt = new Date();
    await req.session.save();
    if (req.headers['x-tab-session'] !== '1') {
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      res.clearCookie(CSRF_COOKIE, { path: '/' });
    }
    await logActivity({ req, action: 'LOGOUT', module: 'auth', recordId: req.user._id, description: 'User logged out' });
    return ok(res, { loggedOut: true });
  })
);

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const payload = await buildAuthPayload(req.user, req.employee, req.session.csrfToken);
    return ok(res, payload);
  })
);

router.post(
  '/change-password',
  requireAuth,
  requireCsrf,
  asyncHandler(async (req, res) => {
    if (req.employee?.employmentType === 'TEMPORARY') {
      throw new AppError(403, 'PASSWORD_CHANGE_LOCKED', 'Temporary employees cannot change their password.');
    }
    const { currentPassword, newPassword } = parseZod(changePasswordSchema, req.body);
    if (currentPassword === newPassword) {
      throw new AppError(422, 'SAME_PASSWORD', 'New password must be different from current password');
    }
    const valid = await bcrypt.compare(currentPassword, req.user.passwordHash);
    if (!valid) {
      throw new AppError(400, 'INVALID_PASSWORD', 'Current password is incorrect');
    }
    req.user.passwordHash = await bcrypt.hash(newPassword, 10);
    req.user.mustChangePassword = false;
    await req.user.save();

    // Revoke other active sessions for this user
    await UserSession.updateMany(
      { userId: req.user._id, _id: { $ne: req.session._id }, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );

    await logActivity({
      req,
      action: 'CHANGE_PASSWORD',
      module: 'auth',
      recordId: req.user._id,
      description: 'User changed password',
    });

    const payload = await buildAuthPayload(req.user, req.employee, req.session.csrfToken);
    return ok(res, payload);
  })
);

export default router;
