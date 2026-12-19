import { Router } from 'express';
import { z } from 'zod';
import {
  Company,
  Employee,
  RemovedLog,
  ROLES,
  Token,
  TokenAssignment,
  TokenAssignmentHistory,
  TokenAssignmentRecord,
} from '../models/index.js';
import { withTransaction } from '../config/db.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextTokenNumber, previewNextTokenNumber } from '../utils/sequences.js';
import { parsePagination } from '../utils/normalize.js';
import { logActivity, notifyUser } from '../utils/audit.js';

const router = Router();
router.use(requireAuth, requireCsrf);

const createTokenSchema = z.object({
  assignmentName: z.string().trim().optional().default(''),
  role: z.enum([ROLES.TELECALLING, ROLES.MARKETING]),
  employeeId: z.string().min(1, 'Employee is required'),
  companyIds: z.array(z.string().min(1)).min(1, 'Select at least one company record'),
  deadline: z.string().optional().nullable(),
  priority: z.string().trim().optional().default('MEDIUM'),
  instructions: z.string().trim().optional().default(''),
});

export async function recalculateTokenProgress(tokenId) {
  const token = await Token.findById(tokenId);
  if (!token || token.status === 'CANCELLED') return token;
  const activeAssign = await TokenAssignment.findOne({ tokenId: token._id, active: true }).lean();
  if (!activeAssign) return token;

  const [total, completed, inProgress] = await Promise.all([
    TokenAssignmentRecord.countDocuments({ assignmentId: activeAssign._id }),
    TokenAssignmentRecord.countDocuments({ assignmentId: activeAssign._id, workStatus: 'COMPLETED' }),
    TokenAssignmentRecord.countDocuments({ assignmentId: activeAssign._id, workStatus: 'IN_PROGRESS' }),
  ]);

  const pending = Math.max(0, total - completed);
  token.totalRecords = total;
  token.completedRecords = completed;
  token.pendingRecords = pending;

  if (total > 0 && completed === total) {
    token.status = 'COMPLETED';
  } else if (completed > 0 || inProgress > 0) {
    token.status = 'IN_PROGRESS';
  } else if (token.status !== 'REASSIGNED') {
    token.status = 'ASSIGNED';
  }
  await token.save();
  return token;
}

router.get(
  '/next-number',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (_req, res) => {
    const nextTokenNo = await previewNextTokenNumber(new Date());
    return ok(res, { nextTokenNo });
  })
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const assignFilter = { active: true };

    if (req.user.role !== ROLES.SUPER_ADMIN) {
      assignFilter.employeeId = req.employee._id;
    } else if (req.query.employeeId) {
      assignFilter.employeeId = req.query.employeeId;
    }

    if (req.query.role && [ROLES.TELECALLING, ROLES.MARKETING].includes(req.query.role)) {
      assignFilter.role = req.query.role;
    }

    const activeAssigns = await TokenAssignment.find(assignFilter).lean();
    const empIds = [...new Set(activeAssigns.map((a) => String(a.employeeId || '')).filter(Boolean))];
    const emps = empIds.length
      ? await Employee.find({ _id: { $in: empIds } })
          .select('employeeCode fullName role email mobile')
          .lean()
      : [];
    const empMap = new Map(emps.map((e) => [String(e._id), e]));
    const missingEmpIds = empIds.filter((id) => !empMap.has(id));
    if (missingEmpIds.length) {
      const removedLogs = await RemovedLog.find({ recordType: 'EMPLOYEE', recordId: { $in: missingEmpIds } }).lean();
      for (const l of removedLogs) {
        const rid = String(l.recordId || '');
        if (rid && !empMap.has(rid)) {
          empMap.set(rid, {
            id: rid,
            _id: rid,
            employeeCode: l.recordCode || '',
            fullName: String(l.recordTitle || 'Removed Employee').replace(/\s*\([^)]+\)\s*$/, ''),
            isRemoved: true,
          });
        }
      }
    }

    const assignByToken = new Map(
      activeAssigns.map((a) => [
        String(a.tokenId),
        { ...a, employeeObj: empMap.get(String(a.employeeId || '')) || null },
      ])
    );
    const tokenFilter = {};

    if (req.user.role !== ROLES.SUPER_ADMIN || req.query.employeeId) {
      tokenFilter._id = { $in: activeAssigns.map((a) => a.tokenId) };
    }
    if (req.query.role && [ROLES.TELECALLING, ROLES.MARKETING].includes(req.query.role)) {
      tokenFilter.roleType = req.query.role;
    }
    if (req.query.status) tokenFilter.status = req.query.status;
    if (req.query.search) {
      const rx = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      tokenFilter.$or = [{ tokenNo: rx }, { assignmentName: rx }];
    }

    const [tokens, total] = await Promise.all([
      Token.find(tokenFilter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).lean(),
      Token.countDocuments(tokenFilter),
    ]);

    const data = tokens.map((t) => {
      const a = assignByToken.get(String(t._id));
      const progress = t.totalRecords > 0 ? Math.round((t.completedRecords / t.totalRecords) * 100) : 0;
      return {
        ...t,
        id: t._id,
        progress,
        employee: a?.employeeObj || null,
        deadline: a?.deadline || null,
        priority: a?.priority || 'MEDIUM',
        instructions: a?.instructions || '',
        assignmentDate: a?.assignmentDate || t.createdAt,
        assignmentId: a?._id || null,
      };
    });

    return ok(res, data, { page, pageSize, total });
  })
);

