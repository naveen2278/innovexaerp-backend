import { Router } from 'express';
import { z } from 'zod';
import {
  CallStatusHistory,
  Client,
  ClientFollowup,
  ClientStatusHistory,
  Company,
  Reference,
  ROLES,
  TelecallingActivity,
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

const router = Router();
router.use(requireAuth, requireCsrf);

export async function upsertClientFromCompany({
  company,
  employeeId,
  tokenId,
  category = 'INTERESTED',
  projectType = '',
  projectRequirements = '',
  remarks = '',
  changedBy,
}) {
  let client = await Client.findOne({ sourceCompanyId: company._id, deletedAt: null });
  const isNew = !client;
  const prevStatus = client?.category || '';

  if (!client) {
    const clientCode = await nextCode('CLI', 4);
    client = await Client.create({
      clientCode,
      clientName: company.contactPerson || company.name,
      companyName: company.name,
      contactPerson: company.contactPerson,
      phone: company.primaryPhone,
      whatsapp: company.whatsappNumber,
      email: company.email,
      website: company.website,
      industry: company.industry,
      projectType,
      projectRequirements,
      category,
      statusCode: category,
      assignedEmployeeId: employeeId,
      sourceTokenId: tokenId,
      sourceCompanyId: company._id,
      remarks,
    });
  } else {
    if (category && client.category !== 'CONVERTED') {
      client.category = category;
      client.statusCode = category;
    }
    if (projectType) client.projectType = projectType;
    if (projectRequirements) client.projectRequirements = projectRequirements;
    if (remarks) client.remarks = remarks;
    if (employeeId) client.assignedEmployeeId = employeeId;
    await client.save();
  }

  if (isNew || prevStatus !== client.category) {
    await ClientStatusHistory.create({
      clientId: client._id,
      previousStatus: prevStatus,
      newStatus: client.category,
      changedBy,
      remarks: remarks || (isNew ? 'Auto-created from employee confirmation' : 'Status updated'),
    });
  }
  return { client, isNew };
}

router.get(
  '/dashboard',
  requireRole(ROLES.TELECALLING, ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const empId = req.user.role === ROLES.TELECALLING ? req.employee._id : req.query.employeeId;
    const assignFilter = { active: true, role: ROLES.TELECALLING, ...(empId ? { employeeId: empId } : {}) };
    const assignments = await TokenAssignment.find(assignFilter).populate('tokenId').lean();
    const activeTokens = assignments.filter((a) => a.tokenId && a.tokenId.status !== 'CANCELLED');
    const assignmentIds = activeTokens.map((a) => a._id);

    const actFilter = empId ? { employeeId: empId } : {};
    const clientFilter = { deletedAt: null, ...(empId ? { assignedEmployeeId: empId } : {}) };
    const fuFilter = empId ? { assignedEmployeeId: empId } : {};
    const refFilter = empId ? { sourceEmployeeId: empId } : {};

    const [
      totalAssignedCompanies,
      completedRecords,
      pendingRecords,
      completedCalls,
      confirmedCount,
      notRequiredCount,
      rescheduledCount,
      referencesCount,
      interestedClients,
      followupsCount,
      recentCalls,
    ] = await Promise.all([
      TokenAssignmentRecord.countDocuments({ assignmentId: { $in: assignmentIds } }),
      TokenAssignmentRecord.countDocuments({ assignmentId: { $in: assignmentIds }, workStatus: 'COMPLETED' }),
      TokenAssignmentRecord.countDocuments({ assignmentId: { $in: assignmentIds }, workStatus: { $ne: 'COMPLETED' } }),
      TelecallingActivity.countDocuments({ ...actFilter, isCompleted: true }),
      TelecallingActivity.countDocuments({ ...actFilter, remarkCode: 'CONFIRM' }),
      TelecallingActivity.countDocuments({ ...actFilter, remarkCode: 'NOT_REQUIRED' }),
      TelecallingActivity.countDocuments({ ...actFilter, remarkCode: 'RESCHEDULE' }),
      Reference.countDocuments(refFilter),
      Client.countDocuments({ ...clientFilter, category: { $in: ['INTERESTED', 'FOLLOWING', 'CONFIRMED'] } }),
      ClientFollowup.countDocuments({ ...fuFilter, statusCode: { $in: ['SCHEDULED', 'RESCHEDULED'] } }),
      TelecallingActivity.find(actFilter)
        .populate('companyId', 'dataCode name primaryPhone')
        .populate('tokenId', 'tokenNo')
        .sort({ createdAt: -1 })
        .limit(10)
        .lean(),
    ]);

    return ok(res, {
      cards: {
        totalAssignedTokens: activeTokens.length,
        totalAssignedCompanies,
        completedCalls: completedCalls || completedRecords,
        pendingCalls: pendingRecords,
        confirmed: confirmedCount,
        notRequired: notRequiredCount,
        rescheduled: rescheduledCount,
        references: referencesCount,
        interestedClients,
        followups: followupsCount,
      },
      tokens: activeTokens.map((a) => ({
        ...a.tokenId,
        deadline: a.deadline,
        priority: a.priority,
        progress:
          a.tokenId.totalRecords > 0
            ? Math.round((a.tokenId.completedRecords / a.tokenId.totalRecords) * 100)
            : 0,
      })),
      recentCalls,
    });
  })
);

