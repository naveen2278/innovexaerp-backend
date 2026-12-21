import bcrypt from 'bcryptjs';
import { connectDB, disconnectDB } from '../config/db.js';
import { ENV } from '../config/env.js';
import {
  ApplicationSetting,
  CustomField,
  CustomFieldOption,
  DataSource,
  Department,
  Designation,
  Permission,
  Role,
  RolePermission,
  ROLES,
  User,
} from '../models/index.js';
import { runMigrations } from './migrate.js';

const MODULES = [
  'dashboard',
  'employees',
  'roles',
  'tokens',
  'databank',
  'telecalling',
  'marketing',
  'clients',
  'followups',
  'references',
  'fields',
  'reports',
  'notifications',
  'activity_logs',
  'settings',
];

const ACTIONS = ['view', 'create', 'edit', 'delete', 'assign', 'reassign', 'export', 'import', 'approve'];

const DEFAULT_MATRIX = {
  TELECALLING: {
    dashboard: ['view'],
    tokens: ['view'],
    databank: ['view', 'create'],
    telecalling: ['view', 'create', 'edit'],
    clients: ['view', 'create', 'edit'],
    followups: ['view', 'create', 'edit'],
    references: ['view', 'create'],
    reports: ['view', 'export'],
    notifications: ['view', 'edit'],
    activity_logs: ['view'],
    settings: ['view', 'edit'],
  },
  MARKETING: {
    dashboard: ['view'],
    tokens: ['view'],
    databank: ['view', 'create'],
    marketing: ['view', 'create', 'edit'],
    clients: ['view', 'create', 'edit'],
    followups: ['view', 'create', 'edit'],
    references: ['view', 'create'],
    reports: ['view', 'export'],
    notifications: ['view', 'edit'],
    activity_logs: ['view'],
    settings: ['view', 'edit'],
  },
  DATA_ENTRY: {
    dashboard: ['view'],
    databank: ['view', 'create', 'edit', 'import', 'export'],
    references: ['view', 'create'],
    reports: ['view', 'export'],
    notifications: ['view', 'edit'],
    activity_logs: ['view'],
    settings: ['view', 'edit'],
  },
};

