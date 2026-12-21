import mongoose from 'mongoose';

const { Schema } = mongoose;

export const ROLES = Object.freeze({
  SUPER_ADMIN: 'SUPER_ADMIN',
  TELECALLING: 'TELECALLING',
  MARKETING: 'MARKETING',
  DATA_ENTRY: 'DATA_ENTRY',
});

const userSchema = new Schema(
  {
    username: { type: String, required: true, unique: true, trim: true, lowercase: true, index: true },
    passwordHash: { type: String, required: true },
    role: { type: String, required: true, enum: Object.values(ROLES), index: true },
    isActive: { type: Boolean, default: true, index: true },
    mustChangePassword: { type: Boolean, default: true },
    failedLoginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    lastLoginIp: { type: String, default: '' },
    deletedAt: { type: Date, default: null, index: true },
  },
  { timestamps: true, collection: 'users' }
);

const employeeSchema = new Schema(
  {
    employeeCode: { type: String, required: true, unique: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    firstName: { type: String, default: '', trim: true },
    middleName: { type: String, default: '', trim: true },
    lastName: { type: String, default: '', trim: true },
    fullName: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, index: true },
    senderEmail: { type: String, default: 'innovexa.in@gmail.com', immutable: true },
    mobile: { type: String, required: true, trim: true },
    alternativeMobile: { type: String, default: '', trim: true },
    gender: { type: String, default: '' },
    dateOfBirth: { type: Date, default: null },
    departmentId: { type: Schema.Types.ObjectId, ref: 'Department', default: null },
    designationId: { type: Schema.Types.ObjectId, ref: 'Designation', default: null },
    departmentCode: { type: String, default: '' },
    designationCode: { type: String, default: '' },
    role: { type: String, required: true, enum: [ROLES.TELECALLING, ROLES.MARKETING, ROLES.DATA_ENTRY], index: true },
    employmentType: { type: String, enum: ['PERMANENT', 'TEMPORARY'], default: 'PERMANENT', index: true },
    dateOfJoining: { type: Date, default: Date.now },
    address: { type: String, default: '' },
    city: { type: String, default: '' },
    district: { type: String, default: '' },
    state: { type: String, default: '' },
    country: { type: String, default: 'India' },
    postalCode: { type: String, default: '' },
    profileImage: { type: String, default: '' },
    status: { type: String, enum: ['ACTIVE', 'INACTIVE'], default: 'ACTIVE', index: true },
    deletedAt: { type: Date, default: null, index: true },
  },
  { timestamps: true, collection: 'employees' }
);

const roleSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, enum: Object.values(ROLES) },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    isSystem: { type: Boolean, default: true },
  },
  { timestamps: true, collection: 'roles' }
);

const permissionSchema = new Schema(
  {
    module: { type: String, required: true },
    action: {
      type: String,
      required: true,
      enum: ['view', 'create', 'edit', 'delete', 'assign', 'reassign', 'export', 'import', 'approve'],
    },
    description: { type: String, default: '' },
  },
  { timestamps: true, collection: 'permissions' }
);
permissionSchema.index({ module: 1, action: 1 }, { unique: true });

const rolePermissionSchema = new Schema(
  {
    roleId: { type: Schema.Types.ObjectId, ref: 'Role', required: true, index: true },
    roleCode: { type: String, required: true, enum: Object.values(ROLES), index: true },
    permissionId: { type: Schema.Types.ObjectId, ref: 'Permission', required: true },
    module: { type: String, required: true },
    action: { type: String, required: true },
    allowed: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'role_permissions' }
);
rolePermissionSchema.index({ roleCode: 1, module: 1, action: 1 }, { unique: true });

const userSessionSchema = new Schema(
  {
    sessionTokenHash: { type: String, required: true, unique: true, index: true },
    csrfToken: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
    rememberMe: { type: Boolean, default: false },
    lastActivityAt: { type: Date, default: Date.now },
    idleExpiresAt: { type: Date, required: true, index: true },
    absoluteExpiresAt: { type: Date, required: true, index: true },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'user_sessions' }
);

export const User = mongoose.model('User', userSchema);
export const Employee = mongoose.model('Employee', employeeSchema);
export const Role = mongoose.model('Role', roleSchema);
export const Permission = mongoose.model('Permission', permissionSchema);
export const RolePermission = mongoose.model('RolePermission', rolePermissionSchema);
export const UserSession = mongoose.model('UserSession', userSessionSchema);
