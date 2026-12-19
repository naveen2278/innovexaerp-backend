import mongoose from 'mongoose';
import { Router } from 'express';
import {
  Client,
  ClientFollowup,
  ClientProject,
  ClientStatusHistory,
  Company,
  Employee,
  RemovedLog,
  ROLES,
  User,
  UserSession,
} from '../models/index.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok } from '../utils/response.js';
import { logActivity } from '../utils/audit.js';

const router = Router();
router.use(requireAuth, requireCsrf, requireRole(ROLES.SUPER_ADMIN));

// 1. Get all items currently in Trash
router.get(
  '/trash',
  asyncHandler(async (_req, res) => {
    const [deletedEmployees, deletedClients, deletedCompanies] = await Promise.all([
      Employee.find({ deletedAt: { $ne: null } }).sort({ deletedAt: -1 }).lean(),
      Client.find({ deletedAt: { $ne: null } }).sort({ deletedAt: -1 }).lean(),
      Company.find({ deletedAt: { $ne: null } }).sort({ deletedAt: -1 }).lean(),
    ]);

    const empItems = await Promise.all(
      deletedEmployees.map(async (emp) => {
        const rid = String(emp._id);
        const latestLog = await RemovedLog.findOne({ recordId: rid, action: 'SOFT_DELETE' })
          .sort({ createdAt: -1 })
          .lean();

        return {
          id: rid,
          recordType: 'EMPLOYEE',
          code: emp.employeeCode,
          title: emp.fullName,
          subTitle: emp.role,
          email: emp.email,
          mobile: emp.mobile,
          deletedAt: emp.deletedAt,
          reason: latestLog?.reason || 'Moved to Trash by Super Admin',
          deletedByName: latestLog?.deletedByName || 'Super Admin',
          canRetrieve: true,
          details: emp,
        };
      })
    );

    const clientItems = await Promise.all(
      deletedClients.map(async (cli) => {
        const rid = String(cli._id);
        const isPre = ['INTERESTED', 'FOLLOWING'].includes(cli.category);
        const latestLog = await RemovedLog.findOne({ recordId: rid, action: 'SOFT_DELETE' })
          .sort({ createdAt: -1 })
          .lean();

        return {
          id: rid,
          recordType: 'CLIENT',
          code: cli.clientCode,
          title: cli.companyName,
          subTitle: `${isPre ? 'Pre-Client' : 'Client'} · ${cli.contactPerson || cli.clientName || 'Contact'} (${cli.category})`,
          email: cli.email,
          mobile: cli.phone,
          deletedAt: cli.deletedAt,
          reason: latestLog?.reason || 'Moved to Trash by Super Admin',
          deletedByName: latestLog?.deletedByName || 'Super Admin',
          canRetrieve: true,
          details: cli,
        };
      })
    );

    const companyItems = await Promise.all(
      deletedCompanies.map(async (comp) => {
        const rid = String(comp._id);
        const latestLog = await RemovedLog.findOne({ recordId: rid, action: 'SOFT_DELETE' })
          .sort({ createdAt: -1 })
          .lean();

        return {
          id: rid,
          recordType: 'COMPANY',
          code: comp.dataCode,
          title: comp.name,
          subTitle: `Data Bank · ${comp.primaryPhone || comp.email || comp.city || 'Record'}`,
          email: comp.email,
          mobile: comp.primaryPhone,
          deletedAt: comp.deletedAt,
          reason: latestLog?.reason || 'Moved to Trash by Super Admin',
          deletedByName: latestLog?.deletedByName || 'Super Admin',
          canRetrieve: true,
          details: comp,
        };
      })
    );

    const allItems = [...empItems, ...clientItems, ...companyItems].sort(
      (a, b) => new Date(b.deletedAt) - new Date(a.deletedAt)
    );

    return ok(res, allItems);
  })
);

// 2. Get history of all removed logs (with filtering and pagination)
router.get(
  '/removed-logs',
  asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
    const skip = (page - 1) * pageSize;
    const { action, recordType, search } = req.query;

    const filter = {};
    if (action) filter.action = action;
    if (recordType) filter.recordType = recordType;

    if (search && search.trim()) {
      const q = search.trim();
      filter.$or = [
        { recordCode: { $regex: q, $options: 'i' } },
        { recordTitle: { $regex: q, $options: 'i' } },
        { reason: { $regex: q, $options: 'i' } },
        { deletedByName: { $regex: q, $options: 'i' } },
      ];
    }

    const [total, rows] = await Promise.all([
      RemovedLog.countDocuments(filter),
      RemovedLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).lean(),
    ]);

    const enriched = await Promise.all(
      rows.map(async (log) => {
        let currentlyInTrash = false;
        if (!log.isPermanent && mongoose.isValidObjectId(log.recordId)) {
          if (log.recordType === 'EMPLOYEE') {
            currentlyInTrash = Boolean(await Employee.findOne({ _id: log.recordId, deletedAt: { $ne: null } }).lean());
          } else if (log.recordType === 'CLIENT') {
            currentlyInTrash = Boolean(await Client.findOne({ _id: log.recordId, deletedAt: { $ne: null } }).lean());
          } else if (log.recordType === 'COMPANY') {
            currentlyInTrash = Boolean(await Company.findOne({ _id: log.recordId, deletedAt: { $ne: null } }).lean());
          }
        }
        return {
          ...log,
          id: String(log._id),
          currentlyInTrash,
        };
      })
    );

    return ok(res, enriched, {
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize) || 1,
    });
  })
);

