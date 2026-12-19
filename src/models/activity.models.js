import mongoose from 'mongoose';

const { Schema } = mongoose;

const telecallingActivitySchema = new Schema(
  {
    tokenId: { type: Schema.Types.ObjectId, ref: 'Token', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    category: { type: String, default: 'Telecalling' },
    statusCode: { type: String, required: true, index: true },
    remarkCode: { type: String, required: true, index: true },
    details: { type: Schema.Types.Mixed, default: {} },
    remarksText: { type: String, default: '' },
    isCompleted: { type: Boolean, default: false, index: true },
  },
  { timestamps: true, collection: 'telecalling_activities' }
);
telecallingActivitySchema.index({ employeeId: 1, createdAt: -1 });

const callStatusHistorySchema = new Schema(
  {
    activityId: { type: Schema.Types.ObjectId, ref: 'TelecallingActivity', required: true },
    tokenId: { type: Schema.Types.ObjectId, ref: 'Token', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    previousStatus: { type: String, default: '' },
    newStatus: { type: String, required: true },
    remarkCode: { type: String, default: '' },
    remarks: { type: String, default: '' },
  },
  { timestamps: true, collection: 'call_status_history' }
);

const marketingActivitySchema = new Schema(
  {
    tokenId: { type: Schema.Types.ObjectId, ref: 'Token', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    activityType: { type: String, default: 'OUTREACH' },
    contactMethod: { type: String, default: 'EMAIL' },
    activityDate: { type: Date, default: Date.now },
    contactPerson: { type: String, default: '' },
    discussionSummary: { type: String, default: '' },
    previousStatus: { type: String, default: '' },
    statusCode: { type: String, required: true, index: true },
    nextFollowupDate: { type: Date, default: null },
    remarks: { type: String, default: '' },
  },
  { timestamps: true, collection: 'marketing_activities' }
);
marketingActivitySchema.index({ employeeId: 1, createdAt: -1 });

export const TelecallingActivity = mongoose.model('TelecallingActivity', telecallingActivitySchema);
export const CallStatusHistory = mongoose.model('CallStatusHistory', callStatusHistorySchema);
export const MarketingActivity = mongoose.model('MarketingActivity', marketingActivitySchema);
