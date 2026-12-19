import crypto from 'node:crypto';
import { Employee, RolePermission, ROLES, User, UserSession } from '../models/index.js';
import { ENV } from '../config/env.js';
import { AppError } from '../utils/response.js';
import { stripNoSqlOperators } from '../utils/normalize.js';

export const SESSION_COOKIE = 'databank_sid';
export const CSRF_COOKIE = 'databank_csrf';

export function hashToken(token) {
  return crypto.createHash('sha256').update(token + ENV.sessionSecret).digest('hex');
}

export function sanitizeInputMiddleware(req, _res, next) {
  if (req.body && typeof req.body === 'object') req.body = stripNoSqlOperators(req.body);
  if (req.query && typeof req.query === 'object') {
    for (const k of Object.keys(req.query)) {
      if (k.startsWith('$')) delete req.query[k];
    }
  }
  next();
}

export async function requireAuth(req, _res, next) {
  try {
    const authHeader = req.headers.authorization;
    const bearerSid =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';
    const headerSid =
      typeof req.headers['x-session-token'] === 'string'
        ? req.headers['x-session-token'].trim()
        : '';
    const isTabMode = req.headers['x-tab-session'] === '1';
    const rawSid = headerSid || bearerSid || (isTabMode ? '' : req.cookies?.[SESSION_COOKIE]);
    if (!rawSid) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');

    const session = await UserSession.findOne({
      sessionTokenHash: hashToken(rawSid),
      revokedAt: null,
    });
    if (!session) throw new AppError(401, 'SESSION_INVALID', 'Session expired or invalid');

    const now = new Date();
    if (session.absoluteExpiresAt < now || session.idleExpiresAt < now) {
      session.revokedAt = now;
      await session.save();
      throw new AppError(401, 'SESSION_EXPIRED', 'Your session has expired. Please log in again.');
    }

    const user = await User.findOne({ _id: session.userId, deletedAt: null });
    if (!user || !user.isActive) {
      session.revokedAt = now;
      await session.save();
      throw new AppError(401, 'ACCOUNT_INACTIVE', 'Your account is deactivated. Contact Super Admin.');
    }

    // Slide idle timeout
    session.lastActivityAt = now;
    session.idleExpiresAt = new Date(now.getTime() + ENV.sessionIdleMs);
    await session.save();

    const employee =
      user.role === ROLES.SUPER_ADMIN
        ? null
        : await Employee.findOne({ userId: user._id, deletedAt: null }).lean();

    if (user.role !== ROLES.SUPER_ADMIN && (!employee || employee.status !== 'ACTIVE')) {
      throw new AppError(401, 'ACCOUNT_INACTIVE', 'Employee account is inactive.');
    }

    req.user = user;
    req.employee = employee;
    req.session = session;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireCsrf(req, _res, next) {
  const safe = ['GET', 'HEAD', 'OPTIONS'];
  if (safe.includes(req.method)) return next();
  if (!req.session) return next();
  const headerToken = req.headers['x-csrf-token'];
  if (!headerToken || headerToken !== req.session.csrfToken) {
    return next(new AppError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token'));
  }
  return next();
}

export function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to access this resource'));
    }
    return next();
  };
}

export function requirePermission(moduleName, action) {
  return async (req, _res, next) => {
    try {
      if (!req.user) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      if (req.user.role === ROLES.SUPER_ADMIN) return next();

      const rp = await RolePermission.findOne({
        roleCode: req.user.role,
        module: moduleName,
        action,
      }).lean();

      if (!rp || !rp.allowed) {
        throw new AppError(403, 'PERMISSION_DENIED', `Permission denied for ${moduleName}:${action}`);
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
