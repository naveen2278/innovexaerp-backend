import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import XLSX from 'xlsx';
import { Router } from 'express';
import { z } from 'zod';
import {
  Client,
  Company,
  CompanyContact,
  DataImportBatch,
  DataImportError,
  MarketingActivity,
  RemovedLog,
  ROLES,
  TelecallingActivity,
  TokenAssignment,
  TokenAssignmentRecord,
} from '../models/index.js';
import { ENV } from '../config/env.js';
import { withTransaction } from '../config/db.js';
import { requireAuth, requireCsrf, requirePermission, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextCode, nextSequence, previewNextCode, syncTableMaxSequence } from '../utils/sequences.js';
import {
  extractPhoneNumbers,
  normalizeCompanyName,
  normalizeDomain,
  normalizeEmail,
  normalizePhone,
  parsePagination,
  sanitizeCellForExport,
} from '../utils/normalize.js';
import { logActivity } from '../utils/audit.js';

const router = Router();
router.use(requireAuth, requireCsrf);

const importDir = path.join(ENV.uploadDir, 'imports');
fs.mkdirSync(importDir, { recursive: true });

const uploadImport = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.xlsx', '.xls', '.csv'].includes(ext)) cb(null, true);
    else cb(new AppError(422, 'INVALID_FILE', 'Only XLSX, XLS or CSV files up to 10MB are supported'));
  },
});

const companySchema = z.object({
  name: z.string().trim().min(2, 'Company name is required'),
  companyCategory: z.string().trim().optional().default(''),
  industry: z.string().trim().optional().default(''),
  businessType: z.string().trim().optional().default(''),
  description: z.string().trim().optional().default(''),
  contactPerson: z.string().trim().optional().default(''),
  designation: z.string().trim().optional().default(''),
  primaryPhone: z.string().trim().optional().default(''),
  secondaryPhone: z.string().trim().optional().default(''),
  whatsappNumber: z.string().trim().optional().default(''),
  email: z.string().trim().optional().default(''),
  alternativeEmail: z.string().trim().optional().default(''),
  website: z.string().trim().optional().default(''),
  linkedinUrl: z.string().trim().optional().default(''),
  otherSocialUrl: z.string().trim().optional().default(''),
  address: z.string().trim().optional().default(''),
  city: z.string().trim().optional().default(''),
  district: z.string().trim().optional().default(''),
  state: z.string().trim().optional().default(''),
  country: z.string().trim().optional().default('India'),
  postalCode: z.string().trim().optional().default(''),
  dataSource: z.string().trim().optional().default('MANUAL'),
  remarks: z.string().trim().optional().default(''),
  forceDuplicate: z.boolean().optional().default(false),
});

async function findDuplicatesForRecord(rec) {
  const normalizedName = normalizeCompanyName(rec.name);
  const normalizedPhone = normalizePhone(rec.primaryPhone);
  const email = normalizeEmail(rec.email);
  const websiteDomain = normalizeDomain(rec.website);

  const orClauses = [];
  if (normalizedName) orClauses.push({ normalizedName });
  if (normalizedPhone && normalizedPhone.length >= 7) orClauses.push({ normalizedPhone });
  if (email) orClauses.push({ email });
  if (websiteDomain) orClauses.push({ websiteDomain });
  if (!orClauses.length) return [];

  const matches = await Company.find({ deletedAt: null, $or: orClauses })
    .select('dataCode name normalizedName primaryPhone normalizedPhone email website websiteDomain city')
    .limit(5)
    .lean();

  return matches.map((m) => {
    const signals = [];
    if (normalizedName && m.normalizedName === normalizedName) signals.push('same company name');
    if (normalizedPhone && m.normalizedPhone === normalizedPhone) signals.push('same phone');
    if (email && m.email === email) signals.push('same email');
    if (websiteDomain && m.websiteDomain === websiteDomain) signals.push('same website domain');
    return { existing: m, signals };
  });
}

async function getScopedCompanyIds(req) {
  if (req.user.role === ROLES.SUPER_ADMIN) return null;
  const assignments = await TokenAssignment.find({ employeeId: req.employee._id, active: true })
    .select('_id')
    .lean();
  const assignmentIds = assignments.map((a) => a._id);
  const recs = await TokenAssignmentRecord.find({ assignmentId: { $in: assignmentIds } })
    .select('companyId')
    .lean();
  return recs.map((r) => r.companyId);
}

