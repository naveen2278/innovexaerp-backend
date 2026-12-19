import { Router } from 'express';
import { z } from 'zod';
import { ActivityLog, ApplicationSetting, Employee, Notification, ROLES } from '../models/index.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { getDateRangeFilter, parsePagination } from '../utils/normalize.js';
import { logActivity } from '../utils/audit.js';

const router = Router();
router.use(requireAuth, requireCsrf);

// ---- Notifications ----
router.get(
  '/notifications',
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = { userId: req.user._id };
    if (req.query.unreadOnly === 'true') filter.isRead = false;

    const [items, total, unreadCount] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).lean(),
      Notification.countDocuments(filter),
      Notification.countDocuments({ userId: req.user._id, isRead: false }),
    ]);

    return ok(res, { items, unreadCount }, { page, pageSize, total });
  })
);

router.patch(
  '/notifications/:id/read',
  asyncHandler(async (req, res) => {
    const n = await Notification.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id },
      { $set: { isRead: true, readAt: new Date() } },
      { new: true }
    );
    if (!n) throw new AppError(404, 'NOT_FOUND', 'Notification not found');
    return ok(res, n);
  })
);

router.post(
  '/notifications/read-all',
  asyncHandler(async (req, res) => {
    await Notification.updateMany({ userId: req.user._id, isRead: false }, { $set: { isRead: true, readAt: new Date() } });
    return ok(res, { markedAll: true });
  })
);

// ---- Activity Logs / Audit Trail (Append-only) ----
router.get(
  '/activity-logs',
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip } = parsePagination(req.query);
    const filter = {};
    if (req.user.role !== ROLES.SUPER_ADMIN) {
      filter.userId = req.user._id;
    } else if (req.query.userId) {
      filter.userId = req.query.userId;
    }
    if (req.query.module) filter.module = req.query.module;
    if (req.query.action) filter.action = new RegExp(String(req.query.action).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const dateRange = getDateRangeFilter(req.query);
    if (dateRange) filter.createdAt = dateRange;

    const [items, total] = await Promise.all([
      ActivityLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).lean(),
      ActivityLog.countDocuments(filter),
    ]);
    return ok(res, items, { page, pageSize, total });
  })
);

// ---- Application Settings ----
router.get(
  '/settings',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (_req, res) => {
    const settings = await ApplicationSetting.find().sort({ key: 1 }).lean();
    return ok(res, settings);
  })
);

router.patch(
  '/settings',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const { updates } = parseZod(
      z.object({ updates: z.array(z.object({ key: z.string(), value: z.any() })) }),
      req.body
    );
    for (const u of updates) {
      await ApplicationSetting.findOneAndUpdate(
        { key: u.key },
        { $set: { value: u.value, updatedBy: req.user._id } },
        { upsert: true }
      );
    }
    await logActivity({
      req,
      action: 'UPDATE_SETTINGS',
      module: 'settings',
      description: `Updated ${updates.length} application setting(s)`,
      newValue: updates,
    });
    const all = await ApplicationSetting.find().sort({ key: 1 }).lean();
    return ok(res, all);
  })
);

// ---- Employee Self-Profile Update ----
router.patch(
  '/profile',
  asyncHandler(async (req, res) => {
    if (!req.employee) return ok(res, { username: req.user.username, role: req.user.role });
    const body = parseZod(
      z.object({
        fullName: z.string().trim().min(2).optional(),
        mobile: z.string().trim().min(7).optional(),
        alternativeMobile: z.string().trim().optional(),
        address: z.string().trim().optional(),
      }),
      req.body
    );
    const updated = await Employee.findByIdAndUpdate(req.employee._id, { $set: body }, { new: true });
    await logActivity({
      req,
      action: 'UPDATE_PROFILE',
      module: 'settings',
      recordId: req.employee._id,
      description: 'Updated personal profile details',
    });
    return ok(res, updated);
  })
);

export default router;
