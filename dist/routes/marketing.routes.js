import { Router } from 'express';
import { z } from 'zod';
import {
  Client,
  ClientFollowup,
  Company,
  MarketingActivity,
  ROLES,
  Token,
  TokenAssignment,
  TokenAssignmentRecord,
} from '../models/index.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextCode } from '../utils/sequences.js';
import { parsePagination } from '../utils/normalize.js';
import { logActivity, notifySuperAdmins } from '../utils/audit.js';
import { recalculateTokenProgress } from './tokens.routes.js';
import { upsertClientFromCompany } from './telecalling.routes.js';

const router = Router();
router.use(requireAuth, requireCsrf);

router.get(
  '/dashboard',
  requireRole(ROLES.MARKETING, ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const empId = req.user.role === ROLES.MARKETING ? req.employee._id : req.query.employeeId;
    const assignFilter = { active: true, role: ROLES.MARKETING, ...(empId ? { employeeId: empId } : {}) };
    const assignments = await TokenAssignment.find(assignFilter).populate('tokenId').lean();
    const activeTokens = assignments.filter((a) => a.tokenId && a.tokenId.status !== 'CANCELLED');
    const assignmentIds = activeTokens.map((a) => a._id);

    const actFilter = empId ? { employeeId: empId } : {};
    const clientFilter = { deletedAt: null, ...(empId ? { assignedEmployeeId: empId } : {}) };
    const fuFilter = empId ? { assignedEmployeeId: empId } : {};

    const [
      assignedCompanies,
      pendingActivities,
      contactedDistinct,
      interestedCount,
      meetingsScheduled,
      proposalsRequested,
      convertedClients,
      followupsCount,
      pipelineAgg,
      recentActivities,
    ] = await Promise.all([
      TokenAssignmentRecord.countDocuments({ assignmentId: { $in: assignmentIds } }),
      TokenAssignmentRecord.countDocuments({ assignmentId: { $in: assignmentIds }, workStatus: { $ne: 'COMPLETED' } }),
      MarketingActivity.distinct('companyId', actFilter),
      MarketingActivity.countDocuments({ ...actFilter, statusCode: 'INTERESTED' }),
      MarketingActivity.countDocuments({ ...actFilter, statusCode: 'MEETING_SCHEDULED' }),
      MarketingActivity.countDocuments({ ...actFilter, statusCode: 'PROPOSAL_REQUESTED' }),
      Client.countDocuments({ ...clientFilter, category: 'CONVERTED' }),
      ClientFollowup.countDocuments({ ...fuFilter, statusCode: { $in: ['SCHEDULED', 'RESCHEDULED'] } }),
      MarketingActivity.aggregate([
        { $match: actFilter },
        { $group: { _id: '$statusCode', count: { $sum: 1 } } },
      ]),
      MarketingActivity.find(actFilter)
        .populate('companyId', 'dataCode name contactPerson email')
        .populate('tokenId', 'tokenNo')
        .sort({ createdAt: -1 })
        .limit(10)
        .lean(),
    ]);

    return ok(res, {
      cards: {
        assignedTokens: activeTokens.length,
        assignedCompanies,
        contactedCompanies: contactedDistinct.length,
        pendingActivities,
        interestedCompanies: interestedCount,
        followups: followupsCount,
        meetingsScheduled,
        proposalsRequested,
        convertedClients,
      },
      pipeline: Object.fromEntries(pipelineAgg.map((p) => [p._id, p.count])),
      tokens: activeTokens.map((a) => ({
        ...a.tokenId,
        deadline: a.deadline,
        priority: a.priority,
        progress:
          a.tokenId.totalRecords > 0
            ? Math.round((a.tokenId.completedRecords / a.tokenId.totalRecords) * 100)
            : 0,
      })),
      recentActivities,
    });
  })
);

