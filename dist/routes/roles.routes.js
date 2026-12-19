import { Router } from 'express';
import { z } from 'zod';
import { Employee, Permission, Role, RolePermission, ROLES, User } from '../models/index.js';
import { requireAuth, requireCsrf, requireRole } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok, parseZod } from '../utils/response.js';
import { logActivity } from '../utils/audit.js';

const router = Router();
router.use(requireAuth, requireCsrf);

router.get(
  '/roles',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (_req, res) => {
    const roles = await Role.find().sort({ code: 1 }).lean();
    const userCounts = await User.aggregate([
      { $match: { deletedAt: null } },
      { $group: { _id: '$role', total: { $sum: 1 }, active: { $sum: { $cond: ['$isActive', 1, 0] } } } },
    ]);
    const countMap = Object.fromEntries(userCounts.map((c) => [c._id, c]));
    const data = roles.map((r) => ({
      ...r,
      id: r._id,
      totalUsers: countMap[r.code]?.total || 0,
      activeUsers: countMap[r.code]?.active || 0,
    }));
    return ok(res, data);
  })
);

router.get(
  '/permissions',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (_req, res) => {
    const [roles, permissions, rolePerms] = await Promise.all([
      Role.find().lean(),
      Permission.find().sort({ module: 1, action: 1 }).lean(),
      RolePermission.find().lean(),
    ]);
    return ok(res, { roles, permissions, rolePermissions: rolePerms });
  })
);

router.patch(
  '/roles/:id/permissions',
  requireRole(ROLES.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const role = await Role.findById(req.params.id);
    if (!role) throw new AppError(404, 'NOT_FOUND', 'Role not found');
    if (role.code === ROLES.SUPER_ADMIN) {
      throw new AppError(400, 'SYSTEM_LOCKED', 'Super Admin always retains full permissions');
    }

    const { updates } = parseZod(
      z.object({
        updates: z.array(
          z.object({
            module: z.string(),
            action: z.string(),
            allowed: z.boolean(),
          })
        ),
      }),
      req.body
    );

    for (const u of updates) {
      await RolePermission.findOneAndUpdate(
        { roleCode: role.code, module: u.module, action: u.action },
        { $set: { allowed: u.allowed } }
      );
    }

    await logActivity({
      req,
      action: 'UPDATE_PERMISSIONS',
      module: 'roles',
      recordId: role._id,
      description: `Updated ${updates.length} permission(s) for role ${role.code}`,
      newValue: updates,
    });

    const updated = await RolePermission.find({ roleCode: role.code }).lean();
    return ok(res, updated);
  })
);

export default router;
