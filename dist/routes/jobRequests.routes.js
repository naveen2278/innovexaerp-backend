import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { Department, Designation, Employee, JobRequest, ROLES, User } from '../models/index.js';
import { withTransaction } from '../config/db.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextCode, nextSequence, syncTableMaxSequence } from '../utils/sequences.js';
import { normalizeEmail, normalizePhone, parsePagination } from '../utils/normalize.js';
import { logActivity, notifySuperAdmins } from '../utils/audit.js';
import { sendEmployeeWelcomeEmail, sendJobRegistrationEmail, sendJobRemovalEmail } from '../utils/mailer.js';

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

    const emailDelivery = await sendJobRegistrationEmail({
      fullName: doc.fullName,
      requestCode: doc.requestCode,
      email: doc.email,
      mobile: doc.mobile,
      city: doc.city,
      district: doc.district,
      state: doc.state,
      country: doc.country,
      postalCode: doc.postalCode,
    });

    await logActivity({
      req,
      action: 'CREATE',
      module: 'job_requests',
      recordId: doc._id,
      description: `New registration submitted: ${doc.requestCode} (${doc.fullName}) — Confirmation mail ${
        emailDelivery.sent ? 'sent' : emailDelivery.mode
      } to ${doc.email}`,
    });

    return ok(
      res,
      {
        jobRequest: { ...doc.toObject(), id: doc._id },
        emailDelivery: {
          sent: emailDelivery.sent,
          mode: emailDelivery.mode,
          to: emailDelivery.to,
          message: emailDelivery.message,
        },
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

async function generateUniqueUsername(fullName, serial) {
  const firstWord = String(fullName || '')
    .trim()
    .split(/\s+/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const base = `${firstWord || 'emp'}inn${serial}`;
  if (!(await User.exists({ username: base }))) return base;
  for (let i = 1; i <= 50; i += 1) {
    const candidate = `${firstWord || 'emp'}inn${serial}_${i}`;
    if (!(await User.exists({ username: candidate }))) return candidate;
  }
  return `${firstWord || 'emp'}${Date.now().toString().slice(-5)}`;
}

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

    let createdEmployeePayload = null;
    let emailDelivery = null;

    if (body.status === 'APPROVED' && !doc.convertedEmployeeId) {
      const existingEmp = await Employee.findOne({
        deletedAt: null,
        $or: [{ email: doc.email }, { mobile: doc.mobile }],
      })
        .populate('userId', 'username')
        .lean();

      if (existingEmp) {
        doc.convertedEmployeeId = existingEmp._id;
        doc.convertedEmployeeCode = existingEmp.employeeCode;
        createdEmployeePayload = {
          ...existingEmp,
          id: existingEmp._id,
          username: existingEmp.userId?.username || '',
          alreadyExisted: true,
        };
      } else {
        const role = [ROLES.DATA_ENTRY, ROLES.TELECALLING, ROLES.MARKETING].includes(doc.preferredRole)
          ? doc.preferredRole
          : ROLES.DATA_ENTRY;
        const departmentCode =
          role === ROLES.MARKETING
            ? 'MARKETING'
            : role === ROLES.TELECALLING
            ? 'TELECALLING'
            : 'DATA_ENTRY';
        const designationCode =
          role === ROLES.MARKETING
            ? 'MARKETING_EXEC'
            : role === ROLES.TELECALLING
            ? 'TELECALLING_EXEC'
            : 'DATA_ENTRY_EXEC';

        const [dept, desig] = await Promise.all([
          Department.findOne({ code: departmentCode }).lean(),
          Designation.findOne({ code: designationCode }).lean(),
        ]);

        await syncTableMaxSequence('EMP');
        const parts = String(doc.fullName || '').trim().split(/\s+/);
        const firstName = parts[0] || '';
        const middleName = parts.length > 2 ? parts.slice(1, -1).join(' ') : '';
        const lastName = parts.length > 1 ? parts[parts.length - 1] : '';

        const created = await withTransaction(async (session) => {
          const serial = await nextSequence('CODE-EMP', {}, session);
          const employeeCode = `EMP-${String(serial).padStart(4, '0')}`;
          const username = await generateUniqueUsername(doc.fullName, serial);
          const temporaryPassword = `in${serial}`;
          const passwordHash = await bcrypt.hash(temporaryPassword, 10);

          const [user] = await User.create(
            [
              {
                username,
                passwordHash,
                role,
                isActive: true,
                mustChangePassword: false,
              },
            ],
            session ? { session } : {}
          );

          const [employee] = await Employee.create(
            [
              {
                employeeCode,
                userId: user._id,
                firstName,
                middleName,
                lastName,
                fullName: doc.fullName,
                email: doc.email,
                senderEmail: 'innovexa.in@gmail.com',
                mobile: doc.mobile,
                alternativeMobile: doc.alternativeMobile || '',
                gender: doc.gender || '',
                departmentId: dept?._id || null,
                designationId: desig?._id || null,
                departmentCode,
                designationCode,
                role,
                employmentType: 'TEMPORARY',
                dateOfJoining: new Date(),
                address: doc.address || '',
                city: doc.city || '',
                district: doc.district || '',
                state: doc.state || '',
                country: doc.country || 'India',
                postalCode: doc.postalCode || '',
                status: 'ACTIVE',
              },
            ],
            session ? { session } : {}
          );

          return { user, employee, temporaryPassword };
        });

        doc.convertedEmployeeId = created.employee._id;
        doc.convertedEmployeeCode = created.employee.employeeCode;

        emailDelivery = await sendEmployeeWelcomeEmail({
          fullName: created.employee.fullName,
          employeeCode: created.employee.employeeCode,
          username: created.user.username,
          temporaryPassword: created.temporaryPassword,
          role: created.employee.role,
          departmentCode: created.employee.departmentCode,
          designationCode: created.employee.designationCode,
          employmentType: 'TEMPORARY',
          dateOfJoining: created.employee.dateOfJoining,
          email: created.employee.email,
        });

        createdEmployeePayload = {
          ...created.employee.toObject(),
          id: created.employee._id,
          username: created.user.username,
          temporaryPassword: created.temporaryPassword,
        };

        await logActivity({
          req,
          action: 'CREATE',
          module: 'employees',
          recordId: created.employee._id,
          description: `Approved job request ${doc.requestCode} -> Created Temporary Employee ${created.employee.employeeCode} (${created.user.username})`,
        });
      }
    }

    if (body.status === 'REJECTED' && prevStatus !== 'REJECTED') {
      emailDelivery = await sendJobRemovalEmail({
        fullName: doc.fullName,
        requestCode: doc.requestCode,
        email: doc.email,
        reason: doc.adminRemarks || body.adminRemarks || '',
        actionType: 'REJECTED',
      });
    }

    await doc.save();

    await logActivity({
      req,
      action: 'UPDATE_STATUS',
      module: 'job_requests',
      recordId: doc._id,
      description: `Job request ${doc.requestCode} status updated: ${prevStatus} -> ${doc.status}`,
    });

    return ok(res, {
      jobRequest: { ...doc.toObject(), id: doc._id },
      employee: createdEmployeePayload,
      emailDelivery,
    });
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const doc = await JobRequest.findByIdAndDelete(req.params.id);
    if (!doc) throw new AppError(404, 'NOT_FOUND', 'Job request not found');

    const emailDelivery = await sendJobRemovalEmail({
      fullName: doc.fullName,
      requestCode: doc.requestCode,
      email: doc.email,
      reason: doc.adminRemarks || '',
      actionType: 'REMOVED',
    });

    await logActivity({
      req,
      action: 'DELETE',
      module: 'job_requests',
      recordId: doc._id,
      description: `Deleted job request ${doc.requestCode} (${doc.fullName}) — Notification mail ${
        emailDelivery.sent ? 'sent' : emailDelivery.mode
      } to ${doc.email}`,
    });

    return ok(res, {
      deleted: true,
      emailDelivery: {
        sent: emailDelivery.sent,
        mode: emailDelivery.mode,
        to: emailDelivery.to,
        message: emailDelivery.message,
      },
    });
  })
);

export default router;
