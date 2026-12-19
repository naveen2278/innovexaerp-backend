import mongoose from 'mongoose';

const { Schema } = mongoose;

const clientSchema = new Schema(
  {
    clientCode: { type: String, required: true, unique: true, index: true },
    clientName: { type: String, required: true, trim: true },
    companyName: { type: String, required: true, trim: true },
    contactPerson: { type: String, default: '' },
    phone: { type: String, default: '' },
    whatsapp: { type: String, default: '' },
    email: { type: String, default: '' },
    website: { type: String, default: '' },
    industry: { type: String, default: '' },
    projectType: { type: String, default: '' },
    projectRequirements: { type: String, default: '' },
    projectScope: { type: String, default: '' },
    estimatedBudget: { type: String, default: '' },
    expectedTimeline: { type: String, default: '' },
    category: {
      type: String,
      enum: ['INTERESTED', 'FOLLOWING', 'CONFIRMED', 'CONVERTED', 'CLOSED'],
      default: 'INTERESTED',
      index: true,
    },
    statusCode: { type: String, default: 'INTERESTED', index: true },
    assignedEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null, index: true },
    sourceTokenId: { type: Schema.Types.ObjectId, ref: 'Token', default: null },
    sourceCompanyId: { type: Schema.Types.ObjectId, ref: 'Company', default: null },
    remarks: { type: String, default: '' },
    deletedAt: { type: Date, default: null, index: true },
  },
  { timestamps: true, collection: 'clients' }
);
// Unique index on sourceCompanyId (partial, when not null and not soft-deleted) prevents duplicate clients
clientSchema.index(
  { sourceCompanyId: 1 },
  { unique: true, partialFilterExpression: { sourceCompanyId: { $type: 'objectId' }, deletedAt: null } }
);

const clientProjectSchema = new Schema(
  {
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    projectTitle: { type: String, required: true, trim: true },
    category: { type: String, default: '' },
    description: { type: String, default: '' },
    requiredFeatures: { type: [String], default: [] },
    technologyPreferences: { type: String, default: '' },
    expectedBudget: { type: String, default: '' },
    expectedDeliveryDate: { type: Date, default: null },
    scopeStatus: {
      type: String,
      enum: ['NOT_REQUESTED', 'REQUESTED', 'AWAITING_CLIENT', 'RECEIVED', 'UNDER_REVIEW', 'FINALIZED'],
      default: 'NOT_REQUESTED',
    },
    notes: { type: String, default: '' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'client_projects' }
);

const clientFollowupSchema = new Schema(
  {
    followupCode: { type: String, required: true, unique: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', default: null, index: true },
    companyName: { type: String, default: '' },
    assignedEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null, index: true },
    sourceTokenId: { type: Schema.Types.ObjectId, ref: 'Token', default: null },
    sourceType: { type: String, enum: ['TELECALLING', 'MARKETING', 'CLIENT', 'MANUAL'], default: 'MANUAL' },
    contactPerson: { type: String, default: '' },
    phone: { type: String, default: '' },
    scheduledDate: { type: Date, required: true, index: true },
    scheduledTime: { type: String, default: '10:00' },
    followupType: { type: String, default: 'CALL' },
    previousDiscussion: { type: String, default: '' },
    nextAction: { type: String, default: '' },
    statusCode: {
      type: String,
      enum: ['SCHEDULED', 'COMPLETED', 'CANCELLED', 'RESCHEDULED'],
      default: 'SCHEDULED',
      index: true,
    },
    remarks: { type: String, default: '' },
    completedAt: { type: Date, default: null },
    overdueNotifiedAt: { type: Date, default: null },
    dueNotifiedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'client_followups' }
);

const clientStatusHistorySchema = new Schema(
  {
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    previousStatus: { type: String, default: '' },
    newStatus: { type: String, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    remarks: { type: String, default: '' },
  },
  { timestamps: true, collection: 'client_status_history' }
);

const referenceSchema = new Schema(
  {
    referenceCode: { type: String, required: true, unique: true, index: true },
    referencePersonName: { type: String, required: true, trim: true },
    companyName: { type: String, default: '', trim: true },
    phone: { type: String, required: true, trim: true },
    alternativePhone: { type: String, default: '' },
    email: { type: String, default: '' },
    relationship: { type: String, default: '' },
    sourceCompanyId: { type: Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
    sourceEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null, index: true },
    sourceTokenId: { type: Schema.Types.ObjectId, ref: 'Token', default: null },
    referenceDate: { type: Date, default: Date.now },
    statusCode: { type: String, default: 'NEW', index: true },
    remarks: { type: String, default: '' },
    convertedCompanyId: { type: Schema.Types.ObjectId, ref: 'Company', default: null },
  },
  { timestamps: true, collection: 'references' }
);

export const Client = mongoose.model('Client', clientSchema);
export const ClientProject = mongoose.model('ClientProject', clientProjectSchema);
export const ClientFollowup = mongoose.model('ClientFollowup', clientFollowupSchema);
export const ClientStatusHistory = mongoose.model('ClientStatusHistory', clientStatusHistorySchema);
export const Reference = mongoose.model('Reference', referenceSchema);
