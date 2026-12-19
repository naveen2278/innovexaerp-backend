import { Router } from 'express';
import XLSX from 'xlsx';
import PDFDocument from 'pdfkit';
import {
  Client,
  ClientFollowup,
  Employee,
  MarketingActivity,
  Reference,
  ROLES,
  TelecallingActivity,
  Token,
  TokenAssignment,
} from '../models/index.js';
import { requireAuth, requirePermission } from '../middleware/auth.middleware.js';
import { AppError, asyncHandler, ok } from '../utils/response.js';
import { getDateRangeFilter, sanitizeCellForExport } from '../utils/normalize.js';
import { logActivity } from '../utils/audit.js';

const router = Router();
router.use(requireAuth);

function sendExport(req, res, title, rows, format) {
  const safeRows = rows.map((r) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k, sanitizeCellForExport(v)]))
  );

  if (format === 'csv' || format === 'xlsx') {
    const ws = XLSX.utils.json_to_sheet(safeRows.length ? safeRows : [{ Info: 'No records found' }]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, title.slice(0, 31));
    if (format === 'xlsx') {
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${title.toLowerCase().replace(/\s+/g, '-')}.xlsx"`);
      return res.send(buf);
    }
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${title.toLowerCase().replace(/\s+/g, '-')}.csv"`);
    return res.send(csv);
  }

  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${title.toLowerCase().replace(/\s+/g, '-')}.pdf"`);
    const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
    doc.pipe(res);
    doc.fontSize(18).fillColor('#1e3a8a').text(`DATA BANK — ${title}`, { align: 'left' });
    doc.fontSize(9).fillColor('#64748b').text(`Generated: ${new Date().toISOString()} | Records: ${rows.length}`);
    doc.moveDown(0.8);

    if (!rows.length) {
      doc.fontSize(11).fillColor('#334155').text('No matching records found for the selected filters.');
    } else {
      const cols = Object.keys(rows[0]);
      const colW = Math.floor((doc.page.width - 72) / cols.length);
      let y = doc.y;
      doc.fontSize(8.5).fillColor('#0f172a');
      cols.forEach((c, idx) => doc.text(c, 36 + idx * colW, y, { width: colW - 4, ellipsis: true }));
      y += 16;
      doc.moveTo(36, y).lineTo(doc.page.width - 36, y).strokeColor('#cbd5e1').stroke();
      y += 6;

      for (const row of rows.slice(0, 200)) {
        if (y > doc.page.height - 55) {
          doc.addPage();
          y = 40;
        }
        doc.fontSize(8).fillColor('#334155');
        cols.forEach((c, idx) => {
          doc.text(String(row[c] ?? ''), 36 + idx * colW, y, { width: colW - 4, ellipsis: true });
        });
        y += 16;
      }
    }
    doc.end();
    return undefined;
  }

  return ok(res, rows);
}

