export function normalizeCompanyName(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\b(pvt|private|ltd|limited|inc|incorporated|llp|llc|corp|corporation|co|company)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizePhone(phone = '') {
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('91')) return digits.slice(-10);
  if (digits.length > 10 && digits.startsWith('0')) return digits.slice(-10);
  return digits;
}

export function extractPhoneNumbers(raw) {
  if (!raw) return [];
  const str = String(raw).trim();
  if (!str) return [];
  // Split on delimiters: comma, slash, backslash, semicolon, pipe, newlines, "and", "&", or " - "
  const parts = str
    .split(/[,/;|\\\n\r]+|\s+and\s+|\s*&\s*|\s+-\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const numbers = [];
  for (const part of parts) {
    // Check if the part itself has multiple 10-digit / international sequences separated by whitespace
    const matches = part.match(/(?:\+?91[\s-]*)?[6-9]\d{9}|\b\d{7,13}\b/g);
    if (matches && matches.length > 1) {
      for (const m of matches) {
        const clean = m.trim();
        if (clean && !numbers.includes(clean)) numbers.push(clean);
      }
    } else {
      const digitsOnly = part.replace(/\D/g, '');
      if (/^[6-9]\d{19}$/.test(digitsOnly) || /^[6-9]\d{29}$/.test(digitsOnly)) {
        for (let i = 0; i < digitsOnly.length; i += 10) {
          const chunk = digitsOnly.slice(i, i + 10);
          if (chunk && !numbers.includes(chunk)) numbers.push(chunk);
        }
      } else if (!numbers.includes(part)) {
        numbers.push(part);
      }
    }
  }
  return numbers;
}

export function normalizeEmail(email = '') {
  return String(email).trim().toLowerCase();
}

export function normalizeDomain(url = '') {
  const raw = String(url).trim().toLowerCase();
  if (!raw) return '';
  try {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const u = new URL(withProto);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return raw.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].trim();
  }
}

export function sanitizeCellForExport(val) {
  if (val == null) return '';
  const s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) return `'${s}`;
  return s;
}

export function stripNoSqlOperators(value) {
  if (Array.isArray(value)) return value.map(stripNoSqlOperators);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('$') || k.includes('.')) continue;
      clean[k] = stripNoSqlOperators(v);
    }
    return clean;
  }
  return value;
}

export function parsePagination(query = {}) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(1000, Math.max(1, Number(query.pageSize) || 25));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function getDateRangeFilter(query = {}) {
  const { range, startDate, endDate } = query;
  const now = new Date();
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
  const endOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

  if (range === 'today') return { $gte: startOfDay(now), $lte: endOfDay(now) };
  if (range === 'yesterday') {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    return { $gte: startOfDay(y), $lte: endOfDay(y) };
  }
  if (range === '7d') {
    const d = new Date(now);
    d.setDate(d.getDate() - 6);
    return { $gte: startOfDay(d), $lte: endOfDay(now) };
  }
  if (range === '30d') {
    const d = new Date(now);
    d.setDate(d.getDate() - 29);
    return { $gte: startOfDay(d), $lte: endOfDay(now) };
  }
  if (range === 'month') {
    return { $gte: new Date(now.getFullYear(), now.getMonth(), 1), $lte: endOfDay(now) };
  }
  if (startDate || endDate) {
    const f = {};
    if (startDate) f.$gte = startOfDay(new Date(startDate));
    if (endDate) f.$lte = endOfDay(new Date(endDate));
    return f;
  }
  return null;
}

export function computeFollowupDisplayStatus(fu) {
  if (!fu) return 'SCHEDULED';
  if (fu.statusCode === 'COMPLETED' || fu.statusCode === 'CANCELLED') return fu.statusCode;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  const sched = new Date(fu.scheduledDate);
  if (sched < todayStart) return 'OVERDUE';
  if (sched >= todayStart && sched <= todayEnd) return 'DUE_TODAY';
  return fu.statusCode || 'SCHEDULED';
}
