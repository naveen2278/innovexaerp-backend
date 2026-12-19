import { Router } from 'express';
import { z } from 'zod';
import { Company, Reference, ROLES } from '../models/index.js';
import { requireAuth, requireCsrf, requirePermission, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextCode } from '../utils/sequences.js';
import { normalizeCompanyName, normalizeEmail, normalizePhone, parsePagination } from '../utils/normalize.js';
import { logActivity, notifySuperAdmins } from '../utils/audit.js';

const router = Router();
router.use(requireAuth, requireCsrf);

const createRefSchema = z.object({
  referencePersonName: z.string().trim().min(2, 'Reference person name is required'),
  companyName: z.string().trim().optional().default(''),
  phone: z.string().trim().min(7, 'Phone number is required'),
  alternativePhone: z.string().trim().optional().default(''),
  email: z.string().trim().optional().default(''),
  relationship: z.string().trim().optional().default(''),
  sourceCompanyId: z.string().optional().nullable(),
  sourceTokenId: z.string().optional().nullable(),
  remarks: z.string().trim().optional().default(''),
});

router.get(
  '/',
  requirePermission('references', 'view'),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = {};
    if (req.user.role !== ROLES.SUPER_ADMIN) {
      filter.sourceEmployeeId = req.employee._id;
    } else if (req.query.employeeId) {
      filter.sourceEmployeeId = req.query.employeeId;
    }
    if (req.query.statusCode) filter.statusCode = req.query.statusCode;
    if (req.query.search) {
      const rx = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ referenceCode: rx }, { referencePersonName: rx }, { companyName: rx }, { phone: rx }];
    }

    const [rows, total] = await Promise.all([
      Reference.find(filter)
        .populate('sourceCompanyId', 'dataCode name')
        .populate('sourceEmployeeId', 'employeeCode fullName role')
        .populate('sourceTokenId', 'tokenNo')
        .populate('convertedCompanyId', 'dataCode name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      Reference.countDocuments(filter),
    ]);

    return ok(
      res,
      rows.map((r) => ({ ...r, id: r._id })),
      { page, pageSize, total }
    );
  })
);

router.post(
  '/',
  requirePermission('references', 'create'),
  asyncHandler(async (req, res) => {
    const body = parseZod(createRefSchema, req.body);
    const referenceCode = await nextCode('REF', 4);
    const ref = await Reference.create({
      ...body,
      referenceCode,
      sourceEmployeeId: req.employee?._id || null,
      statusCode: 'NEW',
    });

    if (req.user.role !== ROLES.SUPER_ADMIN) {
      await notifySuperAdmins({
        type: 'NEW_REFERENCE',
        title: `New Reference: ${ref.referencePersonName}`,
        message: `${req.employee.fullName} added reference ${ref.referencePersonName} (${ref.companyName || ref.phone}).`,
        link: `/erp/super-admin/references`,
        module: 'references',
        recordId: ref._id,
      });
    }

    await logActivity({
      req,
      action: 'CREATE',
      module: 'references',
      recordId: ref._id,
      description: `Created reference ${ref.referenceCode} (${ref.referencePersonName})`,
    });

    return ok(res, ref, null, 201);
  })
);

router.patch(
  '/:id',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const ref = await Reference.findById(req.params.id);
    if (!ref) throw new AppError(404, 'NOT_FOUND', 'Reference not found');
    const body = parseZod(
      z.object({
        statusCode: z.string().optional(),
        remarks: z.string().optional(),
      }),
      req.body
    );
    Object.assign(ref, body);
    await ref.save();
    await logActivity({
      req,
      action: 'UPDATE',
      module: 'references',
      recordId: ref._id,
      description: `Updated reference ${ref.referenceCode} status to ${ref.statusCode}`,
    });
    return ok(res, ref);
  })
);

// Convert reference into a Data Bank company record (Section 13 step 4)
router.post(
  '/:id/convert',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const ref = await Reference.findById(req.params.id);
    if (!ref) throw new AppError(404, 'NOT_FOUND', 'Reference not found');
    if (ref.convertedCompanyId) {
      throw new AppError(409, 'ALREADY_CONVERTED', 'This reference has already been converted to a Data Bank record');
    }

    const companyName = ref.companyName || `${ref.referencePersonName} (Ref)`;
    const dataCode = await nextCode('DB', 4);
    const company = await Company.create({
      dataCode,
      name: companyName,
      normalizedName: normalizeCompanyName(companyName),
      contactPerson: ref.referencePersonName,
      primaryPhone: ref.phone,
      normalizedPhone: normalizePhone(ref.phone),
      secondaryPhone: ref.alternativePhone,
      whatsappNumber: ref.phone,
      email: normalizeEmail(ref.email),
      dataSource: 'REFERENCE',
      remarks: `Converted from reference ${ref.referenceCode}. ${ref.remarks || ''}`.trim(),
      createdBy: req.user._id,
      updatedBy: req.user._id,
    });

    ref.convertedCompanyId = company._id;
    ref.statusCode = 'CONVERTED_TO_DATABANK';
    await ref.save();

    await logActivity({
      req,
      action: 'CONVERT_TO_DATABANK',
      module: 'references',
      recordId: ref._id,
      description: `Converted reference ${ref.referenceCode} into Data Bank record ${company.dataCode}`,
      newValue: { dataCode: company.dataCode, companyId: company._id },
    });

    return ok(res, { reference: ref, company }, null, 201);
  })
);

export default router;
