import { Router } from 'express';
import { z } from 'zod';
import { Client, ClientFollowup, ClientStatusHistory, Company, ROLES, TokenAssignment, TokenAssignmentRecord } from '../models/index.js';
import { requireAuth, requireCsrf, requirePermission } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextCode } from '../utils/sequences.js';
import { computeFollowupDisplayStatus, parsePagination } from '../utils/normalize.js';
import { logActivity } from '../utils/audit.js';
import { recalculateTokenProgress } from './tokens.routes.js';

const router = Router();
router.use(requireAuth, requireCsrf);

const createFollowupSchema = z.object({
  companyId: z.string().optional().nullable(),
  clientId: z.string().optional().nullable(),
  companyName: z.string().trim().min(1, 'Company or client name is required'),
  assignedEmployeeId: z.string().optional().nullable(),
  sourceTokenId: z.string().optional().nullable(),
  contactPerson: z.string().trim().optional().default(''),
  phone: z.string().trim().optional().default(''),
  scheduledDate: z.string().min(1, 'Follow-up date is required'),
  scheduledTime: z.string().optional().default('11:00'),
  followupType: z.string().trim().optional().default('CALL'),
  previousDiscussion: z.string().trim().optional().default(''),
  nextAction: z.string().trim().optional().default(''),
  remarks: z.string().trim().optional().default(''),
});

const updateFollowupSchema = z.object({
  scheduledDate: z.string().optional(),
  scheduledTime: z.string().optional(),
  statusCode: z.enum(['SCHEDULED', 'COMPLETED', 'CANCELLED', 'RESCHEDULED']).optional(),
  nextAction: z.string().optional(),
  remarks: z.string().optional(),
  resolvePendingRecord: z.boolean().optional().default(true),
});

router.get(
  '/',
  requirePermission('followups', 'view'),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = {};
    if (req.user.role !== ROLES.SUPER_ADMIN) {
      filter.assignedEmployeeId = req.employee._id;
    } else if (req.query.employeeId) {
      filter.assignedEmployeeId = req.query.employeeId;
    }

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    const view = req.query.view || 'all';
    if (view === 'today') {
      filter.statusCode = { $in: ['SCHEDULED', 'RESCHEDULED'] };
      filter.scheduledDate = { $gte: todayStart, $lte: todayEnd };
    } else if (view === 'overdue') {
      filter.statusCode = { $in: ['SCHEDULED', 'RESCHEDULED'] };
      filter.scheduledDate = { $lt: todayStart };
    } else if (view === 'upcoming') {
      filter.statusCode = { $in: ['SCHEDULED', 'RESCHEDULED'] };
      filter.scheduledDate = { $gt: todayEnd };
    } else if (view === 'completed') {
      filter.statusCode = 'COMPLETED';
    }

    const baseScope = req.user.role !== ROLES.SUPER_ADMIN ? { assignedEmployeeId: req.employee._id } : {};

    const [rows, total, todayCount, overdueCount, upcomingCount, completedCount] = await Promise.all([
      ClientFollowup.find(filter)
        .populate('assignedEmployeeId', 'employeeCode fullName role')
        .populate('sourceTokenId', 'tokenNo')
        .populate('companyId', 'dataCode name primaryPhone')
        .populate('clientId', 'clientCode companyName category')
        .sort({ scheduledDate: 1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      ClientFollowup.countDocuments(filter),
      ClientFollowup.countDocuments({ ...baseScope, statusCode: { $in: ['SCHEDULED', 'RESCHEDULED'] }, scheduledDate: { $gte: todayStart, $lte: todayEnd } }),
      ClientFollowup.countDocuments({ ...baseScope, statusCode: { $in: ['SCHEDULED', 'RESCHEDULED'] }, scheduledDate: { $lt: todayStart } }),
      ClientFollowup.countDocuments({ ...baseScope, statusCode: { $in: ['SCHEDULED', 'RESCHEDULED'] }, scheduledDate: { $gt: todayEnd } }),
      ClientFollowup.countDocuments({ ...baseScope, statusCode: 'COMPLETED' }),
    ]);

    return ok(
      res,
      {
        items: rows.map((r) => ({ ...r, id: r._id, displayStatus: computeFollowupDisplayStatus(r) })),
        counts: { today: todayCount, overdue: overdueCount, upcoming: upcomingCount, completed: completedCount },
      },
      { page, pageSize, total }
    );
  })
);

