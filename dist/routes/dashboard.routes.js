import mongoose from 'mongoose';
import { Router } from 'express';
import {
  ActivityLog,
  Client,
  ClientFollowup,
  Company,
  Employee,
  MarketingActivity,
  Reference,
  ROLES,
  TelecallingActivity,
  Token,
  TokenAssignment,
} from '../models/index.js';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { asyncHandler, ok } from '../utils/response.js';
import { getDateRangeFilter } from '../utils/normalize.js';

const router = Router();
router.use(requireAuth);

router.get(
  '/super-admin',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const dateRange = getDateRangeFilter(req.query);
    const createdAtFilter = dateRange ? { createdAt: dateRange } : {};
    const empId = req.query.employeeId || null;
    const empObjId = empId && mongoose.isValidObjectId(empId) ? new mongoose.Types.ObjectId(empId) : empId;
    const roleFilter = [ROLES.TELECALLING, ROLES.MARKETING, ROLES.DATA_ENTRY].includes(req.query.role) ? req.query.role : null;

    // Optional employee/role scoping for filtered dashboard metrics
    let scopedTokenIds = null;
    if (empId || roleFilter) {
      const aFilter = { active: true, ...(empId ? { employeeId: empId } : {}), ...(roleFilter ? { role: roleFilter } : {}) };
      const assigns = await TokenAssignment.find(aFilter).select('tokenId').lean();
      scopedTokenIds = assigns.map((a) => a.tokenId);
    }

    const tokenBase = {
      ...createdAtFilter,
      ...(roleFilter ? { roleType: roleFilter } : {}),
      ...(scopedTokenIds ? { _id: { $in: scopedTokenIds } } : {}),
    };
    const compBase = {
      deletedAt: null,
      ...createdAtFilter,
      ...(empId ? { assignedEmployeeId: empId } : {}),
    };
    const clientBase = {
      deletedAt: null,
      ...createdAtFilter,
      ...(empId ? { assignedEmployeeId: empId } : {}),
    };
    const callBase = {
      ...createdAtFilter,
      ...(empId ? { employeeId: empId } : {}),
    };
    const mktBase = {
      ...createdAtFilter,
      ...(empId ? { employeeId: empId } : {}),
    };
    const refBase = {
      ...createdAtFilter,
      ...(empId ? { sourceEmployeeId: empId } : {}),
    };

    // 16 Super Admin Dashboard Cards (Section 5.1) — every value from live MongoDB queries
    const [
      totalEmployees,
      activeEmployees,
      telecallingEmployees,
      marketingEmployees,
      dataEntryEmployees,
      totalDataBankRecords,
      totalTokensGenerated,
      assignedTokens,
      pendingTokens,
      inProgressTokens,
      completedTokens,
      interestedClients,
      followUpClients,
      confirmedClients,
      totalReferences,
      totalCallsCompleted,
      totalMarketingActivities,
    ] = await Promise.all([
      Employee.countDocuments({ deletedAt: null, ...(roleFilter ? { role: roleFilter } : {}) }),
      Employee.countDocuments({ deletedAt: null, status: 'ACTIVE', ...(roleFilter ? { role: roleFilter } : {}) }),
      Employee.countDocuments({ deletedAt: null, status: 'ACTIVE', role: ROLES.TELECALLING }),
      Employee.countDocuments({ deletedAt: null, status: 'ACTIVE', role: ROLES.MARKETING }),
      Employee.countDocuments({ deletedAt: null, status: 'ACTIVE', role: ROLES.DATA_ENTRY }),
      Company.countDocuments(compBase),
      Token.countDocuments(tokenBase),
      Token.countDocuments({ ...tokenBase, status: { $in: ['ASSIGNED', 'REASSIGNED'] } }),
      Token.countDocuments({ ...tokenBase, status: { $in: ['PENDING', 'ASSIGNED', 'GENERATED'] } }),
      Token.countDocuments({ ...tokenBase, status: 'IN_PROGRESS' }),
      Token.countDocuments({ ...tokenBase, status: 'COMPLETED' }),
      Client.countDocuments({ ...clientBase, category: 'INTERESTED' }),
      Client.countDocuments({ ...clientBase, category: 'FOLLOWING' }),
      Client.countDocuments({ ...clientBase, category: 'CONFIRMED' }),
      Reference.countDocuments(refBase),
      TelecallingActivity.countDocuments({ ...callBase, isCompleted: true }),
      MarketingActivity.countDocuments(mktBase),
    ]);

    // Charts (Section 5.2)
    // 1. Daily data collection (last 14 days or date range)
    const fourteenDaysAgo = new Date();
    fourteenDaysAgo.setDate(fourteenDaysAgo.getDate() - 13);
    fourteenDaysAgo.setHours(0, 0, 0, 0);

    const [
      dailyCollection,
      sourceBreakdown,
      tokenStats,
      telecallingResults,
      marketingResults,
      clientConversion,
      followupStatusAgg,
      employeePerformanceRaw,
      recentLogs,
    ] = await Promise.all([
      Company.aggregate([
        { $match: { deletedAt: null, createdAt: dateRange || { $gte: fourteenDaysAgo } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Company.aggregate([
        { $match: compBase },
        { $group: { _id: '$dataSource', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Token.aggregate([
        { $match: tokenBase },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      TelecallingActivity.aggregate([
        { $match: callBase },
        { $group: { _id: '$remarkCode', count: { $sum: 1 } } },
      ]),
      MarketingActivity.aggregate([
        { $match: mktBase },
        { $group: { _id: '$statusCode', count: { $sum: 1 } } },
      ]),
      Client.aggregate([
        { $match: clientBase },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ]),
      ClientFollowup.aggregate([
        { $match: { ...createdAtFilter, ...(empObjId ? { assignedEmployeeId: empObjId } : {}) } },
        { $group: { _id: '$statusCode', count: { $sum: 1 } } },
      ]),
      TokenAssignment.find({ active: true, ...(roleFilter ? { role: roleFilter } : {}), ...(empId ? { employeeId: empId } : {}) })
        .populate('employeeId', 'employeeCode fullName role departmentCode')
        .populate('tokenId', 'tokenNo totalRecords completedRecords pendingRecords status')
        .lean(),
      ActivityLog.find(createdAtFilter).sort({ createdAt: -1 }).limit(15).lean(),
    ]);

    // Aggregate employee-wise & department-wise performance
    const empPerfMap = {};
    const deptPerfMap = {};
    for (const a of employeePerformanceRaw) {
      if (!a.employeeId || !a.tokenId || a.tokenId.status === 'CANCELLED') continue;
      const eid = String(a.employeeId._id);
      if (!empPerfMap[eid]) {
        empPerfMap[eid] = {
          employeeId: eid,
          employeeCode: a.employeeId.employeeCode,
          name: a.employeeId.fullName,
          role: a.employeeId.role,
          department: a.employeeId.departmentCode || a.employeeId.role,
          tokens: 0,
          assigned: 0,
          completed: 0,
          pending: 0,
        };
      }
      empPerfMap[eid].tokens += 1;
      empPerfMap[eid].assigned += a.tokenId.totalRecords || 0;
      empPerfMap[eid].completed += a.tokenId.completedRecords || 0;
      empPerfMap[eid].pending += a.tokenId.pendingRecords || 0;

      const dept = empPerfMap[eid].department;
      if (!deptPerfMap[dept]) deptPerfMap[dept] = { department: dept, assigned: 0, completed: 0, pending: 0 };
      deptPerfMap[dept].assigned += a.tokenId.totalRecords || 0;
      deptPerfMap[dept].completed += a.tokenId.completedRecords || 0;
      deptPerfMap[dept].pending += a.tokenId.pendingRecords || 0;
    }

    const employeePerformance = Object.values(empPerfMap).map((e) => ({
      ...e,
      progress: e.assigned > 0 ? Math.round((e.completed / e.assigned) * 100) : 0,
    }));

    return ok(res, {
      cards: {
        totalEmployees,
        activeEmployees,
        telecallingEmployees,
        marketingEmployees,
        totalDataBankRecords,
        totalTokensGenerated,
        assignedTokens,
        pendingTokens,
        inProgressTokens,
        completedTokens,
        interestedClients,
        followUpClients,
        confirmedClients,
        totalReferences,
        totalCallsCompleted,
        totalMarketingActivities,
      },
      roleSummary: {
        telecallingEmployees,
        marketingEmployees,
        dataEntryEmployees,
      },
      charts: {
        dailyCollection: dailyCollection.map((d) => ({ date: d._id, count: d.count })),
        sourceBreakdown: sourceBreakdown.map((s) => ({ source: s._id || 'OTHER', count: s.count })),
        employeePerformance,
        departmentPerformance: Object.values(deptPerfMap),
        tokenStats: tokenStats.map((t) => ({ status: t._id, count: t.count })),
        telecallingResults: telecallingResults.map((r) => ({ outcome: r._id, count: r.count })),
        marketingResults: marketingResults.map((m) => ({ status: m._id, count: m.count })),
        clientConversion: clientConversion.map((c) => ({ stage: c._id, count: c.count })),
        followupStatus: followupStatusAgg.map((f) => ({ status: f._id, count: f.count })),
      },
      recentActivity: recentLogs,
    });
  })
);

export default router;