// 3. Restore item from Trash
router.post(
  '/trash/:recordType/:id/restore',
  asyncHandler(async (req, res) => {
    const { recordType, id } = req.params;
    const { reason } = req.body || {};

    if (!mongoose.isValidObjectId(id)) {
      throw new AppError(404, 'NOT_FOUND', 'Record not found in Trash');
    }

    if (recordType === 'EMPLOYEE') {
      const emp = await Employee.findOne({ _id: id });
      if (!emp) throw new AppError(404, 'NOT_FOUND', 'Employee not found in Trash');

      emp.deletedAt = null;
      emp.status = 'ACTIVE';
      await emp.save();

      await User.findByIdAndUpdate(emp.userId, {
        $set: { deletedAt: null, isActive: true },
      });

      await RemovedLog.updateMany({ recordId: id }, { $set: { canRetrieve: false } });

      const restoreLog = await RemovedLog.create({
        recordType: 'EMPLOYEE',
        recordId: String(emp._id),
        recordCode: emp.employeeCode,
        recordTitle: `${emp.fullName} (${emp.role})`,
        action: 'RESTORE',
        reason: reason || 'Restored from Trash back to Active list',
        deletedBy: req.user._id,
        deletedByName: req.user.username || 'Super Admin',
        snapshot: emp.toObject(),
        isPermanent: false,
        canRetrieve: false,
      });

      await logActivity({
        req,
        action: 'RESTORE',
        module: 'employees',
        recordId: String(emp._id),
        description: `Restored employee ${emp.employeeCode} (${emp.fullName}) from Trash back to active`,
      });

      return ok(res, { restored: true, id: String(emp._id), employee: emp, log: restoreLog });
    }

    if (recordType === 'CLIENT') {
      const cli = await Client.findOne({ _id: id, deletedAt: { $ne: null } });
      if (!cli) throw new AppError(404, 'NOT_FOUND', 'Client / Pre-Client not found in Trash');

      cli.deletedAt = null;
      await cli.save();

      await RemovedLog.updateMany({ recordId: id }, { $set: { canRetrieve: false } });

      const isPre = ['INTERESTED', 'FOLLOWING'].includes(cli.category);
      const restoreLog = await RemovedLog.create({
        recordType: 'CLIENT',
        recordId: String(cli._id),
        recordCode: cli.clientCode,
        recordTitle: `${cli.companyName} (${isPre ? 'Pre-Client' : 'Client'})`,
        action: 'RESTORE',
        reason: reason || `Restored ${isPre ? 'Pre-Client' : 'Client'} from Trash back to active pipeline`,
        deletedBy: req.user._id,
        deletedByName: req.user.username || 'Super Admin',
        snapshot: cli.toObject(),
        isPermanent: false,
        canRetrieve: false,
      });

      await logActivity({
        req,
        action: 'RESTORE',
        module: 'clients',
        recordId: String(cli._id),
        description: `Restored ${isPre ? 'pre-client' : 'client'} ${cli.clientCode} (${cli.companyName}) from Trash`,
      });

      return ok(res, { restored: true, id: String(cli._id), client: cli, log: restoreLog });
    }

    if (recordType === 'COMPANY') {
      const comp = await Company.findOne({ _id: id, deletedAt: { $ne: null } });
      if (!comp) throw new AppError(404, 'NOT_FOUND', 'Company not found in Trash');

      comp.deletedAt = null;
      await comp.save();

      await RemovedLog.updateMany({ recordId: id }, { $set: { canRetrieve: false } });

      const restoreLog = await RemovedLog.create({
        recordType: 'COMPANY',
        recordId: String(comp._id),
        recordCode: comp.dataCode,
        recordTitle: `${comp.name} (Data Bank)`,
        action: 'RESTORE',
        reason: reason || 'Restored company from Trash back to Data Bank',
        deletedBy: req.user._id,
        deletedByName: req.user.username || 'Super Admin',
        snapshot: comp.toObject(),
        isPermanent: false,
        canRetrieve: false,
      });

      await logActivity({
        req,
        action: 'RESTORE',
        module: 'databank',
        recordId: String(comp._id),
        description: `Restored company ${comp.dataCode} (${comp.name}) from Trash back to Data Bank`,
      });

      return ok(res, { restored: true, id: String(comp._id), company: comp, log: restoreLog });
    }

    throw new AppError(400, 'INVALID_TYPE', `Restore not supported for ${recordType}`);
  })
);

