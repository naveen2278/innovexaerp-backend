import { ActivityLog, Notification, User, ROLES } from '../models/index.js';
import { nextCode } from './sequences.js';

export async function logActivity({
  req = null,
  user = null,
  action,
  module,
  recordId = '',
  description = '',
  oldValue = null,
  newValue = null,
}) {
  try {
    const actor = user || req?.user || null;
    const activityCode = await nextCode('ACT', 5);
    await ActivityLog.create({
      activityCode,
      userId: actor?._id || null,
      username: actor?.username || 'system',
      userRole: actor?.role || 'SYSTEM',
      action,
      module,
      recordId: recordId ? String(recordId) : '',
      description,
      oldValue,
      newValue,
      ip: req?.ip || req?.headers?.['x-forwarded-for'] || '',
    });
  } catch (err) {
    console.error('Audit log error:', err.message);
  }
}

export async function notifyUser({ userId, type, title, message, link = '', module = '', recordId = '' }) {
  if (!userId) return null;
  try {
    return await Notification.create({
      userId,
      type,
      title,
      message,
      link,
      module,
      recordId: recordId ? String(recordId) : '',
    });
  } catch (err) {
    console.error('Notification error:', err.message);
    return null;
  }
}

export async function notifySuperAdmins({ type, title, message, link = '', module = '', recordId = '' }) {
  try {
    const admins = await User.find({ role: ROLES.SUPER_ADMIN, isActive: true, deletedAt: null }).select('_id').lean();
    if (!admins.length) return [];
    return await Notification.insertMany(
      admins.map((a) => ({
        userId: a._id,
        type,
        title,
        message,
        link,
        module,
        recordId: recordId ? String(recordId) : '',
      }))
    );
  } catch (err) {
    console.error('Super Admin notify error:', err.message);
    return [];
  }
}
