import mongoose from 'mongoose';

const { Schema } = mongoose;

export const TOKEN_STATUSES = [
  'GENERATED',
  'ASSIGNED',
  'IN_PROGRESS',
  'COMPLETED',
  'PENDING',
  'REASSIGNED',
  'CANCELLED',
];

const tokenSequenceSchema = new Schema(
  {
    key: { type: String, required: true, unique: true }, // e.g., "TOKEN-2026-11", "EMP", "DB", "CLI", "REF", "FU"
    year: { type: Number, default: 0 },
    month: { type: Number, default: 0 },
    lastSerial: { type: Number, default: 0 },
  },
  { timestamps: true, collection: 'token_sequences' }
);

const tokenSchema = new Schema(
  {
    tokenNo: { type: String, required: true, unique: true, index: true },
    year: { type: Number, required: true },
    month: { type: Number, required: true },
    serial: { type: Number, required: true },
    assignmentName: { type: String, default: '' },
    roleType: { type: String, required: true, enum: ['TELECALLING', 'MARKETING'], index: true },
    status: { type: String, enum: TOKEN_STATUSES, default: 'ASSIGNED', index: true },
    totalRecords: { type: Number, default: 0 },
    completedRecords: { type: Number, default: 0 },
    pendingRecords: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: '' },
  },
  { timestamps: true, collection: 'tokens' }
);
tokenSchema.index({ year: 1, month: 1, serial: 1 }, { unique: true });

const tokenAssignmentSchema = new Schema(
  {
    tokenId: { type: Schema.Types.ObjectId, ref: 'Token', required: true, index: true },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    role: { type: String, required: true, enum: ['TELECALLING', 'MARKETING'] },
    assignmentDate: { type: Date, default: Date.now },
    deadline: { type: Date, default: null, index: true },
    priority: { type: String, default: 'MEDIUM' },
    instructions: { type: String, default: '' },
    active: { type: Boolean, default: true, index: true },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, collection: 'token_assignments' }
);

const tokenAssignmentRecordSchema = new Schema(
  {
    tokenId: { type: Schema.Types.ObjectId, ref: 'Token', required: true, index: true },
    assignmentId: { type: Schema.Types.ObjectId, ref: 'TokenAssignment', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    role: { type: String, required: true, enum: ['TELECALLING', 'MARKETING'] },
    workStatus: {
      type: String,
      enum: ['PENDING', 'IN_PROGRESS', 'COMPLETED'],
      default: 'PENDING',
      index: true,
    },
    lastStatusCode: { type: String, default: '' },
    lastRemarkCode: { type: String, default: '' },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'token_assignment_records' }
);
tokenAssignmentRecordSchema.index({ assignmentId: 1, companyId: 1 }, { unique: true });

const tokenAssignmentHistorySchema = new Schema(
  {
    tokenId: { type: Schema.Types.ObjectId, ref: 'Token', required: true, index: true },
    previousEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    newEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reason: { type: String, default: '' },
    changedAt: { type: Date, default: Date.now },
  },
  { timestamps: true, collection: 'token_assignment_history' }
);

export const TokenSequence = mongoose.model('TokenSequence', tokenSequenceSchema);
export const Token = mongoose.model('Token', tokenSchema);
export const TokenAssignment = mongoose.model('TokenAssignment', tokenAssignmentSchema);
export const TokenAssignmentRecord = mongoose.model('TokenAssignmentRecord', tokenAssignmentRecordSchema);
export const TokenAssignmentHistory = mongoose.model('TokenAssignmentHistory', tokenAssignmentHistorySchema);
