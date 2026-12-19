import mongoose from 'mongoose';

const { Schema } = mongoose;

const customFieldSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    fieldType: { type: String, enum: ['DROPDOWN', 'TEXT', 'NUMBER', 'DATE'], default: 'DROPDOWN' },
    description: { type: String, default: '' },
    isSystem: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
    defaultOptionCode: { type: String, default: '' },
  },
  { timestamps: true, collection: 'custom_fields' }
);

const customFieldOptionSchema = new Schema(
  {
    fieldId: { type: Schema.Types.ObjectId, ref: 'CustomField', required: true, index: true },
    fieldKey: { type: String, required: true, index: true },
    code: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    color: { type: String, default: '#3b82f6' },
    sortOrder: { type: Number, default: 0 },
    isSystemProtected: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'custom_field_options' }
);
customFieldOptionSchema.index({ fieldKey: 1, code: 1 }, { unique: true });

const customFieldValueSchema = new Schema(
  {
    entityType: { type: String, required: true, index: true },
    entityId: { type: Schema.Types.ObjectId, required: true, index: true },
    fieldKey: { type: String, required: true },
    value: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, collection: 'custom_field_values' }
);
customFieldValueSchema.index({ entityType: 1, entityId: 1, fieldKey: 1 }, { unique: true });

export const CustomField = mongoose.model('CustomField', customFieldSchema);
export const CustomFieldOption = mongoose.model('CustomFieldOption', customFieldOptionSchema);
export const CustomFieldValue = mongoose.model('CustomFieldValue', customFieldValueSchema);
