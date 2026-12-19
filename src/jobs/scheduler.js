import { ClientFollowup, Employee, TokenAssignment, UserSession } from '../models/index.js';
import { notifySuperAdmins, notifyUser } from '../utils/audit.js';

export async function runBackgroundChecks() {
  try {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    // 1. Overdue follow-ups -> alert Super Admin + assigned employee once
    const overdue = await ClientFollowup.find({
      statusCode: { $in: ['SCHEDULED', 'RESCHEDULED'] },
      scheduledDate: { $lt: todayStart },
      overdueNotifiedAt: null,
    })
      .populate('assignedEmployeeId', 'userId fullName')
      .limit(50);

    for (const fu of overdue) {
      await notifySuperAdmins({
        type: 'FOLLOWUP_OVERDUE',
        title: `Overdue Follow-up: ${fu.companyName}`,
        message: `Follow-up ${fu.followupCode} (${fu.companyName}) is overdue.`,
        link: '/erp/super-admin/followups?view=overdue',
        module: 'followups',
        recordId: fu._id,
      });
      if (fu.assignedEmployeeId?.userId) {
        await notifyUser({
          userId: fu.assignedEmployeeId.userId,
          type: 'FOLLOWUP_OVERDUE',
          title: `Overdue Follow-up: ${fu.companyName}`,
          message: `Your follow-up ${fu.followupCode} with ${fu.companyName} is overdue.`,
          link: '/erp/followups',
          module: 'followups',
          recordId: fu._id,
        });
      }
      fu.overdueNotifiedAt = now;
      await fu.save();
    }

    // 2. Due-today follow-ups -> notify assigned employee once
    const dueToday = await ClientFollowup.find({
      statusCode: { $in: ['SCHEDULED', 'RESCHEDULED'] },
      scheduledDate: { $gte: todayStart, $lte: todayEnd },
      dueNotifiedAt: null,
    })
      .populate('assignedEmployeeId', 'userId fullName')
      .limit(50);

    for (const fu of dueToday) {
      if (fu.assignedEmployeeId?.userId) {
        await notifyUser({
          userId: fu.assignedEmployeeId.userId,
          type: 'FOLLOWUP_DUE',
          title: `Follow-up Due Today: ${fu.companyName}`,
          message: `Scheduled at ${fu.scheduledTime || 'today'} with ${fu.contactPerson || fu.companyName}.`,
          link: '/erp/followups',
          module: 'followups',
          recordId: fu._id,
        });
      }
      fu.dueNotifiedAt = now;
      await fu.save();
    }

    // 3. Expire inactive sessions
    await UserSession.updateMany(
      { revokedAt: null, $or: [{ idleExpiresAt: { $lt: now } }, { absoluteExpiresAt: { $lt: now } }] },
      { $set: { revokedAt: now } }
    );
  } catch (err) {
    console.error('[jobs] Background check error:', err.message);
  }
}

export function startScheduler(intervalMs = 5 * 60 * 1000) {
  runBackgroundChecks();
  return setInterval(runBackgroundChecks, intervalMs);
}