router.get(
  '/assigned-work',
  requireRole(ROLES.TELECALLING),
  asyncHandler(async (req, res) => {
    const assignments = await TokenAssignment.find({
      employeeId: req.employee._id,
      role: ROLES.TELECALLING,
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

const telecallingActivitySchema = z.object({
  tokenId: z.string().min(1),
  companyId: z.string().min(1),
  statusCode: z.string().min(1, 'Calling status is required'),
  remarkCode: z.string().optional().default(''),
  remarksText: z.string().optional().default(''),
  contactUpdate: z
    .object({
      contactPerson: z.string().trim().optional(),
      designation: z.string().trim().optional(),
      whatsappNumber: z.string().trim().optional(),
      email: z.string().trim().optional(),
      secondaryPhone: z.string().trim().optional(),
    })
    .optional(),
  // Outcome-specific payloads
  notRequiredReason: z.string().optional().default(''),
  confirmDetails: z
    .object({
      confirmationDate: z.string().optional(),
      contactPerson: z.string().optional(),
      details: z.string().optional(),
      projectInterest: z.string().optional(),
      clientType: z.enum(['INTERESTED', 'FOLLOWING']).optional().default('INTERESTED'),
      additionalRemarks: z.string().optional(),
    })
    .optional(),
  rescheduleDetails: z
    .object({
      contactPerson: z.string().optional(),
      phone: z.string().optional(),
      rescheduleDate: z.string().min(1, 'Reschedule date is required'),
      rescheduleTime: z.string().optional().default('11:00'),
      reason: z.string().optional().default(''),
      remarks: z.string().optional().default(''),
    })
    .optional(),
  references: z
    .array(
      z.object({
        referencePersonName: z.string().trim().min(1, 'Reference name is required'),
        phone: z.string().trim().min(7, 'Reference phone is required'),
        alternativePhone: z.string().optional().default(''),
        companyName: z.string().optional().default(''),
        email: z.string().optional().default(''),
        relationship: z.string().optional().default(''),
        remarks: z.string().optional().default(''),
      })
    )
    .optional(),
});

router.post(
  '/activities',
  requireRole(ROLES.TELECALLING),
  asyncHandler(async (req, res) => {
    const body = parseZod(telecallingActivitySchema, req.body);

    // Record-level authorization: verify active token belongs to this Telecalling employee and contains this company
    const activeAssign = await TokenAssignment.findOne({
      tokenId: body.tokenId,
      employeeId: req.employee._id,
      role: ROLES.TELECALLING,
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

    const prevStatus = record.lastStatusCode || company.currentStatus || 'NEW';
    const effectiveRemark =
      body.remarkCode ||
      (['NO_ANSWER', 'BUSY', 'SWITCHED_OFF', 'FOLLOWUP_SCHEDULED'].includes(body.statusCode)
        ? 'RETRY_LATER'
        : body.statusCode === 'INVALID_NUMBER'
        ? 'INVALID_NUMBER'
        : '');
    if (!effectiveRemark) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Please choose a Remark outcome');
    }

    // Apply any newly captured contact fields from the call
    const cu = body.contactUpdate || {};
    if (cu.contactPerson !== undefined && cu.contactPerson !== '') company.contactPerson = cu.contactPerson;
    if (cu.designation !== undefined && cu.designation !== '') company.designation = cu.designation;
    if (cu.whatsappNumber !== undefined && cu.whatsappNumber !== '') company.whatsappNumber = cu.whatsappNumber;
    if (cu.email !== undefined && cu.email !== '') company.email = cu.email.toLowerCase();
    if (cu.secondaryPhone !== undefined && cu.secondaryPhone !== '') company.secondaryPhone = cu.secondaryPhone;
    if (effectiveRemark === 'CONFIRM' && body.confirmDetails?.contactPerson) {
      company.contactPerson = body.confirmDetails.contactPerson;
    }

    const stayPending = effectiveRemark === 'RESCHEDULE' || effectiveRemark === 'RETRY_LATER';
    const isCompleted = !stayPending; // Rescheduled & Retry Later records stay Pending until resolved

    const details = {
      notRequiredReason: body.notRequiredReason,
      confirmDetails: body.confirmDetails,
      rescheduleDetails: body.rescheduleDetails,
      referencesCount: body.references?.length || 0,
      contactUpdate: body.contactUpdate,
    };

    const activity = await TelecallingActivity.create({
      tokenId: body.tokenId,
      companyId: company._id,
      employeeId: req.employee._id,
      statusCode: body.statusCode,
      remarkCode: effectiveRemark,
      details,
      remarksText:
        body.remarksText ||
        body.notRequiredReason ||
        body.confirmDetails?.additionalRemarks ||
        body.rescheduleDetails?.reason ||
        '',
      isCompleted,
    });

    await CallStatusHistory.create({
      activityId: activity._id,
      tokenId: body.tokenId,
      companyId: company._id,
      employeeId: req.employee._id,
      previousStatus: prevStatus,
      newStatus: body.statusCode,
      remarkCode: effectiveRemark,
      remarks: activity.remarksText,
    });

    // Update assignment record status (Reschedule / Retry Later keeps workStatus PENDING)
    record.lastStatusCode = body.statusCode;
    record.lastRemarkCode = effectiveRemark;
    if (isCompleted) {
      record.workStatus = 'COMPLETED';
      record.completedAt = new Date();
    } else {
      record.workStatus = 'PENDING';
    }
    await record.save();

    company.currentStatus =
      effectiveRemark === 'RETRY_LATER'
        ? body.statusCode
        : effectiveRemark === 'INVALID_NUMBER'
        ? 'NOT_REQUIRED'
        : effectiveRemark;
    if (activity.remarksText) company.remarks = activity.remarksText;
    await company.save();

    let createdClient = null;
    let createdFollowup = null;
    let createdReferences = [];

    if (effectiveRemark === 'CONFIRM') {
      const cd = body.confirmDetails || {};
      const { client } = await upsertClientFromCompany({
        company,
        employeeId: req.employee._id,
        tokenId: body.tokenId,
        category: cd.clientType || 'INTERESTED',
        projectType: cd.projectInterest || '',
        projectRequirements: cd.details || '',
        remarks: cd.additionalRemarks || body.remarksText || '',
        changedBy: req.user._id,
      });
      createdClient = client;

      await notifySuperAdmins({
        type: 'INTERESTED_CLIENT',
        title: `New ${client.category} Client: ${company.name}`,
        message: `${req.employee.fullName} confirmed ${company.name} (${client.clientCode}).`,
        link: `/erp/super-admin/clients?id=${client._id}`,
        module: 'clients',
        recordId: client._id,
      });
    }

    if (effectiveRemark === 'RESCHEDULE') {
      const rd = body.rescheduleDetails;
      if (!rd?.rescheduleDate) {
        throw new AppError(422, 'RESCHEDULE_DATE_REQUIRED', 'Reschedule date is required');
      }

      // Automatically ensure Pre-Client exists with stage FOLLOWING
      const { client } = await upsertClientFromCompany({
        company,
        employeeId: req.employee._id,
        tokenId: body.tokenId,
        category: 'FOLLOWING',
        projectType: '',
        projectRequirements: rd.reason || 'Follow-up callback requested',
        remarks: rd.remarks || body.remarksText || '',
        changedBy: req.user._id,
      });
      createdClient = client;

      const followupCode = await nextCode('FU', 4);
      createdFollowup = await ClientFollowup.create({
        followupCode,
        companyId: company._id,
        clientId: client._id,
        companyName: company.name,
        assignedEmployeeId: req.employee._id,
        sourceTokenId: body.tokenId,
        sourceType: 'TELECALLING',
        contactPerson: rd.contactPerson || company.contactPerson,
        phone: rd.phone || company.primaryPhone,
        scheduledDate: new Date(rd.rescheduleDate),
        scheduledTime: rd.rescheduleTime || '11:00',
        followupType: 'CALL',
        previousDiscussion: rd.reason || '',
        nextAction: 'Follow-up telecalling call',
        statusCode: 'SCHEDULED',
        remarks: rd.remarks || body.remarksText || '',
        createdBy: req.user._id,
      });
    }

    if (effectiveRemark === 'REFERENCES' && body.references?.length) {
      for (const ref of body.references) {
        const referenceCode = await nextCode('REF', 4);
        const doc = await Reference.create({
          referenceCode,
          referencePersonName: ref.referencePersonName,
          companyName: ref.companyName,
          phone: ref.phone,
          alternativePhone: ref.alternativePhone,
          email: ref.email,
          relationship: ref.relationship,
          sourceCompanyId: company._id,
          sourceEmployeeId: req.employee._id,
          sourceTokenId: body.tokenId,
          statusCode: 'NEW',
          remarks: ref.remarks,
        });
        createdReferences.push(doc);
      }

      await notifySuperAdmins({
        type: 'NEW_REFERENCE',
        title: `${createdReferences.length} New Reference(s) Submitted`,
        message: `${req.employee.fullName} added ${createdReferences.length} reference(s) from ${company.name}.`,
        link: `/erp/super-admin/references`,
        module: 'references',
        recordId: createdReferences[0]._id,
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
      action: `TELECALLING_${effectiveRemark}`,
      module: 'telecalling',
      recordId: activity._id,
      description: `Telecalling update on ${company.name}: ${body.statusCode} / ${effectiveRemark}`,
      oldValue: { status: prevStatus },
      newValue: { status: body.statusCode, remark: effectiveRemark },
    });

    return ok(
      res,
      {
        activity,
        record,
        token: updatedToken,
        client: createdClient,
        followup: createdFollowup,
        references: createdReferences,
      },
      null,
      201
    );
  })
);

router.get(
  '/history',
  requireRole(ROLES.TELECALLING, ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = {};
    if (req.user.role === ROLES.TELECALLING) {
      filter.employeeId = req.employee._id;
    } else if (req.query.employeeId) {
      filter.employeeId = req.query.employeeId;
    }
    if (req.query.companyId) filter.companyId = req.query.companyId;
    if (req.query.tokenId) filter.tokenId = req.query.tokenId;
    if (req.query.remarkCode) filter.remarkCode = req.query.remarkCode;

    const [rows, total] = await Promise.all([
      TelecallingActivity.find(filter)
        .populate('companyId', 'dataCode name contactPerson primaryPhone')
        .populate('tokenId', 'tokenNo')
        .populate('employeeId', 'employeeCode fullName')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      TelecallingActivity.countDocuments(filter),
    ]);

    return ok(res, rows, { page, pageSize, total });
  })
);

export default router;
