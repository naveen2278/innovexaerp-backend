import { Router } from 'express';
import { z } from 'zod';
import {
  Client,
  ClientFollowup,
  ClientProject,
  ClientStatusHistory,
  Company,
  Employee,
  MarketingActivity,
  Reference,
  RemovedLog,
  ROLES,
  TelecallingActivity,
  Token,
} from '../models/index.js';
import { requireAuth, requireCsrf, requirePermission } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { nextCode } from '../utils/sequences.js';
import { computeFollowupDisplayStatus, parsePagination } from '../utils/normalize.js';
import { logActivity, notifySuperAdmins } from '../utils/audit.js';

const router = Router();
router.use(requireAuth, requireCsrf);

function assertClientAccess(req, client) {
  if (req.user.role !== ROLES.SUPER_ADMIN && String(client.assignedEmployeeId) !== String(req.employee._id)) {
    throw new AppError(403, 'FORBIDDEN', 'You can only modify your own assigned clients');
  }
}

const clientSchema = z.object({
  clientName: z.string().trim().min(2, 'Client name is required'),
  companyName: z.string().trim().min(2, 'Company name is required'),
  contactPerson: z.string().trim().optional().default(''),
  phone: z.string().trim().optional().default(''),
  whatsapp: z.string().trim().optional().default(''),
  email: z.string().trim().optional().default(''),
  website: z.string().trim().optional().default(''),
  industry: z.string().trim().optional().default(''),
  projectType: z.string().trim().optional().default(''),
  projectRequirements: z.string().trim().optional().default(''),
  projectScope: z.string().trim().optional().default(''),
  estimatedBudget: z.string().trim().optional().default(''),
  expectedTimeline: z.string().trim().optional().default(''),
  category: z.enum(['INTERESTED', 'FOLLOWING', 'CONFIRMED', 'CONVERTED', 'CLOSED']).optional().default('INTERESTED'),
  assignedEmployeeId: z.string().optional().nullable(),
  remarks: z.string().trim().optional().default(''),
});

const projectScopeSchema = z.object({
  projectTitle: z.string().trim().min(2, 'Project title is required'),
  category: z.string().trim().optional().default(''),
  description: z.string().trim().optional().default(''),
  requiredFeatures: z.array(z.string()).optional().default([]),
  technologyPreferences: z.string().trim().optional().default(''),
  expectedBudget: z.string().trim().optional().default(''),
  expectedDeliveryDate: z.string().optional().nullable(),
  scopeStatus: z
    .enum(['NOT_REQUESTED', 'REQUESTED', 'AWAITING_CLIENT', 'RECEIVED', 'UNDER_REVIEW', 'FINALIZED'])
    .optional()
    .default('REQUESTED'),
  notes: z.string().trim().optional().default(''),
});