router.get(
  '/dashboard',
  requirePermission('databank', 'view'),
  asyncHandler(async (req, res) => {
    const isAdminOverview = req.user.role === ROLES.SUPER_ADMIN && !req.query.userId;
    const targetUserId =
      req.user.role === ROLES.SUPER_ADMIN && req.query.userId ? req.query.userId : req.user._id;

    const compFilter = isAdminOverview
      ? { deletedAt: null }
      : { deletedAt: null, createdBy: targetUserId };
    const batchFilter = isAdminOverview ? {} : { uploadedBy: targetUserId };

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const sevenDaysAgo = new Date(startOfToday);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [
      totalEntered,
      addedToday,
      addedThisWeek,
      addedThisMonth,
      unassignedNew,
      bulkUploaded,
      importBatches,
      sourceBreakdownRaw,
      recentEntries,
      recentBatches,
    ] = await Promise.all([
      Company.countDocuments(compFilter),
      Company.countDocuments({ ...compFilter, createdAt: { $gte: startOfToday } }),
      Company.countDocuments({ ...compFilter, createdAt: { $gte: sevenDaysAgo } }),
      Company.countDocuments({ ...compFilter, createdAt: { $gte: startOfMonth } }),
      Company.countDocuments({ ...compFilter, currentStatus: 'NEW' }),
      Company.countDocuments({
        ...compFilter,
        importBatchId: { $ne: null },
      }),
      DataImportBatch.countDocuments(batchFilter),
      Company.aggregate([
        { $match: compFilter },
        { $group: { _id: '$dataSource', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Company.find(compFilter)
        .select('dataCode name contactPerson primaryPhone whatsappNumber email industry city state country dataSource currentStatus createdAt')
        .sort({ createdAt: -1 })
        .limit(12)
        .lean(),
      DataImportBatch.find(batchFilter)
        .select('fileName fileType totalRows importedCount duplicateCount invalidCount failedCount status createdAt')
        .sort({ createdAt: -1 })
        .limit(6)
        .lean(),
    ]);

    return ok(res, {
      cards: {
        totalEntered,
        addedToday,
        addedThisWeek,
        addedThisMonth,
        manualEntries: Math.max(0, totalEntered - bulkUploaded),
        bulkUploaded,
        importBatches,
        unassignedNew,
      },
      sourceBreakdown: sourceBreakdownRaw.map((s) => ({
        source: s._id || 'MANUAL',
        count: s.count,
      })),
      recentEntries: recentEntries.map((r) => ({ ...r, id: r._id })),
      recentBatches: recentBatches.map((b) => ({ ...b, id: b._id })),
    });
  })
);

router.get(
  '/',
  requirePermission('databank', 'view'),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = { deletedAt: null };

    const scopedIds = await getScopedCompanyIds(req);
    if (scopedIds !== null) {
      filter.$or = [{ _id: { $in: scopedIds } }, { createdBy: req.user._id }];
    }

    if (req.query.view === 'worked' || req.query.worked === 'true') {
      filter.currentStatus = { $ne: 'NEW' };
    } else if (req.query.view === 'new' || req.query.view === 'unworked') {
      filter.currentStatus = 'NEW';
    }
    if (req.query.outcome) {
      filter.currentStatus = req.query.outcome;
    }

    if (req.query.source) filter.dataSource = req.query.source;
    if (req.query.industry) filter.industry = req.query.industry;
    if (req.query.status) filter.currentStatus = req.query.status;
    if (req.query.city) filter.city = new RegExp(String(req.query.city).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    if (req.query.assignedEmployeeId) filter.assignedEmployeeId = req.query.assignedEmployeeId;

    // Filter out companies already actively assigned for a specific work type (useful for token assignment screen)
    if (req.query.availableForRole && ['TELECALLING', 'MARKETING'].includes(req.query.availableForRole)) {
      const activeAssigns = await TokenAssignment.find({ active: true, role: req.query.availableForRole })
        .select('_id')
        .lean();
      const activeRecs = await TokenAssignmentRecord.find({
        assignmentId: { $in: activeAssigns.map((a) => a._id) },
        workStatus: { $ne: 'COMPLETED' },
      })
        .select('companyId')
        .lean();
      const busyIds = activeRecs.map((r) => r.companyId);
      if (busyIds.length) {
        filter._id = filter._id ? { ...filter._id, $nin: busyIds } : { $nin: busyIds };
      }
    }

    if (req.query.search) {
      const rx = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const searchCond = {
        $or: [
          { dataCode: rx },
          { name: rx },
          { contactPerson: rx },
          { primaryPhone: rx },
          { whatsappNumber: rx },
          { email: rx },
          { website: rx },
          { city: rx },
        ],
      };
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, searchCond];
        delete filter.$or;
      } else {
        Object.assign(filter, searchCond);
      }
    }

    const sortField = ['dataCode', 'name', 'createdAt', 'currentStatus'].includes(req.query.sortBy)
      ? req.query.sortBy
      : 'dataCode';
    const sortDir = req.query.sortDir === 'desc' ? -1 : 1;

    const baseScopeFilter =
      scopedIds !== null
        ? { deletedAt: null, $or: [{ _id: { $in: scopedIds } }, { createdBy: req.user._id }] }
        : { deletedAt: null };

    const [rows, total, totalDatabase, totalWorked, totalNew] = await Promise.all([
      Company.find(filter)
        .populate('assignedEmployeeId', 'employeeCode fullName role')
        .populate('currentTokenId', 'tokenNo status')
        .sort({ [sortField]: sortDir })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      Company.countDocuments(filter),
      Company.countDocuments(baseScopeFilter),
      Company.countDocuments({ ...baseScopeFilter, currentStatus: { $ne: 'NEW' } }),
      Company.countDocuments({ ...baseScopeFilter, currentStatus: 'NEW' }),
    ]);

    return ok(
      res,
      rows.map((r) => ({ ...r, id: r._id })),
      {
        page,
        pageSize,
        total,
        counts: {
          database: totalDatabase,
          worked: totalWorked,
          new: totalNew,
        },
      }
    );
  })
);

router.post(
  '/',
  requirePermission('databank', 'create'),
  asyncHandler(async (req, res) => {
    const body = parseZod(companySchema, req.body);
    if (body.email && !/^\S+@\S+\.\S+$/.test(body.email)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Invalid email address format', [
        { field: 'email', message: 'Invalid email address format' },
      ]);
    }
    if (body.website && !/^(https?:\/\/)?[\w.-]+\.[a-z]{2,}/i.test(body.website)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Invalid website URL format', [
        { field: 'website', message: 'Invalid website URL format' },
      ]);
    }

    const duplicates = await findDuplicatesForRecord(body);
    if (duplicates.length > 0 && !body.forceDuplicate) {
      throw new AppError(409, 'DUPLICATE_DETECTED', 'Potential duplicate company found. Review before saving.', {
        duplicates,
      });
    }

    const dataCode = await nextCode('DB', 4);
    const defaultSource =
      req.user.role === ROLES.TELECALLING
        ? 'TELECALLING_EMP'
        : req.user.role === ROLES.MARKETING
        ? 'MARKETING_EMP'
        : body.dataSource || 'MANUAL';

    const company = await Company.create({
      ...body,
      dataCode,
      dataSource: body.dataSource || defaultSource,
      normalizedName: normalizeCompanyName(body.name),
      normalizedPhone: normalizePhone(body.primaryPhone),
      email: normalizeEmail(body.email),
      alternativeEmail: normalizeEmail(body.alternativeEmail),
      websiteDomain: normalizeDomain(body.website),
      createdBy: req.user._id,
      updatedBy: req.user._id,
    });

    await logActivity({
      req,
      action: 'CREATE',
      module: 'databank',
      recordId: company._id,
      description: `Added company ${company.dataCode} (${company.name})`,
      newValue: { dataCode: company.dataCode, name: company.name, dataSource: company.dataSource },
    });

    return ok(res, { ...company.toObject(), id: company._id }, null, 201);
  })
);

