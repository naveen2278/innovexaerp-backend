import mongoose from 'mongoose';

const { Schema } = mongoose;

const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    link: { type: String, default: '' },
    module: { type: String, default: '' },
    recordId: { type: String, default: '' },
    isRead: { type: Boolean, default: false, index: true },
    readAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'notifications' }
);
notificationSchema.index({ userId: 1, isRead: 1, createdAt: -1 });

const activityLogSchema = new Schema(
  {
    activityCode: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    username: { type: String, default: '' },
    userRole: { type: String, default: '' },
    action: { type: String, required: true, index: true },
    module: { type: String, required: true, index: true },
    recordId: { type: String, default: '' },
    description: { type: String, default: '' },
    oldValue: { type: Schema.Types.Mixed, default: null },
    newValue: { type: Schema.Types.Mixed, default: null },
    ip: { type: String, default: '' },
  },
  { timestamps: true, collection: 'activity_logs' }
);
activityLogSchema.index({ createdAt: -1 });

const attachmentSchema = new Schema(
  {
    entityType: { type: String, required: true, index: true },
    entityId: { type: Schema.Types.ObjectId, required: true, index: true },
    originalName: { type: String, required: true },
    storedName: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'attachments' }
);

const applicationSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    value: { type: Schema.Types.Mixed, required: true },
    description: { type: String, default: '' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'application_settings' }
);

const removedLogSchema = new Schema(
  {
    recordType: { type: String, required: true, enum: ['EMPLOYEE', 'CLIENT', 'COMPANY'], index: true },
    recordId: { type: String, required: true, index: true },
    recordCode: { type: String, default: '' },
    recordTitle: { type: String, default: '' },
    action: { type: String, required: true, enum: ['SOFT_DELETE', 'RESTORE', 'PERMANENT_DELETE'], index: true },
    reason: { type: String, default: '' },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletedByName: { type: String, default: 'Super Admin' },
    snapshot: { type: Schema.Types.Mixed, default: null },
    isPermanent: { type: Boolean, default: false, index: true },
    canRetrieve: { type: Boolean, default: true, index: true },
  },
  { timestamps: true, collection: 'removed_logs' }
);
removedLogSchema.index({ createdAt: -1 });

export const Notification = mongoose.model('Notification', notificationSchema);
export const ActivityLog = mongoose.model('ActivityLog', activityLogSchema);
export const Attachment = mongoose.model('Attachment', attachmentSchema);
export const ApplicationSetting = mongoose.model('ApplicationSetting', applicationSettingSchema);
export const RemovedLog = mongoose.model('RemovedLog', removedLogSchema);