const FIELD_DEFINITIONS = [
  {
    key: 'industry',
    name: 'Industry',
    options: [
      ['IT_SOFTWARE', 'IT & Software', '#3b82f6'],
      ['HEALTHCARE', 'Healthcare', '#10b981'],
      ['EDUCATION', 'Education', '#8b5cf6'],
      ['MANUFACTURING', 'Manufacturing', '#f59e0b'],
      ['REAL_ESTATE', 'Real Estate', '#ec4899'],
      ['RETAIL_ECOM', 'Retail & E-Commerce', '#06b6d4'],
      ['FINANCE', 'Finance & Banking', '#6366f1'],
      ['LOGISTICS', 'Logistics & Transport', '#14b8a6'],
      ['HOSPITALITY', 'Hospitality', '#f97316'],
      ['OTHER', 'Other', '#64748b'],
    ],
  },
  {
    key: 'company_category',
    name: 'Company Category',
    options: [
      ['STARTUP', 'Startup', '#8b5cf6'],
      ['SME', 'SME', '#3b82f6', false, true],
      ['MID_MARKET', 'Mid-Market', '#06b6d4'],
      ['ENTERPRISE', 'Enterprise', '#10b981'],
      ['AGENCY', 'Agency', '#f59e0b'],
      ['INSTITUTION', 'Educational Institution', '#ec4899'],
    ],
  },
  {
    key: 'business_type',
    name: 'Business Type',
    options: [
      ['B2B', 'B2B', '#3b82f6', false, true],
      ['B2C', 'B2C', '#10b981'],
      ['B2B2C', 'B2B2C', '#8b5cf6'],
      ['D2C', 'D2C', '#ec4899'],
      ['SAAS', 'SaaS / Product', '#06b6d4'],
      ['SERVICES', 'Services', '#f59e0b'],
      ['TRADING', 'Trading / Distribution', '#64748b'],
    ],
  },
  {
    key: 'department',
    name: 'Department',
    options: [
      ['TELECALLING', 'Telecalling', '#3b82f6', true],
      ['MARKETING', 'Marketing', '#8b5cf6', true],
      ['DATA_ENTRY', 'Data Entry', '#10b981', true],
      ['BUSINESS_DEV', 'Business Development', '#0ea5e9'],
      ['OPERATIONS', 'Operations', '#f59e0b'],
    ],
  },
  {
    key: 'designation',
    name: 'Designation',
    options: [
      ['TELECALLING_EXEC', 'Telecalling Executive', '#3b82f6'],
      ['SR_TELECALLER', 'Senior Telecaller', '#2563eb'],
      ['MARKETING_EXEC', 'Marketing Executive', '#8b5cf6'],
      ['DIGITAL_MARKETER', 'Digital Marketing Specialist', '#7c3aed'],
      ['BDE', 'Business Development Executive', '#10b981'],
    ],
  },
  {
    key: 'data_source',
    name: 'Data Source',
    options: [
      ['MANUAL', 'Manual Entry', '#3b82f6', true, true],
      ['EXCEL_UPLOAD', 'Excel Upload', '#10b981', true],
      ['CSV_UPLOAD', 'CSV Upload', '#06b6d4', true],
      ['BULK_UPLOAD', 'Bulk Upload', '#8b5cf6'],
      ['GOOGLE_MAPS', 'Google Maps', '#ea4335'],
      ['JUSTDIAL', 'JustDial', '#f97316'],
      ['INDIAMART', 'IndiaMART', '#0ea5e9'],
      ['LINKEDIN', 'LinkedIn / Social Media', '#2563eb'],
      ['WEBSITE_SCRAPE', 'Web / Directory Research', '#14b8a6'],
      ['EXTERNAL_DATA', 'External Data Collection', '#f59e0b'],
      ['ONLINE_FORM', 'Online Form', '#ec4899'],
      ['REFERENCE', 'Reference Collection', '#14b8a6', true],
      ['TELECALLING_EMP', 'Telecalling Employee', '#6366f1'],
      ['MARKETING_EMP', 'Marketing Employee', '#8b5cf6'],
    ],
  },
  {
    key: 'calling_status',
    name: 'Calling Status',
    options: [
      ['NOT_CALLED', 'Not Called', '#64748b', true],
      ['CALLED', 'Called', '#3b82f6', true, true],
      ['CONNECTED', 'Connected', '#10b981', true],
      ['NO_ANSWER', 'No Answer', '#f59e0b'],
      ['BUSY', 'Busy', '#f97316'],
      ['SWITCHED_OFF', 'Switched Off', '#94a3b8'],
      ['INVALID_NUMBER', 'Invalid Number', '#ef4444'],
      ['FOLLOWUP_SCHEDULED', 'Follow-up Scheduled', '#8b5cf6', true],
    ],
  },
  {
    key: 'calling_remarks',
    name: 'Calling Remarks',
    options: [
      ['NOT_REQUIRED', 'Not Required', '#ef4444', true],
      ['CONFIRM', 'Confirm', '#10b981', true],
      ['RESCHEDULE', 'Reschedule', '#f59e0b', true],
      ['REFERENCES', 'References', '#8b5cf6', true],
    ],
  },
  {
    key: 'marketing_status',
    name: 'Marketing Status',
    options: [
      ['NOT_STARTED', 'Not Started', '#64748b', true, true],
      ['CONTACTED', 'Contacted', '#3b82f6'],
      ['EMAIL_SENT', 'Email Sent', '#0ea5e9'],
      ['WHATSAPP_SENT', 'WhatsApp Sent', '#22c55e'],
      ['INTERESTED', 'Interested', '#10b981', true],
      ['FOLLOWUP_REQUIRED', 'Follow-up Required', '#f59e0b', true],
      ['MEETING_SCHEDULED', 'Meeting Scheduled', '#8b5cf6'],
      ['PROPOSAL_REQUESTED', 'Proposal Requested', '#a855f7'],
      ['NOT_INTERESTED', 'Not Interested', '#ef4444'],
      ['COMPLETED', 'Completed', '#14b8a6', true],
    ],
  },
  {
    key: 'client_status',
    name: 'Client Status',
    options: [
      ['INTERESTED', 'Interested', '#3b82f6', true, true],
      ['FOLLOWING', 'Follow-up', '#06b6d4', true],
      ['CONFIRMED', 'Confirmed', '#8b5cf6', true],
      ['CONVERTED', 'Converted', '#10b981', true],
      ['CLOSED', 'Closed', '#64748b', true],
    ],
  },
  {
    key: 'followup_status',
    name: 'Follow-up Status',
    options: [
      ['SCHEDULED', 'Scheduled', '#3b82f6', true, true],
      ['DUE_TODAY', 'Due Today', '#f59e0b', true],
      ['OVERDUE', 'Overdue', '#ef4444', true],
      ['COMPLETED', 'Completed', '#10b981', true],
      ['CANCELLED', 'Cancelled', '#64748b', true],
      ['RESCHEDULED', 'Rescheduled', '#8b5cf6', true],
    ],
  },
  {
    key: 'project_type',
    name: 'Project Type',
    options: [
      ['WEBSITE', 'Website Design & Development', '#3b82f6'],
      ['WEB_APP', 'Web Application', '#6366f1'],
      ['MOBILE_APP', 'Mobile App (Android / iOS)', '#8b5cf6'],
      ['AI_WHATSAPP', 'AI Agents & WhatsApp Automation', '#ec4899'],
      ['DIGITAL_MARKETING', 'Digital Marketing / SEO / AEO / GEO', '#f59e0b'],
      ['SCHOOL_ERP', 'School ERP Software', '#10b981'],
      ['CUSTOM_SOFTWARE', 'Custom Software / CRM / ERP', '#06b6d4'],
      ['DOMAIN_HOSTING', 'Domain & Hosting', '#64748b'],
    ],
  },
  {
    key: 'priority',
    name: 'Priority',
    options: [
      ['LOW', 'Low', '#64748b'],
      ['MEDIUM', 'Medium', '#3b82f6', false, true],
      ['HIGH', 'High', '#f59e0b'],
      ['URGENT', 'Urgent', '#ef4444'],
    ],
  },
  {
    key: 'reference_status',
    name: 'Reference Status',
    options: [
      ['NEW', 'New', '#3b82f6', true, true],
      ['UNDER_REVIEW', 'Under Review', '#f59e0b', true],
      ['CONVERTED_TO_DATABANK', 'Converted to Data Bank', '#10b981', true],
      ['REJECTED', 'Rejected', '#ef4444', true],
    ],
  },
];

