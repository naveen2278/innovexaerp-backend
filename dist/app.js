import mongoose from 'mongoose';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { ENV } from './config/env.js';
import { sanitizeInputMiddleware } from './middleware/auth.middleware.js';
import { AppError, fail, ok } from './utils/response.js';

import authRoutes from './routes/auth.routes.js';
import dashboardRoutes from './routes/dashboard.routes.js';
import employeeRoutes from './routes/employees.routes.js';
import roleRoutes from './routes/roles.routes.js';
import databankRoutes from './routes/databank.routes.js';
import tokenRoutes from './routes/tokens.routes.js';
import telecallingRoutes from './routes/telecalling.routes.js';
import marketingRoutes from './routes/marketing.routes.js';
import clientRoutes from './routes/clients.routes.js';
import followupRoutes from './routes/followups.routes.js';
import referenceRoutes from './routes/references.routes.js';
import fieldRoutes from './routes/fields.routes.js';
import reportRoutes from './routes/reports.routes.js';
import systemRoutes from './routes/system.routes.js';
import trashRoutes from './routes/trash.routes.js';
import jobRequestRoutes from './routes/jobRequests.routes.js';
import locationRoutes from './routes/locations.routes.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: false,
    })
  );
  const configuredOrigins = String(ENV.corsOrigin || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const trustedOriginPatterns = [
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
    /^https:\/\/([a-z0-9-]+\.)?(web\.app|firebaseapp\.com|vercel\.app|netlify\.app|onrender\.com)$/i,
    /^https:\/\/(www\.)?innovexa\.in$/i,
  ];
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (
          configuredOrigins.includes('*') ||
          configuredOrigins.includes(origin) ||
          trustedOriginPatterns.some((re) => re.test(origin))
        ) {
          return callback(null, true);
        }
        return callback(new Error(`CORS origin not allowed: ${origin}`));
      },
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));
  app.use(sanitizeInputMiddleware);

  // Rate limiting
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many login attempts. Please try again later.' } },
  });
  const apiLimiter = rateLimit({
    windowMs: 1 * 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.use('/api/auth/login', loginLimiter);
  app.use('/api', apiLimiter);

  // Uploaded employee profile avatars (outside web root, served safely)
  app.use('/erp-uploads', express.static(ENV.uploadDir));

  const getHealthPayload = () => ({
    status: 'ok',
    service: 'databank-erp',
    dbState: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    database: mongoose.connection.name || '',
    dbHost: mongoose.connection.host || '',
    time: new Date().toISOString(),
  });

  app.get('/', (_req, res) =>
    ok(res, {
      ...getHealthPayload(),
      message: 'DATA BANK ERP API server is running. Open the frontend at http://localhost:55764/erp',
      healthEndpoint: '/api/health',
    })
  );

  app.get('/api/health', (_req, res) => ok(res, getHealthPayload()));

  // Mount all REST API modules (Section 19)
  app.use('/api/auth', authRoutes);
  app.use('/api/job-requests', jobRequestRoutes);
  app.use('/api/locations', locationRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/employees', employeeRoutes);
  app.use('/api', roleRoutes);
  app.use('/api/data-bank', databankRoutes);
  app.use('/api/tokens', tokenRoutes);
  app.use('/api/telecalling', telecallingRoutes);
  app.use('/api/marketing', marketingRoutes);
  app.use('/api/clients', clientRoutes);
  app.use('/api/followups', followupRoutes);
  app.use('/api/references', referenceRoutes);
  app.use('/api/fields', fieldRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api', systemRoutes);
  app.use('/api', trashRoutes);

  app.use('/api/*', (_req, res) => fail(res, 404, 'NOT_FOUND', 'API endpoint not found'));

  // Unified error handler
  app.use((err, _req, res, _next) => {
    if (err instanceof AppError) {
      return fail(res, err.status, err.code, err.message, err.fields);
    }
    if (err?.code === 11000) {
      return fail(res, 409, 'DUPLICATE_KEY', 'A record with this unique value already exists');
    }
    if (err?.name === 'CastError') {
      return fail(res, 400, 'INVALID_ID', 'Invalid record identifier');
    }
    if (err?.code === 'LIMIT_FILE_SIZE') {
      return fail(res, 422, 'FILE_TOO_LARGE', 'Uploaded file exceeds the maximum allowed size');
    }
    console.error('[api-error]', err);
    return fail(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred');
  });

  return app;
}