// ---- Excel / CSV Import: Step 1 Preview & Column Auto-mapping ----
const FIELD_ALIASES = {
  name: ['name', 'company', 'company name', 'business name', 'organization', 'firm', 'firm name', 'companyname', 'client name', 'client'],
  companyCategory: ['category', 'company category', 'segment'],
  industry: ['line of activity', 'activity', 'industry', 'sector', 'vertical', 'business type', 'product', 'products', 'services'],
  businessType: ['business type', 'type'],
  description: ['description', 'about', 'company description'],
  contactPerson: ['contact person', 'contact', 'contact name', 'person', 'owner'],
  designation: ['designation', 'title', 'role', 'position'],
  primaryPhone: [
    'mobile no',
    'mobile',
    'phone',
    'primary phone',
    'phone number',
    'contact number',
    'mobile number',
    'contact no',
    'phone no',
    'tel',
    'phone 1',
    'cell',
    'phone / whatsapp',
    'phone/whatsapp',
    'phone & whatsapp',
    'phone and whatsapp',
    'contact',
    'contacts',
  ],
  secondaryPhone: ['secondary phone', 'alt phone', 'alternative phone', 'phone 2', 'alt contact'],
  whatsappNumber: ['whatsapp', 'whatsapp number', 'wa', 'whatsapp no', 'wa no'],
  email: ["email id's", 'email ids', 'email id', 'email', 'e-mail', 'email address', 'mail', 'mail id', 'mailid', 'emailid'],
  alternativeEmail: ['alt email', 'alternative email', 'email 2'],
  website: ['website', 'url', 'web', 'site', 'website link', 'web url', 'site url', 'domain'],
  linkedinUrl: ['linkedin', 'linkedin url'],
  otherSocialUrl: ['other social', 'social', 'instagram', 'facebook'],
  address: ['address', 'company address', 'street', 'location', 'office address', 'full address', 'addr'],
  city: ['city', 'town'],
  district: ['district'],
  state: ['state', 'province'],
  country: ['country'],
  postalCode: ['postal code', 'pincode', 'pin', 'zip', 'zip code'],
  dataSource: ['source', 'data source'],
  remarks: ['remarks', 'notes', 'comment'],
};

function parseWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = wb.SheetNames[0];
  const sheet = wb.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (!matrix.length) return { headers: [], rows: [] };

  const headerKeywords = [
    'name', 'company', 'address', 'mail', 'email', 'mobile', 'phone', 'contact',
    'activity', 'line of activity', 's.no', 'sl.no', 'sno', 'website', 'city', 'industry'
  ];

  let bestHeaderIndex = 0;
  let bestScore = -1;

  for (let r = 0; r < Math.min(10, matrix.length); r++) {
    const row = matrix[r];
    if (!Array.isArray(row) || !row.length) continue;
    let genericColCount = 0;
    let keywordScore = 0;
    let nonEmptyCount = 0;

    for (const cell of row) {
      const val = String(cell || '').trim().toLowerCase();
      if (!val) continue;
      nonEmptyCount++;
      if (/^column\s*\d+$/i.test(val)) {
        genericColCount++;
      }
      for (const kw of headerKeywords) {
        if (val === kw || val.includes(kw)) {
          keywordScore += 3;
          break;
        }
      }
    }

    const netScore = keywordScore - genericColCount * 2 + (nonEmptyCount > 1 ? 1 : -5);
    if (netScore > bestScore && keywordScore > 0) {
      bestScore = netScore;
      bestHeaderIndex = r;
    }
  }

  const rawHeaders = matrix[bestHeaderIndex] || [];
  const headers = [];
  const headerIndices = [];

  for (let c = 0; c < rawHeaders.length; c++) {
    const h = String(rawHeaders[c] || '').trim();
    if (h) {
      headers.push(h);
      headerIndices.push(c);
    }
  }

  if (!headers.length && matrix.length > 0) {
    for (let c = 0; c < matrix[0].length; c++) {
      const h = String(matrix[0][c] || '').trim();
      if (h) {
        headers.push(h);
        headerIndices.push(c);
      }
    }
    bestHeaderIndex = 0;
  }

  const rows = [];
  for (let r = bestHeaderIndex + 1; r < matrix.length; r++) {
    const rowArr = matrix[r];
    if (!Array.isArray(rowArr) || !rowArr.length) continue;

    const hasValues = rowArr.some((c) => String(c || '').trim().length > 0);
    if (!hasValues) continue;

    // Skip if repeated header
    const isRepeatedHeader = rowArr.some((c) => {
      const val = String(c || '').trim().toLowerCase();
      return val === 'name' || val === 'company name' || val === 'mobile no';
    });
    if (isRepeatedHeader) continue;

    const rowObj = {};
    for (let i = 0; i < headers.length; i++) {
      const colIdx = headerIndices[i];
      rowObj[headers[i]] = rowArr[colIdx] !== undefined ? String(rowArr[colIdx]).trim() : '';
    }
    rows.push(rowObj);
  }

  return { headers, rows };
}

function suggestMapping(headers) {
  const mapping = {};
  for (const h of headers) {
    const low = h.trim().toLowerCase();
    for (const [dbField, aliases] of Object.entries(FIELD_ALIASES)) {
      if (low === dbField.toLowerCase() || aliases.includes(low)) {
        if (!mapping[dbField]) mapping[dbField] = h;
        break;
      }
    }
  }
  return mapping;
}

function processRowRecord(raw, mapping, defaultSrc = 'BULK_UPLOAD') {
  const rec = {};
  for (const [dbField, colName] of Object.entries(mapping)) {
    if (colName && raw[colName] !== undefined) rec[dbField] = String(raw[colName]).trim();
  }
  if (!rec.dataSource) rec.dataSource = defaultSrc;
  if (!rec.country) rec.country = 'India';

  // Smart Email handling
  if (rec.email) {
    const rawEmails = String(rec.email)
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\S+@\S+\.\S+$/.test(s));
    if (rawEmails.length > 0) {
      rec.email = rawEmails[0];
      if (rawEmails.length > 1 && !rec.alternativeEmail) {
        rec.alternativeEmail = rawEmails[1];
      }
    } else {
      if (!/^\S+@\S+\.\S+$/.test(rec.email)) rec.email = '';
    }
  }

  // Smart Phone / WhatsApp detection & splitting
  let wasPhoneSplit = false;
  const rawPhone = rec.primaryPhone || '';
  const phones = extractPhoneNumbers(rawPhone);
  if (phones.length > 1) {
    wasPhoneSplit = true;
    rec.primaryPhone = phones[0];
    if (!rec.whatsappNumber) {
      rec.whatsappNumber = phones[1];
    } else if (!rec.secondaryPhone) {
      rec.secondaryPhone = phones[1];
    }
    if (phones.length > 2 && !rec.secondaryPhone) {
      rec.secondaryPhone = phones[2];
    }
  } else if (phones.length === 1) {
    rec.primaryPhone = phones[0];
  }

  if (rec.whatsappNumber) {
    const waNumbers = extractPhoneNumbers(rec.whatsappNumber);
    if (waNumbers.length) rec.whatsappNumber = waNumbers[0];
  }

  // Smart City & Postal Code auto-population from Address
  if (!rec.city && rec.address) {
    const commonCities = [
      'Hyderabad', 'Secunderabad', 'Bangalore', 'Bengaluru', 'Mumbai', 'Chennai', 'New Delhi', 'Delhi',
      'Vijayawada', 'Visakhapatnam', 'Vizag', 'Guntur', 'Kurnool', 'Nellore', 'Ongole', 'Nalgonda',
      'Warangal', 'Karimnagar', 'Nizamabad', 'Patancheru', 'Medak', 'Suryapet', 'Kolkata', 'Ahmedabad', 'Pune',
      'Kadapa', 'Ananthapur', 'Tenali', 'Rajahmundry', 'Coimbatore', 'Vasai', 'Palghar'
    ];
    for (const c of commonCities) {
      if (new RegExp(`\\b${c}\\b`, 'i').test(rec.address)) {
        rec.city = c;
        break;
      }
    }
    const pinMatch = rec.address.match(/\b([1-9]\d{2}\s?\d{3})\b/);
    if (pinMatch && !rec.postalCode) {
      rec.postalCode = pinMatch[1].replace(/\s/g, '');
    }
  }

  return { rec, wasPhoneSplit };
}

