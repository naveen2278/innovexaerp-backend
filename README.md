# DATA BANK — Business Data Collection & Management System (ERP Backend)

Full-stack backend for the **DATA BANK** ERP portal mounted at `http://localhost:55764/erp` (proxied via Vite from `http://127.0.0.1:4000`).

## Stack
- Node.js + Express + Mongoose ODM + MongoDB (33 collections)
- Validation & Security: Zod, bcryptjs, HTTP-only SameSite session cookies (`user_sessions`), CSRF tokens, Helmet, rate limiting, account lockout, NoSQL operator sanitization
- Files & Exports: Multer (avatar & Excel/CSV uploads), `xlsx` (XLSX/CSV import & export with formula-injection protection), `pdfkit` (PDF reports)

## Setup & Commands
```bash
cd erp-backend
npm install
npm run migrate   # Syncs all 33 collections and indexes
npm run seed      # Seeds 3 fixed roles, permissions, 14 dropdown categories, settings, initial Super Admin
npm start         # Starts API server on http://127.0.0.1:4000
npm test          # Runs end-to-end API integration tests (databank_erp_test)
```

## Initial Super Admin Credentials (Local Dev)
- **Username:** `admin`
- **Password:** `admin123` (password change forced on first login; override via `SEED_ADMIN_USERNAME` / `SEED_ADMIN_PASSWORD` in `.env`, disable in production via `ALLOW_DEFAULT_ADMIN=false`)

## Fixed Login Categories
1. `SUPER_ADMIN` → `/erp/super-admin/dashboard`
2. `TELECALLING` → `/erp/telecalling/dashboard`
3. `MARKETING` → `/erp/marketing/dashboard`