router.get(
  '/assigned-work',
  requireRole(ROLES.MARKETING),
  asyncHandler(async (req, res) => {
    const assignments = await TokenAssignment.find({
      employeeId: req.employee._id,
      role: ROLES.MARKETING,
      active: true,
    })
      .populate('tokenId')
      .sort({ createdAt: -1 })
      .lean();

    const active = assignments.filter((a) => a.tokenId && a.tokenId.status !== 'CANCELLED');
    const selectedTokenId = req.query.tokenId || active[0]?.tokenId?._id;
    const selectedAssign = active.find((a) => String(a.tokenId._id) === String(selectedTokenId));

    let records = [];
    if (selectedAssign) {
      records = await TokenAssignmentRecord.find({ assignmentId: selectedAssign._id })
        .populate('companyId')
        .sort({ workStatus: 1, createdAt: 1 })
        .lean();
      records = records.filter((r) => r.companyId && !r.companyId.deletedAt);
    }

    return ok(res, {
      tokens: active.map((a) => ({
        ...a.tokenId,
        assignmentId: a._id,
        deadline: a.deadline,
        priority: a.priority,
        instructions: a.instructions,
        progress:
          a.tokenId.totalRecords > 0
            ? Math.round((a.tokenId.completedRecords / a.tokenId.totalRecords) * 100)
            : 0,
      })),
      selectedToken: selectedAssign
        ? {
            ...selectedAssign.tokenId,
            assignmentId: selectedAssign._id,
            deadline: selectedAssign.deadline,
            priority: selectedAssign.priority,
            instructions: selectedAssign.instructions,
          }
        : null,
      records,
    });
  })
);

const marketingActivitySchema = z.object({
  tokenId: z.string().min(1),
  companyId: z.string().min(1),
  activityType: z.string().trim().optional().default('OUTREACH'),
  contactMethod: z.string().trim().optional().default('EMAIL'),
  activityDate: z.string().optional(),
  contactPerson: z.string().trim().optional().default(''),
  discussionSummary: z.string().trim().optional().default(''),
  statusCode: z.string().min(1, 'Marketing status is required'),
  nextFollowupDate: z.string().optional().nullable(),
  nextFollowupTime: z.string().optional().default('11:00'),
  remarks: z.string().trim().optional().default(''),
  projectInterest: z.string().trim().optional().default(''),
  contactUpdate: z
    .object({
      designation: z.string().trim().optional(),
      whatsappNumber: z.string().trim().optional(),
      email: z.string().trim().optional(),
      secondaryPhone: z.string().trim().optional(),
    })
    .optional(),
});