router.post(
  '/import/preview',
  requirePermission('databank', 'import'),
  uploadImport.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new AppError(422, 'FILE_REQUIRED', 'Please upload an XLSX or CSV file');
    const { headers, rows } = parseWorkbook(req.file.buffer);
    if (!headers.length) throw new AppError(422, 'EMPTY_FILE', 'The uploaded file has no columns or rows');

    const ext = path.extname(req.file.originalname).toLowerCase().replace('.', '');
    const defaultSrc =
      String(req.body?.dataSource || '').trim() ||
      (ext === 'csv' ? 'CSV_UPLOAD' : 'EXCEL_UPLOAD');

    let mapping = {};
    if (req.body?.mapping) {
      try {
        mapping = typeof req.body.mapping === 'string' ? JSON.parse(req.body.mapping) : req.body.mapping;
      } catch {
        mapping = suggestMapping(headers);
      }
    } else {
      mapping = suggestMapping(headers);
    }

    let splitPhoneCount = 0;
    let validCount = 0;
    let invalidCount = 0;
    const targetPreview = [];

    for (let i = 0; i < rows.length; i++) {
      const raw = rows[i];
      const { rec, wasPhoneSplit } = processRowRecord(raw, mapping, defaultSrc);
      if (wasPhoneSplit) splitPhoneCount++;

      const isNameValid = rec.name && rec.name.length >= 2;
      if (isNameValid) {
        validCount++;
      } else {
        invalidCount++;
      }

      if (i < 15) {
        targetPreview.push({
          rowNumber: i + 2,
          dataCodePreview: `DB-${String(i + 1).padStart(4, '0')} (Auto)`,
          company: rec.name || '—',
          address: rec.address || [rec.city, rec.state].filter(Boolean).join(', ') || '—',
          primaryPhone: rec.primaryPhone || '—',
          whatsappNumber: rec.whatsappNumber || '—',
          email: rec.email || '—',
          website: rec.website || '—',
          dataSource: rec.dataSource || defaultSrc,
          wasPhoneSplit,
          isValid: Boolean(isNameValid),
        });
      }
    }

    return ok(res, {
      fileName: req.file.originalname,
      totalRows: rows.length,
      headers,
      defaultDataSource: defaultSrc,
      suggestedMapping: mapping,
      availableFields: Object.keys(FIELD_ALIASES),
      analysis: {
        totalRows: rows.length,
        validCount,
        invalidCount,
        splitPhoneCount,
      },
      previewRows: targetPreview,
    });
  })
);