export async function enrichClients(clientsList) {
  if (!clientsList || clientsList.length === 0) return [];

  const empIds = [...new Set(clientsList.map((c) => c.assignedEmployeeId).filter(Boolean))];
  const compIds = [...new Set(clientsList.map((c) => c.sourceCompanyId).filter(Boolean))];
  const tokenIds = [...new Set(clientsList.map((c) => c.sourceTokenId).filter(Boolean))];
  const clientIds = clientsList.map((c) => c._id || c.id).filter(Boolean);

  const [employees, companies, tokens, followups] = await Promise.all([
    empIds.length
      ? Employee.find({ _id: { $in: empIds } })
          .select('fullName employeeCode role email mobile')
          .lean()
      : [],
    compIds.length
      ? Company.find({ _id: { $in: compIds } })
          .select('dataCode name address primaryPhone whatsappNumber email website industry')
          .lean()
      : [],
    tokenIds.length
      ? Token.find({ _id: { $in: tokenIds } })
          .select('tokenNo status')
          .lean()
      : [],
    clientIds.length
      ? ClientFollowup.find({ clientId: { $in: clientIds } })
          .sort({ scheduledDate: -1, createdAt: -1 })
          .lean()
      : [],
  ]);

  const empMap = new Map((employees || []).map((e) => [String(e._id), e]));
  const compMap = new Map((companies || []).map((c) => [String(c._id), c]));
  const tokenMap = new Map((tokens || []).map((t) => [String(t._id), t]));

  // Group followups by clientId
  const fuByClient = new Map();
  for (const fu of followups || []) {
    const key = String(fu.clientId);
    if (!fuByClient.has(key)) fuByClient.set(key, []);
    fuByClient.get(key).push({
      ...fu,
      id: fu._id,
      displayStatus: computeFollowupDisplayStatus(fu),
    });
  }

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  return clientsList.map((c) => {
    const cid = String(c._id || c.id);
    const clientFus = fuByClient.get(cid) || [];

    // Prioritize active follow-ups (SCHEDULED / RESCHEDULED), earliest scheduled date first
    const activeFus = clientFus.filter(
      (f) => f.statusCode === 'SCHEDULED' || f.statusCode === 'RESCHEDULED'
    );
    activeFus.sort((a, b) => new Date(a.scheduledDate) - new Date(b.scheduledDate));
    const latestFollowup = activeFus[0] || clientFus[0] || null;

    let followupComputedCategory = 'NOT_SCHEDULED';
    if (latestFollowup) {
      if (latestFollowup.statusCode === 'COMPLETED') {
        followupComputedCategory = 'COMPLETED';
      } else {
        const sched = new Date(latestFollowup.scheduledDate);
        if (sched < todayStart) {
          followupComputedCategory = 'OVERDUE';
        } else if (sched >= todayStart && sched <= todayEnd) {
          followupComputedCategory = 'DUE_TODAY';
        } else {
          followupComputedCategory = 'UPCOMING';
        }
      }
    }

    const emp = c.assignedEmployeeId ? empMap.get(String(c.assignedEmployeeId)) : null;
    const comp = c.sourceCompanyId ? compMap.get(String(c.sourceCompanyId)) : null;
    const tok = c.sourceTokenId ? tokenMap.get(String(c.sourceTokenId)) : null;

    return {
      ...c,
      id: c._id || c.id,
      assignedEmployeeId: emp
        ? {
            _id: emp._id,
            id: emp._id,
            fullName: emp.fullName,
            employeeCode: emp.employeeCode,
            role: emp.role,
            mobile: emp.mobile,
            email: emp.email,
          }
        : c.assignedEmployeeId
        ? { id: c.assignedEmployeeId, fullName: 'Assigned' }
        : null,
      sourceCompanyId: comp
        ? {
            _id: comp._id,
            id: comp._id,
            dataCode: comp.dataCode,
            name: comp.name,
            address: comp.address,
            primaryPhone: comp.primaryPhone,
            whatsappNumber: comp.whatsappNumber,
            email: comp.email,
            website: comp.website,
            industry: comp.industry,
          }
        : null,
      sourceTokenId: tok
        ? {
            _id: tok._id,
            id: tok._id,
            tokenNo: tok.tokenNo,
            status: tok.status,
          }
        : null,
      latestFollowup,
      followupCategory: followupComputedCategory,
      followupsHistory: clientFus,
    };
  });
}

