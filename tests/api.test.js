import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { ENV } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { runSeed } from '../src/scripts/seed.js';
import { Company, Employee, Token, Client, Reference } from '../src/models/index.js';

function getAtlasTestUri() {
  const parsed = new URL(ENV.mongoUri);
  parsed.pathname = '/innovexaerp_test';
  return parsed.toString();
}

const TEST_URI = process.env.TEST_MONGODB_URI || getAtlasTestUri();
let server;
let baseUrl;

class ApiClient {
  constructor() {
    this.cookie = '';
    this.csrf = '';
  }
  async req(method, path, body = null, isForm = false) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && !['GET', 'HEAD'].includes(method)) headers['X-CSRF-Token'] = this.csrf;
    let payload = undefined;
    if (body && !isForm) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    } else if (body && isForm) {
      payload = body;
    }
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
    const setCookies = res.headers.getSetCookie?.() || [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      if (pair.startsWith('databank_sid=')) this.cookie = pair;
    }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    if (data?.data?.csrfToken) this.csrf = data.data.csrfToken;
    return { status: res.status, data };
  }
}

before(async () => {
  await connectDB(TEST_URI);
  await mongoose.connection.db.dropDatabase();
  await runSeed();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db.dropDatabase();
  }
  await disconnectDB();
});