router.post(
  '/import',
  requirePermission('databank', 'import'),
  uploadImport.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new AppError(422, 'FILE_REQUIRED', 'Please upload an XLSX or CSV file');
    let mapping = {};
    try {
      mapping = req.body.mapping ? JSON.parse(req.body.mapping) : {};
    } catch {
      throw new AppError(422, 'INVALID_MAPPING', 'Column mapping must be valid JSON');
    }

    const dryRun = req.body.dryRun === 'true';
    const forceImport = req.body.forceImport === 'true' || req.body.importDuplicates === 'true';
    const ext = path.extname(req.file.originalname).toLowerCase().replace('.', '');
    const defaultSrc =
      String(req.body?.dataSource || '').trim() ||
      (ext === 'csv' ? 'CSV_UPLOAD' : 'EXCEL_UPLOAD');
    const { headers, rows } = parseWorkbook(req.file.buffer);
    if (!Object.keys(mapping).length) mapping = suggestMapping(headers);

    const validRows = [];
    const invalidRows = [];
    const duplicateRows = [];
    let splitPhoneCount = 0;
    const seenInFile = { names: new Set(), phones: new Set(), emails: new Set(), domains: new Set() };

    for (let idx = 0; idx < rows.length; idx++) {
      const raw = rows[idx];
      const rowNum = idx + 2; // Excel row number (1 = header)
      const { rec, wasPhoneSplit } = processRowRecord(raw, mapping, defaultSrc);
      if (wasPhoneSplit) splitPhoneCount++;

      // Validation
      const errors = [];
      if (!rec.name || rec.name.length < 2) errors.push('Company Name is required');
      if (rec.email && !/^\S+@\S+\.\S+$/.test(rec.email)) rec.email = '';
      if (rec.primaryPhone && normalizePhone(rec.primaryPhone).length < 7) {
        rec.remarks = [rec.remarks, `Contact: ${rec.primaryPhone}`].filter(Boolean).join(' | ');
        rec.primaryPhone = '';
      }
      if (rec.website && !/^(https?:\/\/)?[\w.-]+\.[a-z]{2,}/i.test(rec.website)) rec.website = '';

      if (errors.length) {
        invalidRows.push({ rowNumber: rowNum, rawRow: raw, record: rec, reason: errors.join('; ') });
        continue;
      }

      const normName = normalizeCompanyName(rec.name);
      const normPhone = normalizePhone(rec.primaryPhone);
      const normEmail = normalizeEmail(rec.email);
      const normDomain = normalizeDomain(rec.website);

      // Duplicate check against file & DB
      const signals = [];
      if (normName && seenInFile.names.has(normName)) signals.push('duplicate company name in file');
      if (normPhone && seenInFile.phones.has(normPhone)) signals.push('duplicate phone in file');
      if (normEmail && seenInFile.emails.has(normEmail)) signals.push('duplicate email in file');
      if (normDomain && seenInFile.domains.has(normDomain)) signals.push('duplicate domain in file');

      const dbMatches = await findDuplicatesForRecord(rec);
      if (dbMatches.length) {
        for (const m of dbMatches) {
          signals.push(`${m.signals.join(', ')} (${m.existing.dataCode}: ${m.existing.name})`);
        }
      }

      if (signals.length) {
        duplicateRows.push({
          rowNumber: rowNum,
          rawRow: raw,
          record: rec,
          existingMatch: dbMatches[0]?.existing || null,
          signals,
          reason: `Potential duplicate: ${signals.join(' | ')}`,
        });
        if (!forceImport) {
          continue;
        }
      }

      if (normName) seenInFile.names.add(normName);
      if (normPhone) seenInFile.phones.add(normPhone);
      if (normEmail) seenInFile.emails.add(normEmail);
      if (normDomain) seenInFile.domains.add(normDomain);

      validRows.push({
        rowNumber: rowNum,
        record: rec,
        normName,
        normPhone,
        normEmail,
        normDomain,
        wasPhoneSplit,
      });
    }

    if (dryRun) {
      return ok(res, {
        dryRun: true,
        summary: {
          totalRows: rows.length,
          validCount: validRows.length,
          duplicateCount: duplicateRows.length,
          invalidCount: invalidRows.length,
          splitPhoneCount,
        },
        validPreview: validRows.slice(0, 20),
        invalidPreview: invalidRows.slice(0, 20),
        duplicatePreview: duplicateRows.slice(0, 20),
      });
    }

    let importedCount = 0;
    let failedCount = 0;
    const failedRows = [];

    const batch = await DataImportBatch.create({
      fileName: req.file.originalname,
      fileType: ext || 'csv',
      uploadedBy: req.user._id,
      columnMapping: mapping,
      totalRows: rows.length,
      duplicateCount: duplicateRows.length,
      invalidCount: invalidRows.length,
      status: 'COMPLETED',
      duplicateCandidates: duplicateRows.slice(0, 100),
    });

    await syncTableMaxSequence('DB');
    for (const item of validRows) {
      try {
        const serial = await nextSequence('CODE-DB');
        const dataCode = `DB-${String(serial).padStart(4, '0')}`;
        await Company.create({
          ...item.record,
          dataCode,
          normalizedName: item.normName,
          normalizedPhone: item.normPhone,
          email: item.normEmail,
          websiteDomain: item.normDomain,
          createdBy: req.user._id,
          updatedBy: req.user._id,
          importBatchId: batch._id,
        });
        importedCount++;
      } catch (err) {
        failedCount++;
        failedRows.push({
          rowNumber: item.rowNumber,
          rawRow: item.record,
          reason: err.message || 'Database save failed',
        });
      }
    }

    const errorDocs = [
      ...invalidRows.map((r) => ({ batchId: batch._id, rowNumber: r.rowNumber, rawRow: r.rawRow, reason: r.reason, errorType: 'INVALID' })),
      ...duplicateRows.map((r) => ({ batchId: batch._id, rowNumber: r.rowNumber, rawRow: r.rawRow, reason: r.reason, errorType: 'DUPLICATE' })),
      ...failedRows.map((r) => ({ batchId: batch._id, rowNumber: r.rowNumber, rawRow: r.rawRow, reason: r.reason, errorType: 'FAILED' })),
    ];
    if (errorDocs.length) await DataImportError.insertMany(errorDocs);

    batch.importedCount = importedCount;
    batch.failedCount = failedCount;
    await batch.save();

    await logActivity({
      req,
      action: 'IMPORT',
      module: 'databank',
      recordId: batch._id,
      description: `Imported ${importedCount}/${rows.length} rows from ${req.file.originalname}`,
      newValue: { importedCount, duplicateCount: duplicateRows.length, invalidCount: invalidRows.length, failedCount },
    });

    return ok(
      res,
      {
        batchId: batch._id,
        summary: {
          totalRows: rows.length,
          importedCount,
          duplicateCount: duplicateRows.length,
          invalidCount: invalidRows.length,
          failedCount,
        },
        duplicateCandidates: duplicateRows,
      },
      null,
      201
    );
  })
);

router.get(
  '/import/:batchId/errors',
  requirePermission('databank', 'import'),
  asyncHandler(async (req, res) => {
    const batch = await DataImportBatch.findById(req.params.batchId).lean();
    if (!batch) throw new AppError(404, 'NOT_FOUND', 'Import batch not found');
    if (req.user.role !== ROLES.SUPER_ADMIN && String(batch.uploadedBy) !== String(req.user._id)) {
      throw new AppError(403, 'FORBIDDEN', 'You can only download error reports for your own imports');
    }
    const errors = await DataImportError.find({ batchId: req.params.batchId }).sort({ rowNumber: 1 }).lean();
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const exportRows = errors.map((e) => ({
      RowNumber: e.rowNumber,
      ErrorType: e.errorType,
      Reason: sanitizeCellForExport(e.reason),
      RawData: sanitizeCellForExport(JSON.stringify(e.rawRow || {})),
    }));

    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Import Errors');

    if (format === 'xlsx') {
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="import-errors-${req.params.batchId}.xlsx"`);
      return res.send(buf);
    }
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="import-errors-${req.params.batchId}.csv"`);
    return res.send(csv);
  })
);

