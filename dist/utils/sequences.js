import { Client, Company, Employee, JobRequest, TokenSequence } from '../models/index.js';

export async function nextSequence(key, extra = {}, session = null) {
  const opts = { upsert: true, new: true, setDefaultsOnInsert: true };
  if (session) opts.session = session;
  const doc = await TokenSequence.findOneAndUpdate(
    { key },
    { $inc: { lastSerial: 1 }, $setOnInsert: extra },
    opts
  );
  return doc.lastSerial;
}

export async function syncTableMaxSequence(prefix) {
  try {
    let code = null;
    const numericSort = { locale: 'en_US', numericOrdering: true };
    if (prefix === 'DB') {
      const top = await Company.findOne({ dataCode: /^DB-/ })
        .collation(numericSort)
        .sort({ dataCode: -1 })
        .select('dataCode')
        .lean();
      code = top?.dataCode;
    } else if (prefix === 'EMP') {
      const top = await Employee.findOne({ employeeCode: /^EMP-/ })
        .collation(numericSort)
        .sort({ employeeCode: -1 })
        .select('employeeCode')
        .lean();
      code = top?.employeeCode;
    } else if (prefix === 'CLI') {
      const top = await Client.findOne({ clientCode: /^CLI-/ })
        .collation(numericSort)
        .sort({ clientCode: -1 })
        .select('clientCode')
        .lean();
      code = top?.clientCode;
    } else if (prefix === 'JR') {
      const top = await JobRequest.findOne({ requestCode: /^JR-/ })
        .collation(numericSort)
        .sort({ requestCode: -1 })
        .select('requestCode')
        .lean();
      code = top?.requestCode;
    }

    if (code) {
      const m = code.match(new RegExp(`^${prefix}-(\\d+)`));
      if (m) {
        const maxNum = parseInt(m[1], 10);
        const seq = await TokenSequence.findOne({ key: `CODE-${prefix}` }).lean();
        if (!seq || (seq.lastSerial || 0) < maxNum) {
          await TokenSequence.findOneAndUpdate(
            { key: `CODE-${prefix}` },
            { $set: { lastSerial: maxNum } },
            { upsert: true }
          );
        }
        return maxNum;
      }
    }
  } catch (err) {
    console.warn(`[sequence] syncTableMaxSequence note for ${prefix}:`, err.message);
  }
  return 0;
}

export async function nextCode(prefix, pad = 4, session = null) {
  await syncTableMaxSequence(prefix);
  const n = await nextSequence(`CODE-${prefix}`, {}, session);
  return `${prefix}-${String(n).padStart(pad, '0')}`;
}

export async function previewNextCode(prefix, pad = 4) {
  const tableMax = await syncTableMaxSequence(prefix);
  const doc = await TokenSequence.findOne({ key: `CODE-${prefix}` }).lean();
  const current = Math.max(doc?.lastSerial || 0, tableMax);
  return `${prefix}-${String(current + 1).padStart(pad, '0')}`;
}

export async function nextTokenNumber(date = new Date(), session = null) {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const mm = String(month).padStart(2, '0');
  const key = `TOKEN-${year}-${mm}`;
  const serial = await nextSequence(key, { year, month }, session);
  // At least 3 digits; continues past 999 without truncation (e.g., IN-1000-11-2026)
  const serialStr = String(serial).padStart(3, '0');
  return {
    tokenNo: `IN-${serialStr}-${mm}-${year}`,
    year,
    month,
    serial,
  };
}

export async function previewNextTokenNumber(date = new Date()) {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const mm = String(month).padStart(2, '0');
  const key = `TOKEN-${year}-${mm}`;
  const doc = await TokenSequence.findOne({ key }).lean();
  const next = (doc?.lastSerial || 0) + 1;
  return `IN-${String(next).padStart(3, '0')}-${mm}-${year}`;
}