router.get(
  '/',
  requirePermission('clients', 'view'),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = { deletedAt: null };
    if (req.user.role !== ROLES.SUPER_ADMIN) {
      filter.assignedEmployeeId = req.employee._id;
    } else if (req.query.employeeId) {
      filter.assignedEmployeeId = req.query.employeeId;
    }

    const isPreClient = req.query.clientType === 'pre-client';
    if (isPreClient) {
      filter.category = { $in: ['INTERESTED', 'FOLLOWING'] };
    } else if (req.query.clientType === 'client') {
      filter.category = { $in: ['CONFIRMED', 'CONVERTED', 'CLOSED'] };
    }
    if (req.query.category) filter.category = req.query.category;
    if (req.query.search) {
      const rx = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { clientCode: rx },
        { clientName: rx },
        { companyName: rx },
        { email: rx },
        { phone: rx },
      ];
    }

    if (isPreClient) {
      // Load all candidate pre-clients matching filters
      const allPreClients = await Client.find(filter).sort({ updatedAt: -1 }).lean();
      const enrichedAll = await enrichClients(allPreClients);

      // Compute follow-up counts across all pre-clients in scope
      let countToday = 0;
      let countUpcoming = 0;
      let countOverdue = 0;
      let countCompleted = 0;
      let countNotScheduled = 0;

      for (const item of enrichedAll) {
        if (item.followupCategory === 'DUE_TODAY') countToday++;
        else if (item.followupCategory === 'UPCOMING') countUpcoming++;
        else if (item.followupCategory === 'OVERDUE') countOverdue++;
        else if (item.followupCategory === 'COMPLETED') countCompleted++;
        else countNotScheduled++;
      }

      // Filter by followupView / tab if provided
      const followupView = req.query.followupView || req.query.view || 'all';
      let filtered = enrichedAll;
      if (followupView === 'today') {
        filtered = enrichedAll.filter((i) => i.followupCategory === 'DUE_TODAY');
      } else if (followupView === 'upcoming') {
        filtered = enrichedAll.filter((i) => i.followupCategory === 'UPCOMING');
      } else if (followupView === 'overdue') {
        filtered = enrichedAll.filter((i) => i.followupCategory === 'OVERDUE');
      } else if (followupView === 'completed') {
        filtered = enrichedAll.filter((i) => i.followupCategory === 'COMPLETED');
      } else if (followupView === 'not_scheduled') {
        filtered = enrichedAll.filter((i) => i.followupCategory === 'NOT_SCHEDULED');
      }

      const total = filtered.length;
      const paginatedItems = filtered.slice(skip, skip + pageSize);

      const countsAgg = await Client.aggregate([
        {
          $match: {
            deletedAt: null,
            ...(req.user.role !== ROLES.SUPER_ADMIN
              ? { assignedEmployeeId: req.employee._id }
              : {}),
          },
        },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ]);
      const pipelineCounts = Object.fromEntries(countsAgg.map((c) => [c._id, c.count]));
      pipelineCounts.preClients = enrichedAll.length;
      pipelineCounts.clients =
        (pipelineCounts.CONFIRMED || 0) +
        (pipelineCounts.CONVERTED || 0) +
        (pipelineCounts.CLOSED || 0);
      pipelineCounts.today = countToday;
      pipelineCounts.upcoming = countUpcoming;
      pipelineCounts.overdue = countOverdue;
      pipelineCounts.completed = countCompleted;
      pipelineCounts.notScheduled = countNotScheduled;

      return ok(
        res,
        { items: paginatedItems, pipelineCounts },
        { page, pageSize, total }
      );
    }

    // Standard client listing
    const [rows, total, countsAgg] = await Promise.all([
      Client.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(pageSize).lean(),
      Client.countDocuments(filter),
      Client.aggregate([
        {
          $match: {
            deletedAt: null,
            ...(req.user.role !== ROLES.SUPER_ADMIN
              ? { assignedEmployeeId: req.employee._id }
              : {}),
          },
        },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ]),
    ]);

    const enrichedRows = await enrichClients(rows);
    const pipelineCounts = Object.fromEntries(countsAgg.map((c) => [c._id, c.count]));
    pipelineCounts.preClients = (pipelineCounts.INTERESTED || 0) + (pipelineCounts.FOLLOWING || 0);
    pipelineCounts.clients =
      (pipelineCounts.CONFIRMED || 0) +
      (pipelineCounts.CONVERTED || 0) +
      (pipelineCounts.CLOSED || 0);

    return ok(
      res,
      { items: enrichedRows, pipelineCounts },
      { page, pageSize, total }
    );
  })
);

router.post(
  '/',
  requirePermission('clients', 'create'),
  asyncHandler(async (req, res) => {
    const body = parseZod(clientSchema, req.body);
    const clientCode = await nextCode('CLI', 4);
    const assignedEmployeeId =
      req.user.role === ROLES.SUPER_ADMIN ? body.assignedEmployeeId || null : req.employee._id;

    const client = await Client.create({
      ...body,
      clientCode,
      statusCode: body.category,
      assignedEmployeeId,
    });

    await ClientStatusHistory.create({
      clientId: client._id,
      previousStatus: '',
      newStatus: client.category,
      changedBy: req.user._id,
      remarks: 'Client created manually',
    });

    await logActivity({
      req,
      action: 'CREATE',
      module: 'clients',
      recordId: client._id,
      description: `Created client ${client.clientCode} (${client.companyName})`,
      newValue: { clientCode: client.clientCode, category: client.category },
    });

    return ok(res, client, null, 201);
  })
);

