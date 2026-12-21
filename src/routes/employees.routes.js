import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { Router } from 'express';
import { z } from 'zod';
import {
  ActivityLog,
  Department,
  Designation,
  Employee,
  MarketingActivity,
  RemovedLog,
  ROLES,
  TelecallingActivity,
  Token,
  TokenAssignment,
  TokenSequence,
  User,
  UserSession,
} from '../models/index.js';
import { ENV } from '../config/env.js';
import { withTransaction } from '../config/db.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextSequence, syncTableMaxSequence } from '../utils/sequences.js';
import { parsePagination } from '../utils/normalize.js';
import { logActivity } from '../utils/audit.js';
import { sendEmployeeWelcomeEmail } from '../utils/mailer.js';

const router = Router();
router.use(requireAuth, requireCsrf);

const avatarDir = path.join(ENV.uploadDir, 'avatars');
fs.mkdirSync(avatarDir, { recursive: true });

const uploadAvatar = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, avatarDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.png';
      cb(null, `emp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(png|jpe?g|webp|gif)$/.test(file.mimetype)) cb(null, true);
    else cb(new AppError(422, 'INVALID_FILE', 'Only PNG, JPG, WEBP or GIF images up to 2MB are allowed'));
  },
});

const createEmployeeSchema = z.object({
  firstName: z.string().trim().optional().default(''),
  middleName: z.string().trim().optional().default(''),
  lastName: z.string().trim().optional().default(''),
  fullName: z.string().trim().optional().default(''),
  username: z
    .string()
    .trim()
    .min(2, 'Username must be at least 2 characters')
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, ., _, -'),
  temporaryPassword: z.string().min(2, 'Temporary password must be at least 2 characters').optional().default(''),
  email: z.string().trim().email('Valid email is required'),
  mobile: z.string().trim().min(7, 'Valid mobile number is required'),
  alternativeMobile: z.string().trim().optional().default(''),
  gender: z.string().trim().optional().default(''),
  dateOfBirth: z.string().optional().nullable(),
  departmentCode: z.string().trim().optional().default(''),
  designationCode: z.string().trim().optional().default(''),
  role: z.enum([ROLES.TELECALLING, ROLES.MARKETING, ROLES.DATA_ENTRY]),
  employmentType: z.enum(['PERMANENT', 'TEMPORARY']).optional().default('PERMANENT'),
  dateOfJoining: z.string().optional().nullable(),
  address: z.string().trim().optional().default(''),
  city: z.string().trim().optional().default(''),
  district: z.string().trim().optional().default(''),
  state: z.string().trim().optional().default(''),
  country: z.string().trim().optional().default('India'),
  postalCode: z.string().trim().optional().default(''),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional().default('ACTIVE'),
});

const updateEmployeeSchema = createEmployeeSchema
  .omit({ username: true, temporaryPassword: true })
  .partial();

router.get(
  '/next-defaults',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (_req, res) => {
    const tableMax = await syncTableMaxSequence('EMP');
    const seq = await TokenSequence.findOne({ key: 'CODE-EMP' }).lean();
    const nextNum = Math.max(seq?.lastSerial || 0, tableMax) + 1;
    return ok(res, {
      nextSerial: nextNum,
      nextEmployeeCode: `EMP-${String(nextNum).padStart(4, '0')}`,
      nextDefaultPassword: `in${nextNum}`,
    });
  })
);

router.get(
  '/',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = { deletedAt: null };
    if (req.query.role && [ROLES.TELECALLING, ROLES.MARKETING, ROLES.DATA_ENTRY].includes(req.query.role)) {
      filter.role = req.query.role;
    }
    if (req.query.status && ['ACTIVE', 'INACTIVE'].includes(req.query.status)) {
      filter.status = req.query.status;
    }
    const andClauses = [];
    if (req.query.employmentType === 'TEMPORARY') {
      filter.employmentType = 'TEMPORARY';
    } else if (req.query.employmentType === 'PERMANENT') {
      andClauses.push({
        $or: [
          { employmentType: 'PERMANENT' },
          { employmentType: { $exists: false } },
          { employmentType: null },
          { employmentType: '' },
        ],
      });
    }
    if (req.query.departmentCode) filter.departmentCode = req.query.departmentCode;
    if (req.query.search) {
      const rx = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      andClauses.push({ $or: [{ fullName: rx }, { employeeCode: rx }, { email: rx }, { mobile: rx }] });
    }
    if (andClauses.length) filter.$and = andClauses;

    const [rows, total] = await Promise.all([
      Employee.find(filter)
        .populate('userId', 'username isActive mustChangePassword lastLoginAt')
        .sort({ employeeCode: 1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      Employee.countDocuments(filter),
    ]);

    const empIds = rows.map((r) => r._id);
    const assignments = await TokenAssignment.find({ employeeId: { $in: empIds }, active: true })
      .populate('tokenId', 'totalRecords completedRecords pendingRecords status')
      .lean();

    const statsMap = {};
    for (const a of assignments) {
      const k = String(a.employeeId);
      if (!statsMap[k]) statsMap[k] = { tokens: 0, assigned: 0, completed: 0, pending: 0 };
      if (a.tokenId && a.tokenId.status !== 'CANCELLED') {
        statsMap[k].tokens += 1;
        statsMap[k].assigned += a.tokenId.totalRecords || 0;
        statsMap[k].completed += a.tokenId.completedRecords || 0;
        statsMap[k].pending += a.tokenId.pendingRecords || 0;
      }
    }

    const data = rows.map((r) => ({
      ...r,
      id: r._id,
      username: r.userId?.username || '',
      lastLoginAt: r.userId?.lastLoginAt || null,
      stats: statsMap[String(r._id)] || { tokens: 0, assigned: 0, completed: 0, pending: 0 },
    }));

    return ok(res, data, { page, pageSize, total });
  })
);

router.post(
  '/',
  requireRole(ROLES.SUPER_ADMIN),
  uploadAvatar.single('profileImage'),
  asyncHandler(async (req, res) => {
    const body = parseZod(createEmployeeSchema, req.body);
    const composedName = [body.firstName, body.middleName, body.lastName].filter(Boolean).join(' ').trim();
    const fullName = composedName || body.fullName;
    if (!fullName || fullName.length < 2) {
      throw new AppError(422, 'VALIDATION_ERROR', 'First name and last name are required');
    }

    const uname = body.username.toLowerCase();

    const existingUser = await User.findOne({ username: uname }).lean();
    if (existingUser) {
      throw new AppError(409, 'USERNAME_EXISTS', `Username "${uname}" is already in use`);
    }

    if (!body.departmentCode) {
      body.departmentCode =
        body.designationCode === 'BDE'
          ? 'BUSINESS_DEV'
          : body.role === ROLES.MARKETING
          ? 'MARKETING'
          : body.role === ROLES.DATA_ENTRY
          ? 'DATA_ENTRY'
          : 'TELECALLING';
    }
    if (!body.designationCode) {
      body.designationCode =
        body.role === ROLES.MARKETING
          ? 'MARKETING_EXEC'
          : body.role === ROLES.DATA_ENTRY
          ? 'DATA_ENTRY_EXEC'
          : 'TELECALLING_EXEC';
    }

    const dept = body.departmentCode ? await Department.findOne({ code: body.departmentCode }).lean() : null;
    const desig = body.designationCode ? await Designation.findOne({ code: body.designationCode }).lean() : null;

    await syncTableMaxSequence('EMP');
    const created = await withTransaction(async (session) => {
      const serial = await nextSequence('CODE-EMP', {}, session);
      const employeeCode = `EMP-${String(serial).padStart(4, '0')}`;
      const rawTempPassword = body.temporaryPassword || `in${serial}`;
      const passwordHash = await bcrypt.hash(rawTempPassword, 10);

      const [user] = await User.create(
        [
          {
            username: uname,
            passwordHash,
            role: body.role,
            isActive: body.status === 'ACTIVE',
            mustChangePassword: (body.employmentType || 'PERMANENT') !== 'TEMPORARY',
          },
        ],
        session ? { session } : {}
      );

      const [employee] = await Employee.create(
        [
          {
            employeeCode,
            userId: user._id,
            firstName: body.firstName || fullName.split(/\s+/)[0] || '',
            middleName: body.middleName || '',
            lastName: body.lastName || fullName.split(/\s+/).slice(1).join(' ') || '',
            fullName,
            email: body.email,
            senderEmail: 'innovexa.in@gmail.com',
            mobile: body.mobile,
            alternativeMobile: body.alternativeMobile,
            gender: body.gender,
            dateOfBirth: body.dateOfBirth ? new Date(body.dateOfBirth) : null,
            departmentId: dept?._id || null,
            designationId: desig?._id || null,
            departmentCode: body.departmentCode,
            designationCode: body.designationCode,
            role: body.role,
            employmentType: body.employmentType || 'PERMANENT',
            dateOfJoining: body.dateOfJoining ? new Date(body.dateOfJoining) : new Date(),
            address: body.address,
            city: body.city,
            district: body.district,
            state: body.state,
            country: body.country,
            postalCode: body.postalCode,
            profileImage: req.file ? `/erp-uploads/avatars/${req.file.filename}` : '',
            status: body.status,
          },
        ],
        session ? { session } : {}
      );

      return { user, employee, rawTempPassword };
    });

    const emailDelivery = await sendEmployeeWelcomeEmail({
      fullName: created.employee.fullName,
      employeeCode: created.employee.employeeCode,
      username: created.user.username,
      temporaryPassword: created.rawTempPassword,
      role: created.employee.role,
      departmentCode: created.employee.departmentCode,
      designationCode: created.employee.designationCode,
      employmentType: created.employee.employmentType,
      dateOfJoining: created.employee.dateOfJoining,
      email: created.employee.email,
    });

    await logActivity({
      req,
      action: 'CREATE',
      module: 'employees',
      recordId: created.employee._id,
      description: `Created employee ${created.employee.employeeCode} (${created.employee.fullName}) — Email ${emailDelivery.sent ? 'sent' : emailDelivery.mode} to ${created.employee.email}`,
      newValue: {
        employeeCode: created.employee.employeeCode,
        username: uname,
        role: body.role,
        emailSent: emailDelivery.sent,
      },
    });

    return ok(
      res,
      {
        ...created.employee.toObject(),
        id: created.employee._id,
        username: created.user.username,
        emailDelivery: {
          sent: emailDelivery.sent,
          mode: emailDelivery.mode,
          message: emailDelivery.message,
          from: emailDelivery.from,
          to: emailDelivery.to,
          subject: emailDelivery.subject,
          text: emailDelivery.text,
          mailtoUrl: emailDelivery.mailtoUrl,
          gmailUrl: emailDelivery.gmailUrl,
        },
      },
      null,
      201
    );
  })
);

router.get(
  '/:id',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const emp = await Employee.findOne({ _id: req.params.id, deletedAt: null })
      .populate('userId', 'username isActive mustChangePassword lastLoginAt lastLoginIp createdAt')
      .lean();
    if (!emp) throw new AppError(404, 'NOT_FOUND', 'Employee not found');

    const assignments = await TokenAssignment.find({ employeeId: emp._id })
      .populate('tokenId')
      .sort({ createdAt: -1 })
      .lean();

    const activeTokens = assignments
      .filter((a) => a.active && a.tokenId && a.tokenId.status !== 'CANCELLED')
      .map((a) => ({
        ...a.tokenId,
        deadline: a.deadline,
        priority: a.priority,
        assignedAt: a.assignmentDate,
      }));

    const [callsCount, marketingCount, recentLogs] = await Promise.all([
      TelecallingActivity.countDocuments({ employeeId: emp._id }),
      MarketingActivity.countDocuments({ employeeId: emp._id }),
      ActivityLog.find({ userId: emp.userId?._id }).sort({ createdAt: -1 }).limit(20).lean(),
    ]);

    const totals = activeTokens.reduce(
      (acc, t) => ({
        assigned: acc.assigned + (t.totalRecords || 0),
        completed: acc.completed + (t.completedRecords || 0),
        pending: acc.pending + (t.pendingRecords || 0),
      }),
      { assigned: 0, completed: 0, pending: 0 }
    );

    return ok(res, {
      ...emp,
      id: emp._id,
      username: emp.userId?.username || '',
      loginInfo: {
        username: emp.userId?.username || '',
        isActive: emp.userId?.isActive ?? false,
        mustChangePassword: emp.userId?.mustChangePassword ?? false,
        lastLoginAt: emp.userId?.lastLoginAt || null,
        lastLoginIp: emp.userId?.lastLoginIp || '',
      },
      tokens: activeTokens,
      performance: {
        ...totals,
        completionRate: totals.assigned ? Math.round((totals.completed / totals.assigned) * 100) : 0,
        callsCount,
        marketingCount,
      },
      recentActivity: recentLogs,
    });
  })
);

router.patch(
  '/:id',
  requireRole(ROLES.SUPER_ADMIN),
  uploadAvatar.single('profileImage'),
  asyncHandler(async (req, res) => {
    const emp = await Employee.findOne({ _id: req.params.id, deletedAt: null });
    if (!emp) throw new AppError(404, 'NOT_FOUND', 'Employee not found');

    const body = parseZod(updateEmployeeSchema, req.body);
    const oldValue = { fullName: emp.fullName, role: emp.role, status: emp.status, email: emp.email };

    const nextFirst = body.firstName !== undefined ? body.firstName : emp.firstName;
    const nextMiddle = body.middleName !== undefined ? body.middleName : emp.middleName;
    const nextLast = body.lastName !== undefined ? body.lastName : emp.lastName;
    const recomposed =
      body.firstName !== undefined || body.middleName !== undefined || body.lastName !== undefined
        ? [nextFirst, nextMiddle, nextLast].filter(Boolean).join(' ').trim()
        : body.fullName;

    Object.assign(emp, {
      ...(body.firstName !== undefined && { firstName: body.firstName }),
      ...(body.middleName !== undefined && { middleName: body.middleName }),
      ...(body.lastName !== undefined && { lastName: body.lastName }),
      ...(recomposed && { fullName: recomposed }),
      ...(body.email !== undefined && { email: body.email }),
      ...(body.mobile !== undefined && { mobile: body.mobile }),
      ...(body.alternativeMobile !== undefined && { alternativeMobile: body.alternativeMobile }),
      ...(body.gender !== undefined && { gender: body.gender }),
      ...(body.dateOfBirth !== undefined && { dateOfBirth: body.dateOfBirth ? new Date(body.dateOfBirth) : null }),
      ...(body.departmentCode !== undefined && { departmentCode: body.departmentCode }),
      ...(body.designationCode !== undefined && { designationCode: body.designationCode }),
      ...(body.role !== undefined && { role: body.role }),
      ...(body.dateOfJoining !== undefined && { dateOfJoining: body.dateOfJoining ? new Date(body.dateOfJoining) : emp.dateOfJoining }),
      ...(body.address !== undefined && { address: body.address }),
      ...(body.city !== undefined && { city: body.city }),
      ...(body.district !== undefined && { district: body.district }),
      ...(body.state !== undefined && { state: body.state }),
      ...(body.country !== undefined && { country: body.country }),
      ...(body.postalCode !== undefined && { postalCode: body.postalCode }),
      ...(body.status !== undefined && { status: body.status }),
      ...(req.file && { profileImage: `/erp-uploads/avatars/${req.file.filename}` }),
    });
    await emp.save();

    if (body.role !== undefined || body.status !== undefined) {
      const userUpdate = {};
      if (body.role !== undefined) userUpdate.role = body.role;
      if (body.status !== undefined) userUpdate.isActive = body.status === 'ACTIVE';
      await User.findByIdAndUpdate(emp.userId, { $set: userUpdate });
      if (body.status === 'INACTIVE') {
        await UserSession.updateMany({ userId: emp.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
      }
    }

    await logActivity({
      req,
      action: 'UPDATE',
      module: 'employees',
      recordId: emp._id,
      description: `Updated employee ${emp.employeeCode}`,
      oldValue,
      newValue: { fullName: emp.fullName, role: emp.role, status: emp.status, email: emp.email },
    });

    return ok(res, emp);
  })
);

router.patch(
  '/:id/status',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const { status } = parseZod(z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }), req.body);
    const emp = await Employee.findOne({ _id: req.params.id, deletedAt: null });
    if (!emp) throw new AppError(404, 'NOT_FOUND', 'Employee not found');

    const prev = emp.status;
    emp.status = status;
    await emp.save();
    await User.findByIdAndUpdate(emp.userId, { $set: { isActive: status === 'ACTIVE' } });

    if (status === 'INACTIVE') {
      await UserSession.updateMany({ userId: emp.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
    }

    await logActivity({
      req,
      action: status === 'ACTIVE' ? 'ACTIVATE' : 'DEACTIVATE',
      module: 'employees',
      recordId: emp._id,
      description: `Changed employee ${emp.employeeCode} status from ${prev} to ${status}`,
      oldValue: { status: prev },
      newValue: { status },
    });

    return ok(res, emp);
  })
);

router.post(
  '/:id/reset-password',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const { temporaryPassword } = parseZod(
      z.object({ temporaryPassword: z.string().min(6, 'Temporary password must be at least 6 characters') }),
      req.body
    );
    const emp = await Employee.findOne({ _id: req.params.id, deletedAt: null });
    if (!emp) throw new AppError(404, 'NOT_FOUND', 'Employee not found');

    const passwordHash = await bcrypt.hash(temporaryPassword, 10);
    await User.findByIdAndUpdate(emp.userId, {
      $set: {
        passwordHash,
        mustChangePassword: emp.employmentType !== 'TEMPORARY',
        failedLoginAttempts: 0,
        lockUntil: null,
      },
    });
    await UserSession.updateMany({ userId: emp.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });

    await logActivity({
      req,
      action: 'RESET_PASSWORD',
      module: 'employees',
      recordId: emp._id,
      description: `Super Admin reset temporary password for ${emp.employeeCode}`,
    });

    return ok(res, { reset: true, employeeCode: emp.employeeCode });
  })
);

router.delete(
  '/:id',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const { reason } = req.body || {};
    const emp = await Employee.findOne({ _id: req.params.id, deletedAt: null });
    if (!emp) throw new AppError(404, 'NOT_FOUND', 'Employee not found or already deleted');

    const prevStatus = emp.status;
    emp.deletedAt = new Date();
    emp.status = 'INACTIVE';
    await emp.save();

    await User.findByIdAndUpdate(emp.userId, {
      $set: { deletedAt: new Date(), isActive: false },
    });
    await UserSession.updateMany({ userId: emp.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });

    const logEntry = await RemovedLog.create({
      recordType: 'EMPLOYEE',
      recordId: String(emp._id),
      recordCode: emp.employeeCode,
      recordTitle: `${emp.fullName} (${emp.role})`,
      action: 'SOFT_DELETE',
      reason: reason || 'Moved to Trash by Super Admin',
      deletedBy: req.user._id,
      deletedByName: req.user.username || 'Super Admin',
      snapshot: emp.toObject(),
      isPermanent: false,
      canRetrieve: true,
    });

    await logActivity({
      req,
      action: 'SOFT_DELETE',
      module: 'employees',
      recordId: emp._id,
      description: `Moved employee ${emp.employeeCode} (${emp.fullName}) to Trash`,
      oldValue: { status: prevStatus, deletedAt: null },
      newValue: { status: 'INACTIVE', deletedAt: emp.deletedAt, reason },
    });

    return ok(res, { movedToTrash: true, id: emp._id, log: logEntry });
  })
);

export default router;
