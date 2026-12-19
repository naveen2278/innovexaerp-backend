import { Router } from 'express';
import { z } from 'zod';
import {
  Client,
  Company,
  CustomField,
  CustomFieldOption,
  MarketingActivity,
  Reference,
  ROLES,
  TelecallingActivity,
} from '../models/index.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { logActivity } from '../utils/audit.js';

const router = Router();
router.use(requireAuth, requireCsrf);

// All authenticated users can read dynamic dropdown fields
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const includeDisabled = req.query.includeDisabled === 'true' && req.user.role === ROLES.SUPER_ADMIN;
    const fields = await CustomField.find({ isActive: true }).sort({ name: 1 }).lean();
    const optFilter = includeDisabled ? {} : { isActive: true };
    const options = await CustomFieldOption.find(optFilter).sort({ sortOrder: 1, label: 1 }).lean();

    const grouped = {};
    for (const o of options) {
      if (!grouped[o.fieldKey]) grouped[o.fieldKey] = [];
      grouped[o.fieldKey].push(o);
    }

    const data = fields.map((f) => ({
      ...f,
      id: f._id,
      options: grouped[f.key] || [],
    }));
    return ok(res, data);
  })
);

router.post(
  '/',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const body = parseZod(
      z.object({
        key: z
          .string()
          .trim()
          .min(2)
          .regex(/^[a-z0-9_]+$/, 'Key must be lowercase letters, numbers, underscores'),
        name: z.string().trim().min(2),
        fieldType: z.enum(['DROPDOWN', 'TEXT', 'NUMBER', 'DATE']).default('DROPDOWN'),
        description: z.string().optional().default(''),
      }),
      req.body
    );

    const exists = await CustomField.findOne({ key: body.key }).lean();
    if (exists) throw new AppError(409, 'FIELD_EXISTS', `Field key "${body.key}" already exists`);

    const field = await CustomField.create({ ...body, isSystem: false, isActive: true });
    await logActivity({
      req,
      action: 'CREATE',
      module: 'fields',
      recordId: field._id,
      description: `Created dynamic field ${field.name}`,
      newValue: body,
    });
    return ok(res, { ...field.toObject(), options: [] }, null, 201);
  })
);

router.patch(
  '/:id',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const field = await CustomField.findById(req.params.id);
    if (!field) throw new AppError(404, 'NOT_FOUND', 'Field not found');
    const body = parseZod(
      z.object({
        name: z.string().trim().min(2).optional(),
        description: z.string().optional(),
        defaultOptionCode: z.string().optional(),
        isActive: z.boolean().optional(),
      }),
      req.body
    );
    Object.assign(field, body);
    await field.save();
    await logActivity({
      req,
      action: 'UPDATE',
      module: 'fields',
      recordId: field._id,
      description: `Updated field ${field.name}`,
      newValue: body,
    });
    return ok(res, field);
  })
);

router.post(
  '/:id/options',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const field = await CustomField.findById(req.params.id);
    if (!field) throw new AppError(404, 'NOT_FOUND', 'Field not found');

    const body = parseZod(
      z.object({
        code: z.string().trim().min(1).optional(),
        label: z.string().trim().min(1, 'Option label is required'),
        color: z.string().trim().optional().default('#3b82f6'),
        sortOrder: z.number().int().optional(),
        isDefault: z.boolean().optional().default(false),
      }),
      req.body
    );

    const code = (
      body.code ||
      body.label
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_|_$/g, '')
    ).slice(0, 40);

    const dup = await CustomFieldOption.findOne({ fieldKey: field.key, code }).lean();
    if (dup) throw new AppError(409, 'OPTION_EXISTS', `Option code "${code}" already exists in ${field.name}`);

    const maxOrder = await CustomFieldOption.findOne({ fieldKey: field.key }).sort({ sortOrder: -1 }).lean();
    if (body.isDefault) {
      await CustomFieldOption.updateMany({ fieldKey: field.key }, { $set: { isDefault: false } });
      field.defaultOptionCode = code;
      await field.save();
    }

    const opt = await CustomFieldOption.create({
      fieldId: field._id,
      fieldKey: field.key,
      code,
      label: body.label,
      color: body.color,
      sortOrder: body.sortOrder ?? (maxOrder?.sortOrder || 0) + 1,
      isDefault: body.isDefault,
      isActive: true,
      isSystemProtected: false,
    });

    await logActivity({
      req,
      action: 'ADD_OPTION',
      module: 'fields',
      recordId: opt._id,
      description: `Added option "${opt.label}" (${opt.code}) to ${field.name}`,
      newValue: opt.toObject(),
    });
    return ok(res, opt, null, 201);
  })
);

router.patch(
  '/:id/options/:optionId',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const opt = await CustomFieldOption.findOne({ _id: req.params.optionId, fieldId: req.params.id });
    if (!opt) throw new AppError(404, 'NOT_FOUND', 'Option not found');

    const body = parseZod(
      z.object({
        label: z.string().trim().min(1).optional(),
        color: z.string().trim().optional(),
        sortOrder: z.number().int().optional(),
        isActive: z.boolean().optional(),
        isDefault: z.boolean().optional(),
      }),
      req.body
    );

    if (body.isActive === false && opt.isSystemProtected) {
      throw new AppError(400, 'PROTECTED_OPTION', `"${opt.label}" is a system-critical option and cannot be disabled`);
    }

    const oldVal = { label: opt.label, isActive: opt.isActive, sortOrder: opt.sortOrder };
    if (body.isDefault) {
      await CustomFieldOption.updateMany({ fieldKey: opt.fieldKey }, { $set: { isDefault: false } });
      await CustomField.findByIdAndUpdate(opt.fieldId, { $set: { defaultOptionCode: opt.code } });
    }
    Object.assign(opt, body);
    await opt.save();

    await logActivity({
      req,
      action: 'UPDATE_OPTION',
      module: 'fields',
      recordId: opt._id,
      description: `Updated option ${opt.code} in ${opt.fieldKey}`,
      oldValue: oldVal,
      newValue: body,
    });
    return ok(res, opt);
  })
);

router.delete(
  '/:id/options/:optionId',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const opt = await CustomFieldOption.findOne({ _id: req.params.optionId, fieldId: req.params.id });
    if (!opt) throw new AppError(404, 'NOT_FOUND', 'Option not found');
    if (opt.isSystemProtected) {
      throw new AppError(400, 'PROTECTED_OPTION', 'System-critical options cannot be deleted');
    }

    // Check usage across key collections before allowing delete
    const usageChecks = await Promise.all([
      Company.exists({
        $or: [
          { industry: opt.code },
          { companyCategory: opt.code },
          { businessType: opt.code },
          { dataSource: opt.code },
        ],
      }),
      TelecallingActivity.exists({ $or: [{ statusCode: opt.code }, { remarkCode: opt.code }] }),
      MarketingActivity.exists({ statusCode: opt.code }),
      Client.exists({ $or: [{ statusCode: opt.code }, { projectType: opt.code }] }),
      Reference.exists({ statusCode: opt.code }),
    ]);
    const inUse = usageChecks.some(Boolean);

    if (inUse) {
      throw new AppError(
        409,
        'OPTION_IN_USE',
        'This option is referenced by historical records and cannot be deleted. Disable it instead.'
      );
    }

    await opt.deleteOne();
    await logActivity({
      req,
      action: 'DELETE_OPTION',
      module: 'fields',
      recordId: opt._id,
      description: `Deleted unused option "${opt.label}" (${opt.code}) from ${opt.fieldKey}`,
    });
    return ok(res, { deleted: true });
  })
);

export default router;