router.post(
  '/',
  requirePermission('followups', 'create'),
  asyncHandler(async (req, res) => {
    const body = parseZod(createFollowupSchema, req.body);
    const followupCode = await nextCode('FU', 4);
    const assignedEmployeeId =
      req.user.role === ROLES.SUPER_ADMIN ? body.assignedEmployeeId || null : req.employee._id;

    // Automatically ensure Pre-Client exists and link clientId
    let targetClientId = body.clientId;
    if (!targetClientId) {
      let existingClient = null;
      if (body.companyId) {
        existingClient = await Client.findOne({ sourceCompanyId: body.companyId, deletedAt: null });
      }
      if (!existingClient && body.companyName) {
        existingClient = await Client.findOne({ companyName: body.companyName, deletedAt: null });
      }
      if (existingClient) {
        targetClientId = existingClient._id;
        if (existingClient.category !== 'CONFIRMED' && existingClient.category !== 'CONVERTED') {
          existingClient.category = 'FOLLOWING';
          await existingClient.save();
        }
      } else {
        const clientCode = await nextCode('CLI', 4);
        const newClient = await Client.create({
          clientCode,
          clientName: body.contactPerson || body.companyName,
          companyName: body.companyName,
          contactPerson: body.contactPerson,
          phone: body.phone,
          category: 'FOLLOWING',
          statusCode: 'FOLLOWING',
          assignedEmployeeId,
          sourceCompanyId: body.companyId || null,
          sourceTokenId: body.sourceTokenId || null,
          remarks: body.remarks || body.nextAction || 'Created from scheduled follow-up',
        });
        targetClientId = newClient._id;
      }
    } else {
      const existingClient = await Client.findOne({ _id: targetClientId, deletedAt: null });
      if (existingClient && existingClient.category !== 'CONFIRMED' && existingClient.category !== 'CONVERTED') {
        existingClient.category = 'FOLLOWING';
        await existingClient.save();
      }
    }

    const fu = await ClientFollowup.create({
      ...body,
      clientId: targetClientId,
      followupCode,
      assignedEmployeeId,
      scheduledDate: new Date(body.scheduledDate),
      sourceType: req.user.role === ROLES.TELECALLING ? 'TELECALLING' : req.user.role === ROLES.MARKETING ? 'MARKETING' : 'MANUAL',
      createdBy: req.user._id,
    });

    await logActivity({
      req,
      action: 'CREATE',
      module: 'followups',
      recordId: fu._id,
      description: `Scheduled follow-up ${fu.followupCode} for ${fu.companyName}`,
    });

    return ok(res, { ...fu.toObject(), displayStatus: computeFollowupDisplayStatus(fu) }, null, 201);
  })
);

router.patch(
  '/:id',
  requirePermission('followups', 'edit'),
  asyncHandler(async (req, res) => {
    const fu = await ClientFollowup.findById(req.params.id);
    if (!fu) throw new AppError(404, 'NOT_FOUND', 'Follow-up not found');
    if (req.user.role !== ROLES.SUPER_ADMIN && String(fu.assignedEmployeeId) !== String(req.employee._id)) {
      throw new AppError(403, 'FORBIDDEN', 'You can only update your own follow-ups');
    }

    const body = parseZod(updateFollowupSchema, req.body);
    const prevStatus = fu.statusCode;

    if (body.scheduledDate) fu.scheduledDate = new Date(body.scheduledDate);
    if (body.scheduledTime !== undefined) fu.scheduledTime = body.scheduledTime;
    if (body.nextAction !== undefined) fu.nextAction = body.nextAction;
    if (body.remarks !== undefined) fu.remarks = body.remarks;
    if (body.statusCode) {
      fu.statusCode = body.statusCode;
      if (body.statusCode === 'COMPLETED') fu.completedAt = new Date();
    }
    await fu.save();

    // If completing a rescheduled telecalling follow-up, mark the pending token record resolved
    if (body.statusCode === 'COMPLETED' && body.resolvePendingRecord && fu.sourceTokenId && fu.companyId) {
      const assign = await TokenAssignment.findOne({ tokenId: fu.sourceTokenId, active: true }).lean();
      if (assign) {
        const rec = await TokenAssignmentRecord.findOne({ assignmentId: assign._id, companyId: fu.companyId });
        if (rec && rec.workStatus !== 'COMPLETED') {
          rec.workStatus = 'COMPLETED';
          rec.completedAt = new Date();
          await rec.save();
          await recalculateTokenProgress(fu.sourceTokenId);
        }
      }
      await Company.findByIdAndUpdate(fu.companyId, { $set: { currentStatus: 'COMPLETED' } });
    }

    await logActivity({
      req,
      action: 'UPDATE',
      module: 'followups',
      recordId: fu._id,
      description: `Updated follow-up ${fu.followupCode} (${prevStatus} -> ${fu.statusCode})`,
      oldValue: { statusCode: prevStatus },
      newValue: body,
    });

    return ok(res, { ...fu.toObject(), displayStatus: computeFollowupDisplayStatus(fu) });
  })
);

export default router;