router.get(
  '/:type',
  requirePermission('reports', 'view'),
  asyncHandler(async (req, res) => {
    const { type } = req.params;
    const format = ['csv', 'xlsx', 'pdf'].includes(req.query.format) ? req.query.format : 'json';
    const dateRange = getDateRangeFilter(req.query);
    const createdAtFilter = dateRange ? { createdAt: dateRange } : {};
    const isSuper = req.user.role === ROLES.SUPER_ADMIN;
    const empScope = isSuper ? req.query.employeeId || null : String(req.employee._id);
    const roleFilter = [ROLES.TELECALLING, ROLES.MARKETING].includes(req.query.role) ? req.query.role : null;

    let rows = [];
    let title = 'Report';

    if (type === 'employees') {
      title = 'Employee Performance Report';
      const empFilter = {
        deletedAt: null,
        ...(empScope ? { _id: empScope } : {}),
        ...(roleFilter ? { role: roleFilter } : {}),
      };
      const emps = await Employee.find(empFilter).lean();
      rows = await Promise.all(
        emps.map(async (e) => {
          const assigns = await TokenAssignment.find({ employeeId: e._id, active: true }).populate('tokenId').lean();
          const active = assigns.filter((a) => a.tokenId && a.tokenId.status !== 'CANCELLED');
          const assigned = active.reduce((s, a) => s + (a.tokenId.totalRecords || 0), 0);
          const completed = active.reduce((s, a) => s + (a.tokenId.completedRecords || 0), 0);
          const pending = active.reduce((s, a) => s + (a.tokenId.pendingRecords || 0), 0);
          const [interested, followups, references] = await Promise.all([
            Client.countDocuments({ assignedEmployeeId: e._id, deletedAt: null, ...createdAtFilter }),
            ClientFollowup.countDocuments({ assignedEmployeeId: e._id, ...createdAtFilter }),
            Reference.countDocuments({ sourceEmployeeId: e._id, ...createdAtFilter }),
          ]);
          return {
            EmployeeID: e.employeeCode,
            Name: e.fullName,
            Role: e.role,
            Status: e.status,
            AssignedTokens: active.length,
            AssignedRecords: assigned,
            CompletedRecords: completed,
            PendingRecords: pending,
            CompletionPct: assigned ? `${Math.round((completed / assigned) * 100)}%` : '0%',
            InterestedClients: interested,
            FollowUps: followups,
            References: references,
          };
        })
      );
    } else if (type === 'telecalling') {
      title = 'Telecalling Report';
      const empFilter = { deletedAt: null, role: ROLES.TELECALLING, ...(empScope ? { _id: empScope } : {}) };
      const emps = await Employee.find(empFilter).lean();
      rows = await Promise.all(
        emps.map(async (e) => {
          const base = { employeeId: e._id, ...createdAtFilter };
          const [totalCalls, confirmed, notRequired, rescheduled, references, interested] = await Promise.all([
            TelecallingActivity.countDocuments(base),
            TelecallingActivity.countDocuments({ ...base, remarkCode: 'CONFIRM' }),
            TelecallingActivity.countDocuments({ ...base, remarkCode: 'NOT_REQUIRED' }),
            TelecallingActivity.countDocuments({ ...base, remarkCode: 'RESCHEDULE' }),
            Reference.countDocuments({ sourceEmployeeId: e._id, ...createdAtFilter }),
            Client.countDocuments({ assignedEmployeeId: e._id, deletedAt: null, ...createdAtFilter }),
          ]);
          return {
            EmployeeID: e.employeeCode,
            Name: e.fullName,
            TotalCalls: totalCalls,
            Confirmed: confirmed,
            NotRequired: notRequired,
            Rescheduled: rescheduled,
            References: references,
            InterestedClients: interested,
          };
        })
      );
    } else if (type === 'marketing') {
      title = 'Marketing Report';
      const empFilter = { deletedAt: null, role: ROLES.MARKETING, ...(empScope ? { _id: empScope } : {}) };
      const emps = await Employee.find(empFilter).lean();
      rows = await Promise.all(
        emps.map(async (e) => {
          const base = { employeeId: e._id, ...createdAtFilter };
          const [totalActivities, companiesContacted, interested, meetings, followups, converted] = await Promise.all([
            MarketingActivity.countDocuments(base),
            MarketingActivity.distinct('companyId', base),
            MarketingActivity.countDocuments({ ...base, statusCode: 'INTERESTED' }),
            MarketingActivity.countDocuments({ ...base, statusCode: 'MEETING_SCHEDULED' }),
            ClientFollowup.countDocuments({ assignedEmployeeId: e._id, sourceType: 'MARKETING', ...createdAtFilter }),
            Client.countDocuments({ assignedEmployeeId: e._id, category: 'CONVERTED', deletedAt: null, ...createdAtFilter }),
          ]);
          return {
            EmployeeID: e.employeeCode,
            Name: e.fullName,
            TotalActivities: totalActivities,
            CompaniesContacted: companiesContacted.length,
            InterestedCompanies: interested,
            MeetingsScheduled: meetings,
            FollowUps: followups,
            ConvertedClients: converted,
          };
        })
      );
    } else if (type === 'tokens') {
      title = 'Token Assignment Report';
      const assignFilter = {
        active: true,
        ...(empScope ? { employeeId: empScope } : {}),
        ...(roleFilter ? { role: roleFilter } : {}),
      };
      const assigns = await TokenAssignment.find(assignFilter)
        .populate('employeeId', 'employeeCode fullName role')
        .populate('tokenId')
        .sort({ createdAt: -1 })
        .lean();
      rows = assigns
        .filter((a) => a.tokenId && (!req.query.status || a.tokenId.status === req.query.status))
        .map((a) => {
          const t = a.tokenId;
          const pct = t.totalRecords > 0 ? Math.round((t.completedRecords / t.totalRecords) * 100) : 0;
          return {
            TokenNumber: t.tokenNo,
            Employee: a.employeeId?.fullName || '',
            Role: a.role,
            AssignmentDate: new Date(a.assignmentDate).toISOString().slice(0, 10),
            TotalRecords: t.totalRecords,
            CompletedRecords: t.completedRecords,
            PendingRecords: t.pendingRecords,
            CompletionPct: `${pct}%`,
            Status: t.status,
          };
        });
    } else if (type === 'clients') {
      title = 'Client Pipeline Report';
      const cFilter = {
        deletedAt: null,
        ...createdAtFilter,
        ...(empScope ? { assignedEmployeeId: empScope } : {}),
        ...(req.query.status ? { category: req.query.status } : {}),
      };
      const clients = await Client.find(cFilter)
        .populate('assignedEmployeeId', 'employeeCode fullName')
        .populate('sourceTokenId', 'tokenNo')
        .sort({ createdAt: -1 })
        .lean();
      rows = clients.map((c) => ({
        ClientID: c.clientCode,
        CompanyName: c.companyName,
        ContactPerson: c.contactPerson,
        Phone: c.phone,
        Email: c.email,
        Category: c.category,
        ProjectType: c.projectType,
        Budget: c.estimatedBudget,
        AssignedEmployee: c.assignedEmployeeId?.fullName || '',
        SourceToken: c.sourceTokenId?.tokenNo || '',
        CreatedDate: new Date(c.createdAt).toISOString().slice(0, 10),
      }));
    } else {
      throw new AppError(404, 'UNKNOWN_REPORT', `Unknown report type "${type}"`);
    }

    if (format !== 'json') {
      await logActivity({
        req,
        action: 'EXPORT_REPORT',
        module: 'reports',
        description: `Exported ${title} as ${format.toUpperCase()} (${rows.length} rows)`,
      });
    }
    return sendExport(req, res, title, rows, format);
  })
);

export default router;