router.get(
  '/:id',
  requirePermission('clients', 'view'),
  asyncHandler(async (req, res) => {
    const client = await Client.findOne({ _id: req.params.id, deletedAt: null })
      .populate('assignedEmployeeId', 'employeeCode fullName role email mobile')
      .populate('sourceTokenId', 'tokenNo status')
      .populate('sourceCompanyId')
      .lean();
    if (!client) throw new AppError(404, 'NOT_FOUND', 'Client not found');
    if (req.user.role !== ROLES.SUPER_ADMIN && String(client.assignedEmployeeId?._id) !== String(req.employee._id)) {
      throw new AppError(404, 'NOT_FOUND', 'Client not found');
    }

    const compId = client.sourceCompanyId?._id;
    const [projects, statusHistory, followups, calls, marketing, references] = await Promise.all([
      ClientProject.find({ clientId: client._id }).sort({ createdAt: -1 }).lean(),
      ClientStatusHistory.find({ clientId: client._id }).populate('changedBy', 'username role').sort({ createdAt: -1 }).lean(),
      ClientFollowup.find({ $or: [{ clientId: client._id }, ...(compId ? [{ companyId: compId }] : [])] })
        .populate('assignedEmployeeId', 'employeeCode fullName')
        .sort({ scheduledDate: -1 })
        .lean(),
      compId
        ? TelecallingActivity.find({ companyId: compId }).populate('employeeId', 'employeeCode fullName').sort({ createdAt: -1 }).lean()
        : [],
      compId
        ? MarketingActivity.find({ companyId: compId }).populate('employeeId', 'employeeCode fullName').sort({ createdAt: -1 }).lean()
        : [],
      compId
        ? Reference.find({ sourceCompanyId: compId }).populate('sourceEmployeeId', 'employeeCode fullName').sort({ createdAt: -1 }).lean()
        : [],
    ]);

    return ok(res, {
      ...client,
      id: client._id,
      projects,
      statusHistory,
      followups: followups.map((f) => ({ ...f, displayStatus: computeFollowupDisplayStatus(f) })),
      telecallingHistory: calls,
      marketingHistory: marketing,
      references,
    });
  })
);

router.patch(
  '/:id',
  requirePermission('clients', 'edit'),
  asyncHandler(async (req, res) => {
    const client = await Client.findOne({ _id: req.params.id, deletedAt: null });
    if (!client) throw new AppError(404, 'NOT_FOUND', 'Client not found');
    assertClientAccess(req, client);

    const body = parseZod(clientSchema.partial(), req.body);
    const prevCategory = client.category;
    Object.assign(client, body);
    if (body.category) client.statusCode = body.category;
    await client.save();

    if (body.category && body.category !== prevCategory) {
      await ClientStatusHistory.create({
        clientId: client._id,
        previousStatus: prevCategory,
        newStatus: body.category,
        changedBy: req.user._id,
        remarks: body.remarks || `Status changed from ${prevCategory} to ${body.category}`,
      });
    }

    if (req.user.role !== ROLES.SUPER_ADMIN && (body.projectRequirements || body.projectScope)) {
      await notifySuperAdmins({
        type: 'CLIENT_SCOPE_UPDATED',
        title: `Project Requirements Updated: ${client.companyName}`,
        message: `${req.employee.fullName} updated requirements for ${client.companyName} (${client.clientCode}).`,
        link: `/erp/super-admin/clients?id=${client._id}`,
        module: 'clients',
        recordId: client._id,
      });
    }

    await logActivity({
      req,
      action: body.category === 'CONVERTED' && prevCategory !== 'CONVERTED' ? 'CONVERT' : 'UPDATE',
      module: 'clients',
      recordId: client._id,
      description: `Updated client ${client.clientCode} (${prevCategory} -> ${client.category})`,
      oldValue: { category: prevCategory },
      newValue: body,
    });

    return ok(res, client);
  })
);

router.post(
  '/:id/projects',
  requirePermission('clients', 'edit'),
  asyncHandler(async (req, res) => {
    const client = await Client.findOne({ _id: req.params.id, deletedAt: null });
    if (!client) throw new AppError(404, 'NOT_FOUND', 'Client not found');
    assertClientAccess(req, client);
    const body = parseZod(projectScopeSchema, req.body);

    const project = await ClientProject.create({
      ...body,
      clientId: client._id,
      expectedDeliveryDate: body.expectedDeliveryDate ? new Date(body.expectedDeliveryDate) : null,
      updatedBy: req.user._id,
    });

    if (req.user.role !== ROLES.SUPER_ADMIN) {
      await notifySuperAdmins({
        type: 'PROJECT_SCOPE_ADDED',
        title: `Project Scope Added: ${client.companyName}`,
        message: `${req.employee.fullName} added project scope "${project.projectTitle}".`,
        link: `/erp/super-admin/clients?id=${client._id}`,
        module: 'clients',
        recordId: client._id,
      });
    }

    await logActivity({
      req,
      action: 'CREATE_SCOPE',
      module: 'clients',
      recordId: project._id,
      description: `Added project scope "${project.projectTitle}" to client ${client.clientCode}`,
    });

    return ok(res, project, null, 201);
  })
);