router.get(
  '/duplicates',
  requirePermission('databank', 'import'),
  asyncHandler(async (req, res) => {
    const batchFilter = { duplicateCount: { $gt: 0 } };
    if (req.user.role !== ROLES.SUPER_ADMIN) {
      batchFilter.uploadedBy = req.user._id;
    }
    const batches = await DataImportBatch.find(batchFilter)
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();
    const pendingFromImports = batches.flatMap((b) =>
      (b.duplicateCandidates || []).map((c, idx) => ({
        batchId: b._id,
        index: idx,
        fileName: b.fileName,
        ...c,
      }))
    );
    return ok(res, pendingFromImports);
  })
);

router.post(
  '/duplicates/resolve',
  requirePermission('databank', 'import'),
  asyncHandler(async (req, res) => {
    const body = parseZod(
      z.object({
        action: z.enum(['KEEP_BOTH', 'SKIP', 'MERGE']),
        record: z.record(z.any()),
        existingId: z.string().optional().nullable(),
        batchId: z.string().optional().nullable(),
        rowNumber: z.number().optional().nullable(),
      }),
      req.body
    );

    let result = { action: body.action };
    if (body.action === 'KEEP_BOTH') {
      const dataCode = await nextCode('DB', 4);
      const created = await Company.create({
        ...body.record,
        dataCode,
        normalizedName: normalizeCompanyName(body.record.name),
        normalizedPhone: normalizePhone(body.record.primaryPhone),
        email: normalizeEmail(body.record.email),
        websiteDomain: normalizeDomain(body.record.website),
        createdBy: req.user._id,
        updatedBy: req.user._id,
      });
      result.company = created;
    } else if (body.action === 'MERGE' && body.existingId) {
      const existing = await Company.findOne({ _id: body.existingId, deletedAt: null });
      if (!existing) throw new AppError(404, 'NOT_FOUND', 'Existing company not found for merge');
      for (const [k, v] of Object.entries(body.record)) {
        if (v && !existing[k] && k in existing.toObject()) existing[k] = v;
      }
      existing.updatedBy = req.user._id;
      await existing.save();
      result.company = existing;
    }

    if (body.batchId && body.rowNumber != null) {
      await DataImportBatch.updateOne(
        { _id: body.batchId },
        { $pull: { duplicateCandidates: { rowNumber: body.rowNumber } } }
      );
    }

    await logActivity({
      req,
      action: `DUPLICATE_${body.action}`,
      module: 'databank',
      recordId: result.company?._id || body.existingId || '',
      description: `Resolved duplicate candidate with ${body.action}`,
    });
    return ok(res, result);
  })
);

router.get(
  '/export',
  requirePermission('databank', 'export'),
  asyncHandler(async (req, res) => {
    const filter = { deletedAt: null };
    const scopedIds = await getScopedCompanyIds(req);
    if (scopedIds !== null) {
      filter.$or = [{ _id: { $in: scopedIds } }, { createdBy: req.user._id }];
    }
    if (req.query.source) filter.dataSource = req.query.source;
    if (req.query.industry) filter.industry = req.query.industry;
    if (req.query.status) filter.currentStatus = req.query.status;

    const rows = await Company.find(filter)
      .populate('assignedEmployeeId', 'fullName employeeCode')
      .populate('currentTokenId', 'tokenNo')
      .sort({ dataCode: 1 })
      .limit(10000)
      .lean();

    const exportData = rows.map((c) => ({
      DataID: sanitizeCellForExport(c.dataCode),
      CompanyName: sanitizeCellForExport(c.name),
      Category: sanitizeCellForExport(c.companyCategory),
      Industry: sanitizeCellForExport(c.industry),
      BusinessType: sanitizeCellForExport(c.businessType),
      ContactPerson: sanitizeCellForExport(c.contactPerson),
      Designation: sanitizeCellForExport(c.designation),
      PrimaryPhone: sanitizeCellForExport(c.primaryPhone),
      WhatsApp: sanitizeCellForExport(c.whatsappNumber),
      Email: sanitizeCellForExport(c.email),
      Website: sanitizeCellForExport(c.website),
      City: sanitizeCellForExport(c.city),
      State: sanitizeCellForExport(c.state),
      Source: sanitizeCellForExport(c.dataSource),
      Status: sanitizeCellForExport(c.currentStatus),
      AssignedEmployee: sanitizeCellForExport(c.assignedEmployeeId?.fullName || ''),
      Token: sanitizeCellForExport(c.currentTokenId?.tokenNo || ''),
      Remarks: sanitizeCellForExport(c.remarks),
    }));

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Data Bank');
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';

    await logActivity({
      req,
      action: 'EXPORT',
      module: 'databank',
      description: `Exported ${rows.length} Data Bank records as ${format.toUpperCase()}`,
    });

    if (format === 'xlsx') {
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="databank-export.xlsx"');
      return res.send(buf);
    }
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="databank-export.csv"');
    return res.send(csv);
  })
);

