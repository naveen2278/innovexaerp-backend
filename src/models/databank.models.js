import mongoose from 'mongoose';

const { Schema } = mongoose;

const companySchema = new Schema(
  {
    dataCode: { type: String, required: true, unique: true, index: true },
    // Basic information
    name: { type: String, required: true, trim: true },
    normalizedName: { type: String, required: true, index: true },
    companyCategory: { type: String, default: '' },
    industry: { type: String, default: '', index: true },
    businessType: { type: String, default: '' },
    description: { type: String, default: '' },
    // Contact information
    contactPerson: { type: String, default: '', trim: true },
    designation: { type: String, default: '', trim: true },
    primaryPhone: { type: String, default: '', trim: true },
    normalizedPhone: { type: String, default: '', index: true },
    secondaryPhone: { type: String, default: '', trim: true },
    whatsappNumber: { type: String, default: '', trim: true },
    email: { type: String, default: '', trim: true, lowercase: true, index: true },
    alternativeEmail: { type: String, default: '', trim: true, lowercase: true },
    // Online information
    website: { type: String, default: '', trim: true },
    websiteDomain: { type: String, default: '', index: true },
    linkedinUrl: { type: String, default: '', trim: true },
    otherSocialUrl: { type: String, default: '', trim: true },
    // Location
    address: { type: String, default: '' },
    city: { type: String, default: '', index: true },
    district: { type: String, default: '' },
    state: { type: String, default: '', index: true },
    country: { type: String, default: 'India' },
    postalCode: { type: String, default: '' },
    // Data tracking
    dataSource: { type: String, default: 'MANUAL', index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    assignedEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null, index: true },
    currentTokenId: { type: Schema.Types.ObjectId, ref: 'Token', default: null, index: true },
    currentStatus: { type: String, default: 'NEW', index: true },
    remarks: { type: String, default: '' },
    importBatchId: { type: Schema.Types.ObjectId, ref: 'DataImportBatch', default: null },
    deletedAt: { type: Date, default: null, index: true },
  },
  { timestamps: true, collection: 'client_data' }
);
companySchema.index({ deletedAt: 1, currentStatus: 1, createdAt: -1 });
companySchema.index({ name: 'text', contactPerson: 'text', email: 'text', primaryPhone: 'text', city: 'text' });

const companyContactSchema = new Schema(
  {
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    name: { type: String, required: true, trim: true },
    designation: { type: String, default: '' },
    phone: { type: String, default: '' },
    whatsapp: { type: String, default: '' },
    email: { type: String, default: '' },
    isPrimary: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'client_contacts' }
);

const dataSourceSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    label: { type: String, required: true },
    description: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, collection: 'data_sources' }
);

const dataImportBatchSchema = new Schema(
  {
    fileName: { type: String, required: true },
    fileType: { type: String, default: 'csv' },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    columnMapping: { type: Schema.Types.Mixed, default: {} },
    totalRows: { type: Number, default: 0 },
    importedCount: { type: Number, default: 0 },
    duplicateCount: { type: Number, default: 0 },
    invalidCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    status: { type: String, enum: ['PREVIEW', 'COMPLETED', 'FAILED'], default: 'COMPLETED' },
    duplicateCandidates: { type: [Schema.Types.Mixed], default: [] },
  },
  { timestamps: true, collection: 'data_import_batches' }
);

const dataImportErrorSchema = new Schema(
  {
    batchId: { type: Schema.Types.ObjectId, ref: 'DataImportBatch', required: true, index: true },
    rowNumber: { type: Number, required: true },
    rawRow: { type: Schema.Types.Mixed, default: {} },
    reason: { type: String, required: true },
    errorType: { type: String, enum: ['INVALID', 'DUPLICATE', 'FAILED'], default: 'INVALID' },
  },
  { timestamps: true, collection: 'data_import_errors' }
);

export const Company = mongoose.model('Company', companySchema);
export const CompanyContact = mongoose.model('CompanyContact', companyContactSchema);
export const DataSource = mongoose.model('DataSource', dataSourceSchema);
export const DataImportBatch = mongoose.model('DataImportBatch', dataImportBatchSchema);
export const DataImportError = mongoose.model('DataImportError', dataImportErrorSchema);