describe('DATA BANK ERP End-to-End API Verification', () => {
  const admin = new ApiClient();
  const tele = new ApiClient();
  const mkt = new ApiClient();
  let teleEmpId;
  let mktEmpId;
  let companyIds = [];
  let teleTokenId;
  let mktTokenId;

  test('1. Super Admin login, forced password change, and live dashboard', async () => {
    const loginRes = await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.data.user.role, 'SUPER_ADMIN');
    assert.equal(loginRes.data.data.user.mustChangePassword, true);

    const cpRes = await admin.req('POST', '/api/auth/change-password', {
      currentPassword: 'admin123',
      newPassword: 'NewAdminPassword!2026',
    });
    assert.equal(cpRes.status, 200);
    assert.equal(cpRes.data.data.user.mustChangePassword, false);

    const dash = await admin.req('GET', '/api/dashboard/super-admin');
    assert.equal(dash.status, 200);
    assert.equal(Object.keys(dash.data.data.cards).length, 16);
  });

  test('2. Create Telecalling and Marketing employees with auto EMP IDs and verify RBAC isolation', async () => {
    const r1 = await admin.req('POST', '/api/employees', {
      fullName: 'Telecaller One',
      username: 'tele1',
      temporaryPassword: 'TempPassword1',
      email: 'tele1@innovexa.in',
      mobile: '9876543210',
      role: 'TELECALLING',
      departmentCode: 'TELECALLING',
      designationCode: 'TELECALLING_EXEC',
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.data.data.employeeCode, 'EMP-0001');
    teleEmpId = r1.data.data.id;

    const r2 = await admin.req('POST', '/api/employees', {
      fullName: 'Marketer One',
      username: 'mkt1',
      temporaryPassword: 'TempPassword1',
      email: 'mkt1@innovexa.in',
      mobile: '9876543211',
      role: 'MARKETING',
      departmentCode: 'MARKETING',
      designationCode: 'MARKETING_EXEC',
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.data.data.employeeCode, 'EMP-0002');
    mktEmpId = r2.data.data.id;

    // Login as Telecalling & verify cannot reach Super Admin endpoints
    const tLogin = await tele.req('POST', '/api/auth/login', { username: 'tele1', password: 'TempPassword1' });
    assert.equal(tLogin.status, 200);
    assert.equal(tLogin.data.data.user.role, 'TELECALLING');

    const forbiddenDash = await tele.req('GET', '/api/dashboard/super-admin');
    assert.equal(forbiddenDash.status, 403);
    const forbiddenEmp = await tele.req('GET', '/api/employees');
    assert.equal(forbiddenEmp.status, 403);

    // Login as Marketing
    const mLogin = await mkt.req('POST', '/api/auth/login', { username: 'mkt1', password: 'TempPassword1' });
    assert.equal(mLogin.status, 200);
    assert.equal(mLogin.data.data.user.role, 'MARKETING');
  });

  test('3. Data Bank CRUD, CSV import with validation, duplicates, and error report', async () => {
    const c1 = await admin.req('POST', '/api/data-bank', {
      name: 'Acme Industries Pvt Ltd',
      contactPerson: 'R. Kumar',
      primaryPhone: '9800000001',
      whatsappNumber: '9800000001',
      email: 'info@acme.com',
      website: 'https://www.acme.com',
      industry: 'MANUFACTURING',
      city: 'Hyderabad',
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.data.data.dataCode, 'DB-0001');
    companyIds.push(c1.data.data.id);

    // Duplicate check triggers 409 on normalized name/phone
    const dupRes = await admin.req('POST', '/api/data-bank', {
      name: 'Acme Industries',
      primaryPhone: '9800000001',
    });
    assert.equal(dupRes.status, 409);

    // CSV import with 2 valid rows, 1 duplicate row, 1 invalid row
    const csvContent = [
      'Company Name,Contact Person,Phone,Email,Website,City',
      'Sunrise Traders,A. Rao,9800000002,hi@sunrise.in,sunrise.in,Hyderabad',
      'Bluewave Tech,S. Nair,9800000003,bd@bluewave.io,bluewave.io,Vizag',
      'Acme Industries,Dup User,9800000001,dup@acme.com,acme.com,Hyderabad',
      ',Missing Name,123,not-an-email,bad,City',
    ].join('\n');

    const fd = new FormData();
    fd.append('file', new Blob([csvContent], { type: 'text/csv' }), 'sample.csv');
    const imp = await admin.req('POST', '/api/data-bank/import', fd, true);
    assert.equal(imp.status, 201);
    assert.equal(imp.data.data.summary.totalRows, 4);
    assert.equal(imp.data.data.summary.importedCount, 2);
    assert.equal(imp.data.data.summary.duplicateCount, 1);
    assert.equal(imp.data.data.summary.invalidCount, 1);

    const errReport = await admin.req('GET', `/api/data-bank/import/${imp.data.data.batchId}/errors?format=csv`);
    assert.equal(errReport.status, 200);
    assert.ok(String(errReport.data).includes('INVALID'));

    const allCompanies = await admin.req('GET', '/api/data-bank');
    assert.equal(allCompanies.data.data.length, 3);
    companyIds = allCompanies.data.data.map((c) => c.id);
  });

  test('4. Token generation IN-001-MM-YYYY, concurrent rule, Telecalling 4 outcomes & Marketing workflow', async () => {
    const tk1 = await admin.req('POST', '/api/tokens', {
      assignmentName: 'Hyd Telecalling Batch',
      role: 'TELECALLING',
      employeeId: teleEmpId,
      companyIds,
      priority: 'HIGH',
    });
    assert.equal(tk1.status, 201);
    assert.match(tk1.data.data.tokenNo, /^IN-001-\d{2}-\d{4}$/);
    teleTokenId = tk1.data.data.id;

    // Concurrent assignment conflict for same role (TELECALLING)
    const conflict = await admin.req('POST', '/api/tokens', {
      role: 'TELECALLING',
      employeeId: teleEmpId,
      companyIds: [companyIds[0]],
    });
    assert.equal(conflict.status, 409);

    // Separate Marketing assignment on same companies IS allowed
    const tk2 = await admin.req('POST', '/api/tokens', {
      assignmentName: 'Hyd Marketing Batch',
      role: 'MARKETING',
      employeeId: mktEmpId,
      companyIds: [companyIds[0]],
    });
    assert.equal(tk2.status, 201);
    assert.match(tk2.data.data.tokenNo, /^IN-002-\d{2}-\d{4}$/);
    mktTokenId = tk2.data.data.id;

    // Telecalling outcomes: Confirm, Reschedule (stays Pending), References
    const aConfirm = await tele.req('POST', '/api/telecalling/activities', {
      tokenId: teleTokenId,
      companyId: companyIds[0],
      statusCode: 'CONNECTED',
      remarkCode: 'CONFIRM',
      confirmDetails: { projectInterest: 'WEB_APP', clientType: 'INTERESTED', details: 'Needs ERP' },
    });
    assert.equal(aConfirm.status, 201);
    assert.ok(aConfirm.data.data.client);

    const aResched = await tele.req('POST', '/api/telecalling/activities', {
      tokenId: teleTokenId,
      companyId: companyIds[1],
      statusCode: 'CALLED',
      remarkCode: 'RESCHEDULE',
      rescheduleDetails: { rescheduleDate: '2026-11-25', rescheduleTime: '11:00', reason: 'Callback requested' },
    });
    assert.equal(aResched.status, 201);
    assert.equal(aResched.data.data.record.workStatus, 'PENDING');
    assert.ok(aResched.data.data.followup);

    const aRefs = await tele.req('POST', '/api/telecalling/activities', {
      tokenId: teleTokenId,
      companyId: companyIds[2],
      statusCode: 'CONNECTED',
      remarkCode: 'REFERENCES',
      references: [{ referencePersonName: 'K. Verma', companyName: 'Verma Exports', phone: '9811122233' }],
    });
    assert.equal(aRefs.status, 201);
    assert.equal(aRefs.data.data.references.length, 1);

    // Progress: 2 completed out of 3 (rescheduled stays pending)
    const prog = await admin.req('GET', `/api/tokens/${teleTokenId}/progress`);
    assert.equal(prog.data.data.completedRecords, 2);
    assert.equal(prog.data.data.pendingRecords, 1);

    // Super Admin converts reference to Data Bank record
    const refId = aRefs.data.data.references[0]._id;
    const conv = await admin.req('POST', `/api/references/${refId}/convert`);
    assert.equal(conv.status, 201);
    assert.equal(conv.data.data.company.dataSource, 'REFERENCE');

    // Marketing activity updates stats and does not create duplicate client for same company
    const mAct = await mkt.req('POST', '/api/marketing/activities', {
      tokenId: mktTokenId,
      companyId: companyIds[0],
      contactMethod: 'EMAIL',
      statusCode: 'INTERESTED',
      discussionSummary: 'Sent deck and pricing',
      nextFollowupDate: '2026-11-28',
    });
    assert.equal(mAct.status, 201);

    // Verify zero duplicate clients & dashboard numbers equal live MySQL counts
    const [dbClients, dbCompanies, dbTokens, dbRefs, dbEmps] = await Promise.all([
      Client.countDocuments({ deletedAt: null }),
      Company.countDocuments({ deletedAt: null }),
      Token.countDocuments({}),
      Reference.countDocuments({}),
      Employee.countDocuments({ deletedAt: null }),
    ]);
    assert.equal(dbClients, 2); // 1 interested pre-client + 1 rescheduled follow-up pre-client
    const dash = await admin.req('GET', '/api/dashboard/super-admin');
    assert.equal(dash.data.data.cards.totalDataBankRecords, dbCompanies);
    assert.equal(dash.data.data.cards.totalTokensGenerated, dbTokens);
    assert.equal(dash.data.data.cards.totalReferences, dbRefs);
    assert.equal(dash.data.data.cards.totalEmployees, dbEmps);

    // Restore admin password to default 'admin123' so dev/local login always works
    await admin.req('POST', '/api/auth/change-password', {
      currentPassword: 'NewAdminPassword!2026',
      newPassword: 'admin123',
    });
  });

  test('5. Public Data Entry registration creates Job Request for Super Admin review', async () => {
    const pub = new ApiClient();
    const regRes = await pub.req('POST', '/api/job-requests/register', {
      fullName: 'Arun DataEntry',
      mobile: '9876501234',
      email: 'arun.de@example.com',
      preferredRole: 'DATA_ENTRY',
      qualification: 'B.Sc',
      experience: '1 Year',
      country: 'India',
      state: 'Tamil Nadu',
      district: 'Chennai',
      postalCode: '600020',
      city: 'Adyar',
      skills: 'Excel, Fast Typing',
    });
    assert.equal(regRes.status, 201);
    assert.match(regRes.data.data.jobRequest.requestCode, /^JR-\d{4}$/);
    assert.equal(regRes.data.data.jobRequest.postalCode, '600020');
    assert.ok(regRes.data.data.emailDelivery);
    assert.equal(regRes.data.data.emailDelivery.to, 'arun.de@example.com');

    const pinRes = await pub.req('GET', '/api/locations/pincode/600020');
    assert.equal(pinRes.status, 200);
    assert.equal(pinRes.data.data.state, 'Tamil Nadu');
    assert.equal(pinRes.data.data.district, 'Chennai');

    const listRes = await admin.req('GET', '/api/job-requests');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.data.length, 1);
    const reqId = listRes.data.data[0].id;

    const patchRes = await admin.req('PATCH', `/api/job-requests/${reqId}`, {
      status: 'APPROVED',
      adminRemarks: 'Selected for data entry',
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.data.jobRequest.status, 'APPROVED');
    assert.match(patchRes.data.data.jobRequest.convertedEmployeeCode, /^EMP-\d{4}$/);
    const tempEmp = patchRes.data.data.employee;
    assert.equal(tempEmp.employmentType, 'TEMPORARY');
    assert.ok(tempEmp.username);
    assert.ok(tempEmp.temporaryPassword);
    assert.ok(patchRes.data.data.emailDelivery);

    // Temporary Employee can log in without forced password change, and cannot change password
    const tempClient = new ApiClient();
    const tempLogin = await tempClient.req('POST', '/api/auth/login', {
      username: tempEmp.username,
      password: tempEmp.temporaryPassword,
    });
    assert.equal(tempLogin.status, 200);
    assert.equal(tempLogin.data.data.user.mustChangePassword, false);
    assert.equal(tempLogin.data.data.user.canChangePassword, false);
    assert.equal(tempLogin.data.data.employee.employmentType, 'TEMPORARY');

    const lockPwRes = await tempClient.req('POST', '/api/auth/change-password', {
      currentPassword: tempEmp.temporaryPassword,
      newPassword: 'BlockedNewPassword1!',
    });
    assert.equal(lockPwRes.status, 403);
    assert.equal(lockPwRes.data.error.code, 'PASSWORD_CHANGE_LOCKED');

    // Second registration rejected and deleted sends notification email to applicant
    const reg2Res = await pub.req('POST', '/api/job-requests/register', {
      fullName: 'Second Applicant',
      mobile: '9876509999',
      email: 'second.applicant@example.com',
      preferredRole: 'DATA_ENTRY',
      country: 'India',
      state: 'Tamil Nadu',
      district: 'Chennai',
    });
    assert.equal(reg2Res.status, 201);
    const req2Id = reg2Res.data.data.jobRequest.id;

    const rejRes = await admin.req('PATCH', `/api/job-requests/${req2Id}`, {
      status: 'REJECTED',
      adminRemarks: 'Position currently filled',
    });
    assert.equal(rejRes.status, 200);
    assert.equal(rejRes.data.data.emailDelivery?.to, 'second.applicant@example.com');

    const delRes = await admin.req('DELETE', `/api/job-requests/${req2Id}`);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.data.emailDelivery?.to, 'second.applicant@example.com');

    const rolesRes = await admin.req('GET', '/api/roles');
    assert.equal(rolesRes.status, 200);
    assert.ok(rolesRes.data.data.some((r) => r.code === 'DATA_ENTRY'));

    const deEmpRes = await admin.req('POST', '/api/employees', {
      fullName: 'Data Entry One',
      username: 'de1',
      temporaryPassword: 'TempPassword1',
      email: 'de1@innovexa.in',
      mobile: '9876543219',
      role: 'DATA_ENTRY',
      employmentType: 'TEMPORARY',
      departmentCode: 'DATA_ENTRY',
      designationCode: 'DATA_ENTRY_EXEC',
    });
    assert.equal(deEmpRes.status, 201);
    assert.equal(deEmpRes.data.data.role, 'DATA_ENTRY');
    assert.equal(deEmpRes.data.data.employmentType, 'TEMPORARY');

    const tempList = await admin.req('GET', '/api/employees?employmentType=TEMPORARY');
    assert.equal(tempList.status, 200);
    assert.ok(tempList.data.data.some((e) => e.employeeCode === deEmpRes.data.data.employeeCode));

    // DATA_ENTRY dashboard, multi-source manual entry, scoped counts, edit, and bulk CSV upload
    const deDashEmpty = await tempClient.req('GET', '/api/data-bank/dashboard');
    assert.equal(deDashEmpty.status, 200);
    assert.equal(deDashEmpty.data.data.cards.totalEntered, 0);

    const deListEmpty = await tempClient.req('GET', '/api/data-bank');
    assert.equal(deListEmpty.status, 200);
    assert.equal(deListEmpty.data.meta.counts.database, 0);

    const deCreateRes = await tempClient.req('POST', '/api/data-bank', {
      name: 'Maps Lead Co',
      contactPerson: 'Karthik',
      primaryPhone: '9884011223',
      dataSource: 'GOOGLE_MAPS',
      country: 'India',
      state: 'Tamil Nadu',
      district: 'Chennai',
    });
    assert.equal(deCreateRes.status, 201);
    assert.equal(deCreateRes.data.data.dataSource, 'GOOGLE_MAPS');

    const deEditRes = await tempClient.req('PATCH', `/api/data-bank/${deCreateRes.data.data.id}`, {
      city: 'Adyar',
    });
    assert.equal(deEditRes.status, 200);

    const csvFd = new FormData();
    csvFd.append(
      'file',
      new Blob(['Company Name,Mobile No,City\nIndiaMART Vendor,9884022334,Coimbatore\n'], { type: 'text/csv' }),
      'vendors.csv'
    );
    csvFd.append('dataSource', 'INDIAMART');
    const deImportRes = await tempClient.req('POST', '/api/data-bank/import', csvFd, true);
    assert.equal(deImportRes.status, 201);
    assert.equal(deImportRes.data.data.summary.importedCount, 1);

    const deDashFinal = await tempClient.req('GET', '/api/data-bank/dashboard');
    assert.equal(deDashFinal.status, 200);
    assert.equal(deDashFinal.data.data.cards.totalEntered, 2);
  });
});