router.post(
  '/',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const body = parseZod(createTokenSchema, req.body);
    const uniqueCompanyIds = [...new Set(body.companyIds)];

    const employee = await Employee.findOne({ _id: body.employeeId, deletedAt: null });
    if (!employee) throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'Selected employee not found');
    if (employee.status !== 'ACTIVE') throw new AppError(400, 'EMPLOYEE_INACTIVE', 'Selected employee is inactive');
    if (employee.role !== body.role) {
      throw new AppError(422, 'ROLE_MISMATCH', `Employee ${employee.fullName} belongs to ${employee.role}, not ${body.role}`);
    }

    const companies = await Company.find({ _id: { $in: uniqueCompanyIds }, deletedAt: null }).lean();
    if (companies.length !== uniqueCompanyIds.length) {
      throw new AppError(404, 'COMPANY_NOT_FOUND', 'One or more selected companies were not found');
    }

    // Section 8.7: Concurrent assignment rule — prevent accidental duplicate active assignment
    // of the same company for the same work type (Telecalling vs Marketing remain separate & allowed)
    const activeAssignmentsSameRole = await TokenAssignment.find({ active: true, role: body.role })
      .select('_id tokenId')
      .lean();
    if (activeAssignmentsSameRole.length) {
      const conflicts = await TokenAssignmentRecord.find({
        assignmentId: { $in: activeAssignmentsSameRole.map((a) => a._id) },
        companyId: { $in: uniqueCompanyIds },
        workStatus: { $ne: 'COMPLETED' },
      })
        .populate('companyId', 'dataCode name')
        .populate('tokenId', 'tokenNo')
        .lean();

      if (conflicts.length) {
        const names = conflicts
          .slice(0, 5)
          .map((c) => `${c.companyId?.name || c.companyId?.dataCode} (${c.tokenId?.tokenNo})`)
          .join(', ');
        throw new AppError(
          409,
          'CONCURRENT_ASSIGNMENT_CONFLICT',
          `Company already has an active ${body.role} assignment: ${names}`
        );
      }
    }

    const created = await withTransaction(async (session) => {
      const { tokenNo, year, month, serial } = await nextTokenNumber(new Date(), session);
      const opts = session ? { session } : {};

      const [token] = await Token.create(
        [
          {
            tokenNo,
            year,
            month,
            serial,
            assignmentName: body.assignmentName || `${body.role} Batch ${tokenNo}`,
            roleType: body.role,
            status: 'ASSIGNED',
            totalRecords: uniqueCompanyIds.length,
            completedRecords: 0,
            pendingRecords: uniqueCompanyIds.length,
            createdBy: req.user._id,
          },
        ],
        opts
      );

      const [assignment] = await TokenAssignment.create(
        [
          {
            tokenId: token._id,
            employeeId: employee._id,
            role: body.role,
            assignmentDate: new Date(),
            deadline: body.deadline ? new Date(body.deadline) : null,
            priority: body.priority,
            instructions: body.instructions,
            active: true,
            assignedBy: req.user._id,
          },
        ],
        opts
      );

      await TokenAssignmentRecord.insertMany(
        uniqueCompanyIds.map((companyId) => ({
          tokenId: token._id,
          assignmentId: assignment._id,
          companyId,
          role: body.role,
          workStatus: 'PENDING',
        })),
        opts
      );

      await TokenAssignmentHistory.create(
        [
          {
            tokenId: token._id,
            previousEmployeeId: null,
            newEmployeeId: employee._id,
            changedBy: req.user._id,
            reason: 'Initial assignment',
          },
        ],
        opts
      );

      await Company.updateMany(
        { _id: { $in: uniqueCompanyIds } },
        { $set: { assignedEmployeeId: employee._id, currentTokenId: token._id, currentStatus: 'ASSIGNED' } },
        opts
      );

      return { token, assignment };
    });

    const rolePath = body.role === ROLES.TELECALLING ? 'telecalling' : 'marketing';
    await notifyUser({
      userId: employee.userId,
      type: 'TOKEN_ASSIGNED',
      title: `New Token Assigned: ${created.token.tokenNo}`,
      message: `${uniqueCompanyIds.length} company record(s) assigned to you (${created.token.assignmentName}).`,
      link: `/erp/${rolePath}/work?token=${created.token._id}`,
      module: 'tokens',
      recordId: created.token._id,
    });

    await logActivity({
      req,
      action: 'CREATE_AND_ASSIGN',
      module: 'tokens',
      recordId: created.token._id,
      description: `Generated token ${created.token.tokenNo} with ${uniqueCompanyIds.length} records for ${employee.fullName}`,
      newValue: { tokenNo: created.token.tokenNo, employeeCode: employee.employeeCode, count: uniqueCompanyIds.length },
    });

    return ok(
      res,
      {
        ...created.token.toObject(),
        id: created.token._id,
        progress: 0,
        employee: { _id: employee._id, employeeCode: employee.employeeCode, fullName: employee.fullName, role: employee.role },
      },
      null,
      201
    );
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const token = await Token.findById(req.params.id).lean();
    if (!token) throw new AppError(404, 'NOT_FOUND', 'Token not found');

    const activeAssign = await TokenAssignment.findOne({ tokenId: token._id, active: true }).lean();
    if (activeAssign) {
      const empId = String(activeAssign.employeeId || '');
      let emp = empId
        ? await Employee.findById(empId).select('employeeCode fullName role email mobile').lean()
        : null;
      if (!emp && empId) {
        const log = await RemovedLog.findOne({ recordType: 'EMPLOYEE', recordId: empId }).lean();
        if (log) {
          emp = {
            id: empId,
            _id: empId,
            employeeCode: log.recordCode || '',
            fullName: String(log.recordTitle || 'Removed Employee').replace(/\s*\([^)]+\)\s*$/, ''),
            isRemoved: true,
          };
        }
      }
      activeAssign.employeeId = emp;
    }

    if (req.user.role !== ROLES.SUPER_ADMIN) {
      if (!activeAssign || String(activeAssign.employeeId?._id) !== String(req.employee._id)) {
        throw new AppError(404, 'NOT_FOUND', 'Token not found');
      }
    }

    const [records, history] = await Promise.all([
      activeAssign
        ? TokenAssignmentRecord.find({ assignmentId: activeAssign._id })
            .populate('companyId')
            .sort({ workStatus: 1, createdAt: 1 })
            .lean()
        : [],
      TokenAssignmentHistory.find({ tokenId: token._id })
        .populate('previousEmployeeId', 'employeeCode fullName')
        .populate('newEmployeeId', 'employeeCode fullName')
        .populate('changedBy', 'username')
        .sort({ changedAt: -1 })
        .lean(),
    ]);

    const progress = token.totalRecords > 0 ? Math.round((token.completedRecords / token.totalRecords) * 100) : 0;

    return ok(res, {
      ...token,
      id: token._id,
      progress,
      assignment: activeAssign,
      records: records.filter((r) => r.companyId && !r.companyId.deletedAt),
      history,
    });
  })
);