router.patch(
  '/:id/projects/:projectId',
  requirePermission('clients', 'edit'),
  asyncHandler(async (req, res) => {
    const client = await Client.findOne({ _id: req.params.id, deletedAt: null });
    if (!client) throw new AppError(404, 'NOT_FOUND', 'Client not found');
    assertClientAccess(req, client);

    const project = await ClientProject.findOne({ _id: req.params.projectId, clientId: req.params.id });
    if (!project) throw new AppError(404, 'NOT_FOUND', 'Project scope not found');
    const body = parseZod(projectScopeSchema.partial(), req.body);

    Object.assign(project, {
      ...body,
      ...(body.expectedDeliveryDate !== undefined && {
        expectedDeliveryDate: body.expectedDeliveryDate ? new Date(body.expectedDeliveryDate) : null,
      }),
      updatedBy: req.user._id,
    });
    await project.save();

    await logActivity({
      req,
      action: 'UPDATE_SCOPE',
      module: 'clients',
      recordId: project._id,
      description: `Updated project scope "${project.projectTitle}" (${project.scopeStatus})`,
    });

    return ok(res, project);
  })
);

router.post(
  '/:id/followups',
  requirePermission('clients', 'edit'),
  asyncHandler(async (req, res) => {
    const client = await Client.findOne({ _id: req.params.id, deletedAt: null });
    if (!client) throw new AppError(404, 'NOT_FOUND', 'Client not found');
    assertClientAccess(req, client);

    const schema = z.object({
      scheduledDate: z.string().min(1, 'Follow-up date is required'),
      scheduledTime: z.string().optional().default('11:00'),
      followupType: z.string().optional().default('CALL'),
      nextAction: z.string().trim().optional().default('Follow-up call'),
      remarks: z.string().trim().optional().default(''),
      contactPerson: z.string().optional().default(''),
      phone: z.string().optional().default(''),
    });
    const body = parseZod(schema, req.body);

    const followupCode = await nextCode('FU', 4);
    const assignedEmployeeId =
      client.assignedEmployeeId ||
      (req.user.role === ROLES.SUPER_ADMIN ? null : req.employee._id);

    const fu = await ClientFollowup.create({
      followupCode,
      clientId: client._id,
      companyId: client.sourceCompanyId || null,
      companyName: client.companyName,
      contactPerson: body.contactPerson || client.contactPerson || client.clientName,
      phone: body.phone || client.phone,
      scheduledDate: new Date(body.scheduledDate),
      scheduledTime: body.scheduledTime || '11:00',
      followupType: body.followupType || 'CALL',
      nextAction: body.nextAction || 'Follow-up call',
      statusCode: 'SCHEDULED',
      remarks: body.remarks || '',
      assignedEmployeeId,
      sourceTokenId: client.sourceTokenId || null,
      sourceType:
        req.user.role === ROLES.TELECALLING
          ? 'TELECALLING'
          : req.user.role === ROLES.MARKETING
          ? 'MARKETING'
          : 'MANUAL',
      createdBy: req.user._id,
    });

    if (client.category === 'INTERESTED') {
      const prev = client.category;
      client.category = 'FOLLOWING';
      client.statusCode = 'FOLLOWING';
      await client.save();
      await ClientStatusHistory.create({
        clientId: client._id,
        previousStatus: prev,
        newStatus: 'FOLLOWING',
        changedBy: req.user._id,
        remarks: `Follow-up ${fu.followupCode} scheduled for ${body.scheduledDate}`,
      });
    }

    await logActivity({
      req,
      action: 'CREATE',
      module: 'followups',
      recordId: fu._id,
      description: `Scheduled follow-up ${fu.followupCode} for pre-client ${client.clientCode} (${client.companyName})`,
    });

    return ok(
      res,
      { ...fu.toObject(), displayStatus: computeFollowupDisplayStatus(fu) },
      null,
      201
    );
  })
);