export async function runSeed({ skipIfSeeded = false } = {}) {
  if (skipIfSeeded) {
    const srcFieldDef = FIELD_DEFINITIONS.find((f) => f.key === 'data_source');
    const [roleCount, permCount, fieldCount, adminExists, dataEntryImportPerm, dataSourceOptCount] = await Promise.all([
      Role.countDocuments(),
      Permission.countDocuments(),
      CustomField.countDocuments(),
      User.exists({ username: ENV.seedAdminUsername.toLowerCase() }),
      RolePermission.exists({ roleCode: ROLES.DATA_ENTRY, module: 'databank', action: 'import', allowed: true }),
      CustomFieldOption.countDocuments({ fieldKey: 'data_source' }),
    ]);
    if (
      roleCount >= 4 &&
      permCount >= MODULES.length * ACTIONS.length &&
      fieldCount >= FIELD_DEFINITIONS.length &&
      adminExists &&
      dataEntryImportPerm &&
      dataSourceOptCount >= (srcFieldDef?.options?.length || 8)
    ) {
      console.log('[seed] Database already initialized (fast start).');
      return;
    }
  }

  await runMigrations();

  // 1. Seed Fixed Roles (Super Admin, Telecalling, Marketing, Data Entry)
  const roleDefs = [
    { code: ROLES.SUPER_ADMIN, name: 'Super Admin', description: 'Highest authority with full control of every module.' },
    { code: ROLES.TELECALLING, name: 'Telecalling Employee', description: 'Works assigned tokens via calls and records outcomes.' },
    { code: ROLES.MARKETING, name: 'Marketing Employee', description: 'Works assigned tokens via email, WhatsApp, meetings and proposals.' },
    { code: ROLES.DATA_ENTRY, name: 'Data Entry Employee', description: 'Adds, imports, verifies, and maintains company records in the Data Bank.' },
  ];
  const roleDocs = {};
  for (const r of roleDefs) {
    roleDocs[r.code] = await Role.findOneAndUpdate(
      { code: r.code },
      { $setOnInsert: { ...r, isSystem: true } },
      { upsert: true, new: true }
    );
  }

  // 2. Seed Permissions & RolePermissions
  for (const mod of MODULES) {
    for (const act of ACTIONS) {
      const perm = await Permission.findOneAndUpdate(
        { module: mod, action: act },
        { $setOnInsert: { module: mod, action: act, description: `${act} on ${mod}` } },
        { upsert: true, new: true }
      );

      for (const roleCode of Object.values(ROLES)) {
        const allowed =
          roleCode === ROLES.SUPER_ADMIN
            ? true
            : Boolean(DEFAULT_MATRIX[roleCode]?.[mod]?.includes(act));

        await RolePermission.findOneAndUpdate(
          { roleCode, module: mod, action: act },
          {
            $setOnInsert: {
              roleId: roleDocs[roleCode]._id,
              roleCode,
              permissionId: perm._id,
              module: mod,
              action: act,
              allowed,
            },
          },
          { upsert: true, new: true }
        );
      }
    }
  }

  // 3. Seed Departments & Designations
  const deptSeed = [
    { code: 'TELECALLING', name: 'Telecalling', description: 'Outbound calling and lead qualification' },
    { code: 'MARKETING', name: 'Marketing', description: 'Digital outreach, proposals and meetings' },
    { code: 'DATA_ENTRY', name: 'Data Entry', description: 'Data entry, bulk import, and verification' },
    { code: 'BUSINESS_DEV', name: 'Business Development', description: 'Client acquisition and partnerships' },
    { code: 'OPERATIONS', name: 'Operations', description: 'Data management and administration' },
  ];
  const deptDocs = {};
  for (const d of deptSeed) {
    deptDocs[d.code] = await Department.findOneAndUpdate(
      { code: d.code },
      { $setOnInsert: d },
      { upsert: true, new: true }
    );
  }

  const desigSeed = [
    { code: 'TELECALLING_EXEC', name: 'Telecalling Executive', departmentId: deptDocs.TELECALLING._id, roleCategory: 'TELECALLING' },
    { code: 'SR_TELECALLER', name: 'Senior Telecaller', departmentId: deptDocs.TELECALLING._id, roleCategory: 'TELECALLING' },
    { code: 'MARKETING_EXEC', name: 'Marketing Executive', departmentId: deptDocs.MARKETING._id, roleCategory: 'MARKETING' },
    { code: 'DIGITAL_MARKETER', name: 'Digital Marketing Specialist', departmentId: deptDocs.MARKETING._id, roleCategory: 'MARKETING' },
    { code: 'DATA_ENTRY_EXEC', name: 'Data Entry Executive', departmentId: deptDocs.DATA_ENTRY._id, roleCategory: 'DATA_ENTRY' },
    { code: 'SR_DATA_ENTRY', name: 'Senior Data Entry Operator', departmentId: deptDocs.DATA_ENTRY._id, roleCategory: 'DATA_ENTRY' },
    { code: 'BDE', name: 'Business Development Executive', departmentId: deptDocs.BUSINESS_DEV._id, roleCategory: 'BOTH' },
  ];
  for (const des of desigSeed) {
    await Designation.findOneAndUpdate(
      { code: des.code },
      { $setOnInsert: des },
      { upsert: true, new: true }
    );
  }

  // 4. Seed Data Sources
  const srcField = FIELD_DEFINITIONS.find((f) => f.key === 'data_source');
  for (const [code, label] of srcField.options) {
    await DataSource.findOneAndUpdate(
      { code },
      { $setOnInsert: { code, label, isActive: true } },
      { upsert: true, new: true }
    );
  }

  // 5. Seed Dynamic Dropdown Fields (14 categories)
  for (const def of FIELD_DEFINITIONS) {
    const defaultOpt = def.options.find((o) => o[4]) || def.options[0];
    const fieldDoc = await CustomField.findOneAndUpdate(
      { key: def.key },
      {
        $setOnInsert: {
          key: def.key,
          name: def.name,
          fieldType: 'DROPDOWN',
          isSystem: true,
          isActive: true,
          defaultOptionCode: defaultOpt ? defaultOpt[0] : '',
        },
      },
      { upsert: true, new: true }
    );

    for (let idx = 0; idx < def.options.length; idx++) {
      const [code, label, color = '#3b82f6', isSystemProtected = false, isDefault = false] = def.options[idx];
      await CustomFieldOption.findOneAndUpdate(
        { fieldKey: def.key, code },
        {
          $setOnInsert: {
            fieldId: fieldDoc._id,
            fieldKey: def.key,
            code,
            label,
            color,
            sortOrder: idx + 1,
            isSystemProtected: Boolean(isSystemProtected),
            isActive: true,
            isDefault: Boolean(isDefault),
          },
        },
        { upsert: true, new: true }
      );
    }
  }

  // 6. Seed Default Application Settings
  const defaultSettings = [
    { key: 'organization_name', value: 'DATA BANK — Innovexa ERP', description: 'Organization display name' },
    { key: 'timezone', value: 'Asia/Kolkata', description: 'Display timezone (stored in UTC)' },
    { key: 'pagination_default', value: 25, description: 'Default table page size (max 100)' },
    { key: 'session_idle_minutes', value: 30, description: 'Idle session timeout in minutes' },
    { key: 'session_absolute_hours', value: 12, description: 'Absolute session timeout in hours' },
    { key: 'lockout_max_attempts', value: 5, description: 'Failed login attempts before lockout' },
    { key: 'lockout_window_minutes', value: 15, description: 'Lockout duration in minutes' },
  ];
  for (const s of defaultSettings) {
    await ApplicationSetting.findOneAndUpdate(
      { key: s.key },
      { $setOnInsert: s },
      { upsert: true, new: true }
    );
  }

  // 7. Seed Initial Super Admin account (dev/testing only unless overridden)
  const existingAdmin = await User.findOne({ username: ENV.seedAdminUsername.toLowerCase() });
  if (!existingAdmin && ENV.allowDefaultAdmin) {
    try {
      const passwordHash = await bcrypt.hash(ENV.seedAdminPassword, 10);
      await User.create({
        username: ENV.seedAdminUsername.toLowerCase(),
        passwordHash,
        role: ROLES.SUPER_ADMIN,
        isActive: true,
        mustChangePassword: true,
      });
      console.log(`[seed] Created initial Super Admin (${ENV.seedAdminUsername}). Password change required on first login.`);
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY' || e.errno === 1062) {
        console.log(`[seed] Super Admin already created by concurrent process.`);
      } else {
        throw e;
      }
    }
  } else if (existingAdmin) {
    console.log(`[seed] Super Admin (${existingAdmin.username}) already exists.`);
    if (existingAdmin.lockUntil || existingAdmin.failedLoginAttempts > 0) {
      await User.updateOne(
        { _id: existingAdmin._id },
        { $set: { failedLoginAttempts: 0, lockUntil: null } }
      );
      console.log(`[seed] Reset lockout on Super Admin (${existingAdmin.username}).`);
    }
  }

  console.log('[seed] DATA BANK database seeding complete.');
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  connectDB()
    .then(runSeed)
    .then(() => disconnectDB())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[seed] Failed:', err);
      process.exit(1);
    });
}