router.post(
  '/activities',
  requireRole(ROLES.MARKETING),
  asyncHandler(async (req, res) => {
    const body = parseZod(marketingActivitySchema, req.body);

    const activeAssign = await TokenAssignment.findOne({
      tokenId: body.tokenId,
      employeeId: req.employee._id,
      role: ROLES.MARKETING,
      active: true,
    });
    if (!activeAssign) {
      throw new AppError(403, 'FORBIDDEN', 'This token is not actively assigned to you');
    }

    const record = await TokenAssignmentRecord.findOne({
      assignmentId: activeAssign._id,
      companyId: body.companyId,
    });
    if (!record) {
      throw new AppError(403, 'FORBIDDEN', 'This company is not part of your assigned token');
    }

    const company = await Company.findOne({ _id: body.companyId, deletedAt: null });
    if (!company) throw new AppError(404, 'NOT_FOUND', 'Company not found');

    const prevStatus = record.lastStatusCode || 'NOT_STARTED';

    const activity = await MarketingActivity.create({
      tokenId: body.tokenId,
      companyId: company._id,
      employeeId: req.employee._id,
      activityType: body.activityType,
      contactMethod: body.contactMethod,
      activityDate: body.activityDate ? new Date(body.activityDate) : new Date(),
      contactPerson: body.contactPerson || company.contactPerson,
      discussionSummary: body.discussionSummary,
      previousStatus: prevStatus,
      statusCode: body.statusCode,
      nextFollowupDate: body.nextFollowupDate ? new Date(body.nextFollowupDate) : null,
      remarks: body.remarks,
    });

    const isDone = ['COMPLETED', 'NOT_INTERESTED'].includes(body.statusCode);
    record.lastStatusCode = body.statusCode;
    record.workStatus = isDone ? 'COMPLETED' : 'IN_PROGRESS';
    if (isDone) record.completedAt = new Date();
    await record.save();

    const cu = body.contactUpdate || {};
    if (body.contactPerson) company.contactPerson = body.contactPerson;
    if (cu.designation) company.designation = cu.designation;
    if (cu.whatsappNumber) company.whatsappNumber = cu.whatsappNumber;
    if (cu.email) company.email = cu.email.toLowerCase();
    if (cu.secondaryPhone) company.secondaryPhone = cu.secondaryPhone;

    company.currentStatus = body.statusCode;
    if (body.remarks) company.remarks = body.remarks;
    await company.save();

    let createdClient = null;
    if (['INTERESTED', 'MEETING_SCHEDULED', 'PROPOSAL_REQUESTED', 'COMPLETED'].includes(body.statusCode)) {
      const cat =
        body.statusCode === 'PROPOSAL_REQUESTED' || body.statusCode === 'MEETING_SCHEDULED'
          ? 'FOLLOWING'
          : 'INTERESTED';
      const { client } = await upsertClientFromCompany({
        company,
        employeeId: req.employee._id,
        tokenId: body.tokenId,
        category: cat,
        projectType: body.projectInterest || '',
        projectRequirements: body.discussionSummary || '',
        remarks: body.remarks || '',
        changedBy: req.user._id,
      });
      createdClient = client;

      await notifySuperAdmins({
        type: 'INTERESTED_CLIENT',
        title: `Marketing Lead ${body.statusCode}: ${company.name}`,
        message: `${req.employee.fullName} updated ${company.name} to ${body.statusCode} (${client.clientCode}).`,
        link: `/erp/super-admin/clients?id=${client._id}`,
        module: 'clients',
        recordId: client._id,
      });
    }

    let createdFollowup = null;
    if (body.nextFollowupDate) {
      if (!createdClient) {
        const { client } = await upsertClientFromCompany({
          company,
          employeeId: req.employee._id,
          tokenId: body.tokenId,
          category: 'FOLLOWING',
          projectType: '',
          projectRequirements: body.discussionSummary || 'Marketing follow-up scheduled',
          remarks: body.remarks || '',
          changedBy: req.user._id,
        });
        createdClient = client;
      }
      const followupCode = await nextCode('FU', 4);
      createdFollowup = await ClientFollowup.create({
        followupCode,
        companyId: company._id,
        clientId: createdClient?._id || null,
        companyName: company.name,
        assignedEmployeeId: req.employee._id,
        sourceTokenId: body.tokenId,
        sourceType: 'MARKETING',
        contactPerson: body.contactPerson || company.contactPerson,
        phone: company.primaryPhone || company.whatsappNumber,
        scheduledDate: new Date(body.nextFollowupDate),
        scheduledTime: body.nextFollowupTime || '11:00',
        followupType: body.contactMethod || 'EMAIL',
        previousDiscussion: body.discussionSummary,
        nextAction: `Marketing follow-up (${body.statusCode})`,
        statusCode: 'SCHEDULED',
        remarks: body.remarks,
        createdBy: req.user._id,
      });
    }

    const prevToken = await Token.findById(body.tokenId).lean();
    const updatedToken = await recalculateTokenProgress(body.tokenId);
    if (prevToken?.status !== 'COMPLETED' && updatedToken?.status === 'COMPLETED') {
      await notifySuperAdmins({
        type: 'TOKEN_COMPLETED',
        title: `Token Completed: ${updatedToken.tokenNo}`,
        message: `${req.employee.fullName} completed all ${updatedToken.totalRecords} records in ${updatedToken.tokenNo}.`,
        link: `/erp/super-admin/tokens`,
        module: 'tokens',
        recordId: updatedToken._id,
      });
    }

    await logActivity({
      req,
      action: `MARKETING_${body.statusCode}`,
      module: 'marketing',
      recordId: activity._id,
      description: `Marketing activity on ${company.name}: ${body.contactMethod} -> ${body.statusCode}`,
      oldValue: { status: prevStatus },
      newValue: { status: body.statusCode, method: body.contactMethod },
    });

    return ok(
      res,
      { activity, record, token: updatedToken, client: createdClient, followup: createdFollowup },
      null,
      201
    );
  })
);

router.get(
  '/history',
  requireRole(ROLES.MARKETING, ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = {};
    if (req.user.role === ROLES.MARKETING) {
      filter.employeeId = req.employee._id;
    } else if (req.query.employeeId) {
      filter.employeeId = req.query.employeeId;
    }
    if (req.query.companyId) filter.companyId = req.query.companyId;
    if (req.query.tokenId) filter.tokenId = req.query.tokenId;
    if (req.query.statusCode) filter.statusCode = req.query.statusCode;

    const [rows, total] = await Promise.all([
      MarketingActivity.find(filter)
        .populate('companyId', 'dataCode name contactPerson primaryPhone email')
        .populate('tokenId', 'tokenNo')
        .populate('employeeId', 'employeeCode fullName')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      MarketingActivity.countDocuments(filter),
    ]);

    return ok(res, rows, { page, pageSize, total });
  })
);

export default router;