router.get(
  '/next-code',
  requirePermission('databank', 'view'),
  asyncHandler(async (_req, res) => {
    const nextDataCode = await previewNextCode('DB', 4);
    return ok(res, { nextDataCode });
  })
);

router.get(
  '/:id',
  requirePermission('databank', 'view'),
  asyncHandler(async (req, res) => {
    const company = await Company.findOne({ _id: req.params.id, deletedAt: null })
      .populate('assignedEmployeeId', 'employeeCode fullName role')
      .populate('currentTokenId', 'tokenNo status')
      .lean();
    if (!company) throw new AppError(404, 'NOT_FOUND', 'Company record not found');

    if (req.user.role !== ROLES.SUPER_ADMIN) {
      const scopedIds = await getScopedCompanyIds(req);
      const allowed =
        scopedIds.some((id) => String(id) === String(company._id)) ||
        String(company.createdBy) === String(req.user._id);
      if (!allowed) throw new AppError(404, 'NOT_FOUND', 'Company record not found');
    }

    const [contacts, assignments, calls, marketing, client] = await Promise.all([
      CompanyContact.find({ companyId: company._id }).lean(),
      TokenAssignmentRecord.find({ companyId: company._id })
        .populate('tokenId', 'tokenNo status roleType')
        .populate({ path: 'assignmentId', populate: { path: 'employeeId', select: 'employeeCode fullName role' } })
        .sort({ createdAt: -1 })
        .lean(),
      TelecallingActivity.find({ companyId: company._id })
        .populate('employeeId', 'employeeCode fullName')
        .populate('tokenId', 'tokenNo')
        .sort({ createdAt: -1 })
        .lean(),
      MarketingActivity.find({ companyId: company._id })
        .populate('employeeId', 'employeeCode fullName')
        .populate('tokenId', 'tokenNo')
        .sort({ createdAt: -1 })
        .lean(),
      Client.findOne({ sourceCompanyId: company._id, deletedAt: null }).lean(),
    ]);

    return ok(res, {
      ...company,
      id: company._id,
      contacts,
      assignmentHistory: assignments,
      telecallingHistory: calls,
      marketingHistory: marketing,
      linkedClient: client,
    });
  })
);

router.patch(
  '/:id',
  requirePermission('databank', 'edit'),
  asyncHandler(async (req, res) => {
    const company = await Company.findOne({ _id: req.params.id, deletedAt: null });
    if (!company) throw new AppError(404, 'NOT_FOUND', 'Company record not found');

    if (req.user.role !== ROLES.SUPER_ADMIN) {
      const scopedIds = await getScopedCompanyIds(req);
      const allowed =
        String(company.createdBy) === String(req.user._id) ||
        scopedIds.some((id) => String(id) === String(company._id));
      if (!allowed) {
        throw new AppError(403, 'FORBIDDEN', 'You can only edit records you entered or are assigned to');
      }
    }

    const body = parseZod(companySchema.partial(), req.body);
    const oldVal = { name: company.name, primaryPhone: company.primaryPhone, email: company.email, currentStatus: company.currentStatus };

    Object.assign(company, body);
    if (body.name !== undefined) company.normalizedName = normalizeCompanyName(body.name);
    if (body.primaryPhone !== undefined) company.normalizedPhone = normalizePhone(body.primaryPhone);
    if (body.email !== undefined) company.email = normalizeEmail(body.email);
    if (body.website !== undefined) company.websiteDomain = normalizeDomain(body.website);
    company.updatedBy = req.user._id;
    await company.save();

    await logActivity({
      req,
      action: 'UPDATE',
      module: 'databank',
      recordId: company._id,
      description: `Updated company ${company.dataCode} (${company.name})`,
      oldValue: oldVal,
      newValue: body,
    });

    return ok(res, company);
  })
);

router.delete(
  '/:id',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const company = await Company.findOne({ _id: req.params.id, deletedAt: null });
    if (!company) throw new AppError(404, 'NOT_FOUND', 'Company record not found');
    company.deletedAt = new Date();
    company.updatedBy = req.user._id;
    await company.save();

    const deleteReason = req.body?.reason?.trim() || 'Moved to Trash by Super Admin';
    await RemovedLog.create({
      recordType: 'COMPANY',
      recordId: String(company._id),
      recordCode: company.dataCode,
      recordTitle: company.name,
      action: 'SOFT_DELETE',
      reason: deleteReason,
      deletedBy: req.user._id,
      deletedByName: req.user.username || 'Super Admin',
      snapshot: company.toObject(),
      isPermanent: false,
      canRetrieve: true,
    });

    await logActivity({
      req,
      action: 'DELETE',
      module: 'databank',
      recordId: company._id,
      description: `Soft-deleted company ${company.dataCode} (${company.name}) to Trash`,
      newValue: { reason: deleteReason },
    });
    return ok(res, { deleted: true });
  })
);

export default router;