// 4. Permanently delete item from Trash
router.delete(
  '/trash/:recordType/:id/permanent',
  asyncHandler(async (req, res) => {
    const { recordType, id } = req.params;
    const { reason } = req.body || {};

    if (!mongoose.isValidObjectId(id)) {
      throw new AppError(404, 'NOT_FOUND', 'Record not found in Trash');
    }

    if (recordType === 'EMPLOYEE') {
      const emp = await Employee.findOne({ _id: id });
      if (!emp) throw new AppError(404, 'NOT_FOUND', 'Employee not found in Trash');

      const permLog = await RemovedLog.create({
        recordType: 'EMPLOYEE',
        recordId: String(emp._id),
        recordCode: emp.employeeCode,
        recordTitle: `${emp.fullName} (${emp.role})`,
        action: 'PERMANENT_DELETE',
        reason: reason || 'Permanently deleted by Super Admin from Trash',
        deletedBy: req.user._id,
        deletedByName: req.user.username || 'Super Admin',
        snapshot: emp.toObject(),
        isPermanent: true,
        canRetrieve: false,
      });

      await RemovedLog.updateMany({ recordId: id }, { $set: { canRetrieve: false, isPermanent: true } });

      await Employee.findByIdAndDelete(emp._id);
      if (emp.userId) {
        await User.findByIdAndDelete(emp.userId);
        await UserSession.deleteMany({ userId: emp.userId });
      }

      await logActivity({
        req,
        action: 'PERMANENT_DELETE',
        module: 'employees',
        recordId: String(emp._id),
        description: `Permanently deleted employee ${emp.employeeCode} (${emp.fullName}) from system`,
      });

      return ok(res, { permanentlyDeleted: true, id: String(emp._id), log: permLog });
    }

    if (recordType === 'CLIENT') {
      const cli = await Client.findOne({ _id: id });
      if (!cli) throw new AppError(404, 'NOT_FOUND', 'Client not found in Trash');

      const isPre = ['INTERESTED', 'FOLLOWING'].includes(cli.category);
      const permLog = await RemovedLog.create({
        recordType: 'CLIENT',
        recordId: String(cli._id),
        recordCode: cli.clientCode,
        recordTitle: `${cli.companyName} (${isPre ? 'Pre-Client' : 'Client'})`,
        action: 'PERMANENT_DELETE',
        reason: reason || 'Permanently deleted from Trash',
        deletedBy: req.user._id,
        deletedByName: req.user.username || 'Super Admin',
        snapshot: cli.toObject(),
        isPermanent: true,
        canRetrieve: false,
      });

      await RemovedLog.updateMany({ recordId: id }, { $set: { canRetrieve: false, isPermanent: true } });

      await Client.findByIdAndDelete(cli._id);
      await ClientProject.deleteMany({ clientId: cli._id });
      await ClientStatusHistory.deleteMany({ clientId: cli._id });
      await ClientFollowup.deleteMany({ clientId: cli._id });

      await logActivity({
        req,
        action: 'PERMANENT_DELETE',
        module: 'clients',
        recordId: String(cli._id),
        description: `Permanently deleted ${isPre ? 'pre-client' : 'client'} ${cli.clientCode} (${cli.companyName})`,
      });

      return ok(res, { permanentlyDeleted: true, id: String(cli._id), log: permLog });
    }

    if (recordType === 'COMPANY') {
      const comp = await Company.findOne({ _id: id });
      if (!comp) throw new AppError(404, 'NOT_FOUND', 'Company not found in Trash');

      const permLog = await RemovedLog.create({
        recordType: 'COMPANY',
        recordId: String(comp._id),
        recordCode: comp.dataCode,
        recordTitle: `${comp.name} (Data Bank)`,
        action: 'PERMANENT_DELETE',
        reason: reason || 'Permanently deleted company from Trash',
        deletedBy: req.user._id,
        deletedByName: req.user.username || 'Super Admin',
        snapshot: comp.toObject(),
        isPermanent: true,
        canRetrieve: false,
      });

      await RemovedLog.updateMany({ recordId: id }, { $set: { canRetrieve: false, isPermanent: true } });

      await Company.findByIdAndDelete(comp._id);

      await logActivity({
        req,
        action: 'PERMANENT_DELETE',
        module: 'databank',
        recordId: String(comp._id),
        description: `Permanently deleted company ${comp.dataCode} (${comp.name}) from system`,
      });

      return ok(res, { permanentlyDeleted: true, id: String(comp._id), log: permLog });
    }

    throw new AppError(400, 'INVALID_TYPE', `Permanent delete not supported for ${recordType}`);
  })
);

export default router;