router.get(
  '/:id/progress',
  asyncHandler(async (req, res) => {
    const token = await recalculateTokenProgress(req.params.id);
    if (!token) throw new AppError(404, 'NOT_FOUND', 'Token not found');
    const progress = token.totalRecords > 0 ? Math.round((token.completedRecords / token.totalRecords) * 100) : 0;
    return ok(res, {
      tokenNo: token.tokenNo,
      status: token.status,
      totalRecords: token.totalRecords,
      completedRecords: token.completedRecords,
      pendingRecords: token.pendingRecords,
      progress,
    });
  })
);

router.post(
  '/:id/reassign',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const body = parseZod(
      z.object({
        newEmployeeId: z.string().min(1, 'New employee is required'),
        reason: z.string().trim().min(2, 'Reassignment reason is required'),
        deadline: z.string().optional().nullable(),
        instructions: z.string().trim().optional(),
      }),
      req.body
    );

    const token = await Token.findById(req.params.id);
    if (!token) throw new AppError(404, 'NOT_FOUND', 'Token not found');
    if (token.status === 'CANCELLED' || token.status === 'COMPLETED') {
      throw new AppError(400, 'INVALID_STATUS', `Cannot reassign a ${token.status} token`);
    }

    const oldAssign = await TokenAssignment.findOne({ tokenId: token._id, active: true }).populate('employeeId');
    if (!oldAssign) throw new AppError(404, 'ASSIGNMENT_NOT_FOUND', 'Active assignment not found');
    if (oldAssign.employeeId && String(oldAssign.employeeId._id) === String(body.newEmployeeId)) {
      throw new AppError(400, 'SAME_EMPLOYEE', 'Token is already assigned to this employee');
    }

    const newEmployee = await Employee.findOne({ _id: body.newEmployeeId, deletedAt: null, status: 'ACTIVE' });
    if (!newEmployee) throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'Target employee not found or inactive');
    if (newEmployee.role !== token.roleType) {
      throw new AppError(422, 'ROLE_MISMATCH', `Target employee must have role ${token.roleType}`);
    }

    const oldRecords = await TokenAssignmentRecord.find({ assignmentId: oldAssign._id }).lean();

    await withTransaction(async (session) => {
      const opts = session ? { session } : {};
      oldAssign.active = false;
      await oldAssign.save(opts);

      const [newAssign] = await TokenAssignment.create(
        [
          {
            tokenId: token._id,
            employeeId: newEmployee._id,
            role: token.roleType,
            assignmentDate: new Date(),
            deadline: body.deadline ? new Date(body.deadline) : oldAssign.deadline,
            priority: oldAssign.priority,
            instructions: body.instructions !== undefined ? body.instructions : oldAssign.instructions,
            active: true,
            assignedBy: req.user._id,
          },
        ],
        opts
      );

      await TokenAssignmentRecord.insertMany(
        oldRecords.map((r) => ({
          tokenId: token._id,
          assignmentId: newAssign._id,
          companyId: r.companyId,
          role: token.roleType,
          workStatus: r.workStatus,
          lastStatusCode: r.lastStatusCode,
          lastRemarkCode: r.lastRemarkCode,
          completedAt: r.completedAt,
        })),
        opts
      );

      await TokenAssignmentHistory.create(
        [
          {
            tokenId: token._id,
            previousEmployeeId: oldAssign.employeeId?._id || null,
            newEmployeeId: newEmployee._id,
            changedBy: req.user._id,
            reason: body.reason,
          },
        ],
        opts
      );

      token.status = token.completedRecords > 0 ? 'IN_PROGRESS' : 'REASSIGNED';
      await token.save(opts);

      await Company.updateMany(
        { _id: { $in: oldRecords.map((r) => r.companyId) } },
        { $set: { assignedEmployeeId: newEmployee._id } },
        opts
      );
    });

    const rolePath = token.roleType === ROLES.TELECALLING ? 'telecalling' : 'marketing';
    await Promise.all([
      oldAssign.employeeId?.userId
        ? notifyUser({
            userId: oldAssign.employeeId.userId,
            type: 'TOKEN_REASSIGNED_FROM',
            title: `Token Reassigned: ${token.tokenNo}`,
            message: `Token ${token.tokenNo} has been reassigned to ${newEmployee.fullName}. Reason: ${body.reason}`,
            link: `/erp/${rolePath}/tokens`,
            module: 'tokens',
            recordId: token._id,
          })
        : Promise.resolve(),
      notifyUser({
        userId: newEmployee.userId,
        type: 'TOKEN_REASSIGNED_TO',
        title: `Token Assigned to You: ${token.tokenNo}`,
        message: `Token ${token.tokenNo} (${token.totalRecords} records) was reassigned to you. Reason: ${body.reason}`,
        link: `/erp/${rolePath}/work?token=${token._id}`,
        module: 'tokens',
        recordId: token._id,
      }),
    ]);

    await logActivity({
      req,
      action: 'REASSIGN',
      module: 'tokens',
      recordId: token._id,
      description: `Reassigned ${token.tokenNo} from ${oldAssign.employeeId?.fullName || 'Previous Employee'} to ${newEmployee.fullName}`,
      oldValue: { employee: oldAssign.employeeId?.employeeCode || '' },
      newValue: { employee: newEmployee.employeeCode, reason: body.reason },
    });

    return ok(res, { reassigned: true, tokenNo: token.tokenNo, newEmployee: newEmployee.fullName });
  })
);

router.post(
  '/:id/cancel',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const { reason } = parseZod(z.object({ reason: z.string().trim().optional().default('Cancelled by Super Admin') }), req.body);
    const token = await Token.findById(req.params.id);
    if (!token) throw new AppError(404, 'NOT_FOUND', 'Token not found');
    token.status = 'CANCELLED';
    token.cancelledAt = new Date();
    token.cancelReason = reason;
    await token.save();

    await TokenAssignment.updateMany({ tokenId: token._id, active: true }, { $set: { active: false } });

    await logActivity({
      req,
      action: 'CANCEL',
      module: 'tokens',
      recordId: token._id,
      description: `Cancelled token ${token.tokenNo}: ${reason}`,
    });
    return ok(res, token);
  })
);

export default router;