router.patch(
  '/:id/followups/:followupId',
  requirePermission('clients', 'edit'),
  asyncHandler(async (req, res) => {
    const client = await Client.findOne({ _id: req.params.id, deletedAt: null });
    if (!client) throw new AppError(404, 'NOT_FOUND', 'Client not found');
    assertClientAccess(req, client);

    const fu = await ClientFollowup.findOne({
      _id: req.params.followupId,
      $or: [{ clientId: client._id }, ...(client.sourceCompanyId ? [{ companyId: client.sourceCompanyId }] : [])],
    });
    if (!fu) throw new AppError(404, 'NOT_FOUND', 'Follow-up not found');

    const schema = z.object({
      scheduledDate: z.string().optional(),
      scheduledTime: z.string().optional(),
      statusCode: z.enum(['SCHEDULED', 'COMPLETED', 'CANCELLED', 'RESCHEDULED']).optional(),
      nextAction: z.string().optional(),
      remarks: z.string().optional(),
    });
    const body = parseZod(schema, req.body);

    if (body.scheduledDate) fu.scheduledDate = new Date(body.scheduledDate);
    if (body.scheduledTime) fu.scheduledTime = body.scheduledTime;
    if (body.nextAction !== undefined) fu.nextAction = body.nextAction;
    if (body.remarks !== undefined) fu.remarks = body.remarks;
    if (body.statusCode) {
      fu.statusCode = body.statusCode;
      if (body.statusCode === 'COMPLETED') fu.completedAt = new Date();
    }
    await fu.save();

    await logActivity({
      req,
      action: 'UPDATE',
      module: 'followups',
      recordId: fu._id,
      description: `Updated follow-up ${fu.followupCode} for ${client.companyName} (${fu.statusCode})`,
    });

    return ok(res, { ...fu.toObject(), displayStatus: computeFollowupDisplayStatus(fu) });
  })
);

router.post(
  '/:id/convert',
  requirePermission('clients', 'edit'),
  asyncHandler(async (req, res) => {
    const client = await Client.findOne({ _id: req.params.id, deletedAt: null });
    if (!client) throw new AppError(404, 'NOT_FOUND', 'Client not found');
    assertClientAccess(req, client);

    const prevCategory = client.category;
    client.category = 'CONFIRMED';
    client.statusCode = 'CONFIRMED';
    await client.save();

    await ClientStatusHistory.create({
      clientId: client._id,
      previousStatus: prevCategory,
      newStatus: 'CONFIRMED',
      changedBy: req.user._id,
      remarks: 'Promoted from Pre-Client to Confirmed Client',
    });

    await logActivity({
      req,
      action: 'CONVERT',
      module: 'clients',
      recordId: client._id,
      description: `Converted Pre-Client ${client.clientCode} (${client.companyName}) to Confirmed Client`,
      oldValue: { category: prevCategory },
      newValue: { category: 'CONFIRMED' },
    });

    await notifySuperAdmins({
      type: 'CLIENT_CONVERTED',
      title: `Pre-Client Converted: ${client.companyName}`,
      message: `${client.companyName} (${client.clientCode}) was converted to a Confirmed Client.`,
      link: `/erp/super-admin/clients?id=${client._id}`,
      module: 'clients',
      recordId: client._id,
    });

    return ok(res, client);
  })
);

router.delete(
  '/:id',
  requirePermission('clients', 'delete'),
  asyncHandler(async (req, res) => {
    const client = await Client.findOne({ _id: req.params.id, deletedAt: null });
    if (!client) throw new AppError(404, 'NOT_FOUND', 'Client not found');
    assertClientAccess(req, client);

    const reason = (req.body?.reason || req.query?.reason || 'Moved to Trash').trim();
    const deletedByName = req.employee?.fullName || req.user.username || 'Super Admin';
    const isPreClient = ['INTERESTED', 'FOLLOWING'].includes(client.category);
    const itemKind = isPreClient ? 'Pre-Client' : 'Client';

    client.deletedAt = new Date();
    await client.save();

    await RemovedLog.create({
      recordType: 'CLIENT',
      recordId: String(client._id),
      recordCode: client.clientCode,
      recordTitle: `${client.companyName} (${itemKind})`,
      action: 'SOFT_DELETE',
      reason,
      deletedBy: req.user._id,
      deletedByName,
      isPermanent: false,
      canRetrieve: true,
      snapshot: client.toObject(),
    });

    await logActivity({
      req,
      action: 'DELETE',
      module: 'clients',
      recordId: client.id || client._id,
      description: `Moved ${itemKind} ${client.clientCode} (${client.companyName}) to Trash. Reason: ${reason}`,
      oldValue: { clientCode: client.clientCode, companyName: client.companyName, category: client.category },
    });

    return ok(res, { message: `${itemKind} moved to Trash successfully`, id: client.id || client._id });
  })
);

export default router;
