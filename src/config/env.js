import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
const cookieSecure =
  process.env.COOKIE_SECURE !== undefined ? process.env.COOKIE_SECURE === 'true' : isProd;
const rawMongoUri = (
  process.env.MONGODB_URI ||
  process.env.MONGO_URI ||
  process.env.DATABASE_URL ||
  ''
)
  .trim()
  .replace(/^["']|["']$/g, '');

export const ENV = {
  port: Number(process.env.PORT || process.env.ERP_PORT || 4000),
  host: process.env.HOST || (isProd ? '0.0.0.0' : '127.0.0.1'),
  nodeEnv: process.env.NODE_ENV || (process.env.RENDER ? 'production' : 'development'),
  isProd,
  cookieSecure,
  cookieSameSite: process.env.COOKIE_SAMESITE || (cookieSecure ? 'none' : 'lax'),
  mongoUri: rawMongoUri || (process.env.RENDER ? '' : 'mongodb://127.0.0.1:27017/innovexaerp'),
  sessionSecret: process.env.SESSION_SECRET || 'databank-dev-secret-change-in-prod',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:55764',
  seedAdminUsername: process.env.SEED_ADMIN_USERNAME || 'admin',
  seedAdminPassword: process.env.SEED_ADMIN_PASSWORD || 'admin123',
  allowDefaultAdmin: process.env.ALLOW_DEFAULT_ADMIN !== 'false',
  sessionIdleMs: Number(process.env.SESSION_IDLE_MINUTES || 30) * 60 * 1000,
  sessionAbsoluteMs: Number(process.env.SESSION_ABSOLUTE_HOURS || 12) * 60 * 60 * 1000,
  sessionRememberMs: Number(process.env.SESSION_REMEMBER_DAYS || 14) * 24 * 60 * 60 * 1000,
  uploadDir: path.resolve(__dirname, '../../storage/uploads'),
  appUrl: (process.env.APP_URL || 'http://localhost:55764').replace(/\/+$/, ''),
  smtpHost: process.env.SMTP_HOST || 'smtp.gmail.com',
  smtpPort: Number(process.env.SMTP_PORT || 465),
  smtpUser: (process.env.SMTP_USER || 'innovexa.in@gmail.com').trim(),
  smtpPass: (process.env.SMTP_PASS || '').replace(/\s+/g, ''),
};
