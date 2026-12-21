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

const jobRequestSchema = new Schema(
  {
    requestCode: { type: String, required: true, unique: true, index: true },
    registrationType: { type: String, default: 'DATA_ENTRY_NEW_REGISTRATION', index: true },
    fullName: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, index: true },
    mobile: { type: String, required: true, trim: true, index: true },
    alternativeMobile: { type: String, default: '' },
    gender: { type: String, default: '' },
    qualification: { type: String, default: '' },
    experience: { type: String, default: '' },
    preferredRole: { type: String, enum: ['DATA_ENTRY', 'TELECALLING', 'MARKETING'], default: 'DATA_ENTRY' },
    country: { type: String, default: 'India' },
    state: { type: String, default: '' },
    district: { type: String, default: '' },
    postalCode: { type: String, default: '' },
    city: { type: String, default: '' },
    address: { type: String, default: '' },
    skills: { type: String, default: '' },
    notes: { type: String, default: '' },
    status: { type: String, enum: ['PENDING', 'REVIEWED', 'APPROVED', 'REJECTED'], default: 'PENDING', index: true },
    adminRemarks: { type: String, default: '' },
    convertedEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    convertedEmployeeCode: { type: String, default: '' },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'job_requests' }
);
jobRequestSchema.index({ createdAt: -1 });

export const Notification = mongoose.model('Notification', notificationSchema);
export const ActivityLog = mongoose.model('ActivityLog', activityLogSchema);
export const Attachment = mongoose.model('Attachment', attachmentSchema);
export const ApplicationSetting = mongoose.model('ApplicationSetting', applicationSettingSchema);
export const RemovedLog = mongoose.model('RemovedLog', removedLogSchema);
export const JobRequest = mongoose.model('JobRequest', jobRequestSchema);
