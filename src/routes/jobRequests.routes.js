import { Router } from 'express';
import { z } from 'zod';
import { JobRequest, ROLES } from '../models/index.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextCode } from '../utils/sequences.js';
import { normalizeEmail, normalizePhone, parsePagination } from '../utils/normalize.js';
import { logActivity, notifySuperAdmins } from '../utils/audit.js';

const router = Router();

const registerSchema = z.object({
  registrationType: z.string().trim().optional().default('DATA_ENTRY_NEW_REGISTRATION'),
  fullName: z.string().trim().min(2, 'Full name is required'),
  email: z.string().trim().email('Valid email address is required'),
  mobile: z.string().trim().min(7, 'Valid mobile number is required'),
  alternativeMobile: z.string().trim().optional().default(''),
  gender: z.string().trim().optional().default(''),
  qualification: z.string().trim().optional().default(''),
  experience: z.string().trim().optional().default(''),
  preferredRole: z.enum(['DATA_ENTRY', 'TELECALLING', 'MARKETING']).optional().default('DATA_ENTRY'),
  country: z.string().trim().optional().default('India'),
  state: z.string().trim().optional().default(''),
  district: z.string().trim().optional().default(''),
  postalCode: z.string().trim().optional().default(''),
  city: z.string().trim().optional().default(''),
  address: z.string().trim().optional().default(''),
  skills: z.string().trim().optional().default(''),
  notes: z.string().trim().optional().default(''),
});

const updateStatusSchema = z.object({
  status: z.enum(['PENDING', 'REVIEWED', 'APPROVED', 'REJECTED']),
  adminRemarks: z.string().trim().optional(),
});

// Public endpoint used from the /erp/login Registration flow
router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const body = parseZod(registerSchema, req.body);
    const mobile = normalizePhone(body.mobile) || body.mobile;
    const email = normalizeEmail(body.email) || body.email.toLowerCase();

    const existingPending = await JobRequest.findOne({
      status: 'PENDING',
      $or: [{ mobile }, { email }],
    }).lean();
    if (existingPending) {
      throw new AppError(
        409,
        'DUPLICATE_REQUEST',
        `A pending registration (${existingPending.requestCode}) already exists for this email or mobile number.`
      );
    }

    const requestCode = await nextCode('JR', 4);
    const doc = await JobRequest.create({
      ...body,
      email,
      mobile,
      alternativeMobile: normalizePhone(body.alternativeMobile) || body.alternativeMobile,
      requestCode,
      status: 'PENDING',
    });

    await notifySuperAdmins({
      type: 'JOB_REQUEST',
      title: `New Job Request: ${doc.fullName}`,
      message: `${doc.fullName} submitted a Data Entry registration (${doc.requestCode}) — ${doc.mobile}.`,
      link: '/erp/super-admin/job-requests',
      module: 'job_requests',
      recordId: doc._id,
    });

    await logActivity({
      req,
      action: 'CREATE',
      module: 'job_requests',
      recordId: doc._id,
      description: `New registration submitted: ${doc.requestCode} (${doc.fullName})`,
    });

    return ok(
      res,
      {
        jobRequest: { ...doc.toObject(), id: doc._id },
        message: `Registration submitted (${doc.requestCode}). Sent to Admin Job Request queue.`,
      },
      null,
      201
    );
  })
);

// Super Admin endpoints
router.use(requireAuth, requireCsrf, requireRole(ROLES.SUPER_ADMIN));

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.search) {
      const rx = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { requestCode: rx },
        { fullName: rx },
        { email: rx },
        { mobile: rx },
        { city: rx },
        { district: rx },
        { state: rx },
      ];
    }

    const [rows, total, counts] = await Promise.all([
      JobRequest.find(filter)
        .populate('reviewedBy', 'username')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      JobRequest.countDocuments(filter),
      JobRequest.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);

    const summary = { total: 0, pending: 0, reviewed: 0, approved: 0, rejected: 0 };
    for (const c of counts) {
      summary.total += c.count;
      if (c._id === 'PENDING') summary.pending = c.count;
      if (c._id === 'REVIEWED') summary.reviewed = c.count;
      if (c._id === 'APPROVED') summary.approved = c.count;
      if (c._id === 'REJECTED') summary.rejected = c.count;
    }

    return ok(
      res,
      rows.map((r) => ({ ...r, id: r._id })),
      { page, pageSize, total, summary }
    );
  })
);

router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const body = parseZod(updateStatusSchema, req.body);
    const doc = await JobRequest.findById(req.params.id);
    if (!doc) throw new AppError(404, 'NOT_FOUND', 'Job request not found');

    const prevStatus = doc.status;
    doc.status = body.status;
    if (body.adminRemarks !== undefined) doc.adminRemarks = body.adminRemarks;
    doc.reviewedBy = req.user._id;
    doc.reviewedAt = new Date();
    await doc.save();

    await logActivity({
      req,
      action: 'UPDATE_STATUS',
      module: 'job_requests',
      recordId: doc._id,
      description: `Job request ${doc.requestCode} status updated: ${prevStatus} -> ${doc.status}`,
    });

    return ok(res, { jobRequest: { ...doc.toObject(), id: doc._id } });
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const doc = await JobRequest.findByIdAndDelete(req.params.id);
    if (!doc) throw new AppError(404, 'NOT_FOUND', 'Job request not found');

    await logActivity({
      req,
      action: 'DELETE',
      module: 'job_requests',
      recordId: doc._id,
      description: `Deleted job request ${doc.requestCode} (${doc.fullName})`,
    });

    return ok(res, { deleted: true });
  })
);

export default router;
