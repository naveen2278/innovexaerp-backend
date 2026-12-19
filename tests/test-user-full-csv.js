import fs from 'node:fs';
import XLSX from 'xlsx';
import { extractPhoneNumbers, normalizePhone } from '../src/utils/normalize.js';

const FIELD_ALIASES = {
  name: ['name', 'company', 'company name', 'business name', 'organization', 'firm', 'firm name', 'companyname'],
  companyCategory: ['category', 'company category', 'segment'],
  industry: ['line of activity', 'activity', 'industry', 'sector', 'vertical', 'business type'],
  businessType: ['business type', 'type'],
  description: ['description', 'about', 'company description'],
  contactPerson: ['contact person', 'contact', 'contact name', 'person', 'owner'],
  designation: ['designation', 'title', 'role', 'position'],
  primaryPhone: [
    'mobile no',
    'mobile',
    'phone',
    'primary phone',
    'phone number',
    'contact number',
    'mobile number',
    'contact no',
    'phone no',
    'tel',
    'phone 1',
    'cell',
    'phone / whatsapp',
    'phone/whatsapp',
    'phone & whatsapp',
    'phone and whatsapp',
    'contact',
    'contacts',
  ],
  secondaryPhone: ['secondary phone', 'alt phone', 'alternative phone', 'phone 2', 'alt contact'],
  whatsappNumber: ['whatsapp', 'whatsapp number', 'wa', 'whatsapp no', 'wa no'],
  email: ["email id's", 'email ids', 'email id', 'email', 'e-mail', 'email address', 'mail', 'mail id', 'mailid', 'emailid'],
  alternativeEmail: ['alt email', 'alternative email', 'email 2'],
  website: ['website', 'url', 'web', 'site', 'website link', 'web url', 'site url', 'domain'],
  linkedinUrl: ['linkedin', 'linkedin url'],
  otherSocialUrl: ['other social', 'social', 'instagram', 'facebook'],
  address: ['address', 'company address', 'street', 'location', 'office address', 'full address', 'addr'],
  city: ['city', 'town'],
  district: ['district'],
  state: ['state', 'province'],
  country: ['country'],
  postalCode: ['postal code', 'pincode', 'pin', 'zip', 'zip code'],
  dataSource: ['source', 'data source'],
  remarks: ['remarks', 'notes', 'comment'],
};

function parseWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = wb.SheetNames[0];
  const sheet = wb.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (!matrix.length) return { headers: [], rows: [] };

  const headerKeywords = [
    'name', 'company', 'address', 'mail', 'email', 'mobile', 'phone', 'contact',
    'activity', 'line of activity', 's.no', 'sl.no', 'sno', 'website', 'city', 'industry'
  ];

  let bestHeaderIndex = 0;
  let bestScore = -1;

  for (let r = 0; r < Math.min(10, matrix.length); r++) {
    const row = matrix[r];
    if (!Array.isArray(row) || !row.length) continue;
    let genericColCount = 0;
    let keywordScore = 0;
    let nonEmptyCount = 0;

    for (const cell of row) {
      const val = String(cell || '').trim().toLowerCase();
      if (!val) continue;
      nonEmptyCount++;
      if (/^column\s*\d+$/i.test(val)) {
        genericColCount++;
      }
      for (const kw of headerKeywords) {
        if (val === kw || val.includes(kw)) {
          keywordScore += 3;
          break;
        }
      }
    }

    const netScore = keywordScore - (genericColCount * 2) + (nonEmptyCount > 1 ? 1 : -5);
    if (netScore > bestScore && keywordScore > 0) {
      bestScore = netScore;
      bestHeaderIndex = r;
    }
  }

  const rawHeaders = matrix[bestHeaderIndex] || [];
  const headers = [];
  const headerIndices = [];

  for (let c = 0; c < rawHeaders.length; c++) {
    const h = String(rawHeaders[c] || '').trim();
    if (h) {
      headers.push(h);
      headerIndices.push(c);
    }
  }

  if (!headers.length && matrix.length > 0) {
    for (let c = 0; c < matrix[0].length; c++) {
      const h = String(matrix[0][c] || '').trim();
      if (h) {
        headers.push(h);
        headerIndices.push(c);
      }
    }
    bestHeaderIndex = 0;
  }

  const rows = [];
  for (let r = bestHeaderIndex + 1; r < matrix.length; r++) {
    const rowArr = matrix[r];
    if (!Array.isArray(rowArr) || !rowArr.length) continue;

    const hasValues = rowArr.some((c) => String(c || '').trim().length > 0);
    if (!hasValues) continue;

    const isRepeatedHeader = rowArr.some((c) => {
      const val = String(c || '').trim().toLowerCase();
      return val === 'name' || val === 'company name' || val === 'mobile no';
    });
    if (isRepeatedHeader) continue;

    const rowObj = {};
    for (let i = 0; i < headers.length; i++) {
      const colIdx = headerIndices[i];
      rowObj[headers[i]] = rowArr[colIdx] !== undefined ? String(rowArr[colIdx]).trim() : '';
    }
    rows.push(rowObj);
  }

  return { headers, rows };
}

function suggestMapping(headers) {
  const mapping = {};
  for (const h of headers) {
    const low = h.trim().toLowerCase();
    for (const [dbField, aliases] of Object.entries(FIELD_ALIASES)) {
      if (low === dbField.toLowerCase() || aliases.includes(low)) {
        if (!mapping[dbField]) mapping[dbField] = h;
        break;
      }
    }
  }
  return mapping;
}

function processRowRecord(raw, mapping, defaultSrc = 'BULK_UPLOAD') {
  const rec = {};
  for (const [dbField, colName] of Object.entries(mapping)) {
    if (colName && raw[colName] !== undefined) rec[dbField] = String(raw[colName]).trim();
  }
  if (!rec.dataSource) rec.dataSource = defaultSrc;
  if (!rec.country) rec.country = 'India';

  // Smart Email handling
  if (rec.email) {
    const rawEmails = String(rec.email)
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\S+@\S+\.\S+$/.test(s));
    if (rawEmails.length > 0) {
      rec.email = rawEmails[0];
      if (rawEmails.length > 1 && !rec.alternativeEmail) {
        rec.alternativeEmail = rawEmails[1];
      }
    }
  }

  // Smart Phone / WhatsApp detection & splitting
  let wasPhoneSplit = false;
  const rawPhone = rec.primaryPhone || '';
  const phones = extractPhoneNumbers(rawPhone);
  if (phones.length > 1) {
    wasPhoneSplit = true;
    rec.primaryPhone = phones[0];
    if (!rec.whatsappNumber) {
      rec.whatsappNumber = phones[1];
    } else if (!rec.secondaryPhone) {
      rec.secondaryPhone = phones[1];
    }
    if (phones.length > 2 && !rec.secondaryPhone) {
      rec.secondaryPhone = phones[2];
    }
  } else if (phones.length === 1) {
    rec.primaryPhone = phones[0];
  }

  if (rec.whatsappNumber) {
    const waNumbers = extractPhoneNumbers(rec.whatsappNumber);
    if (waNumbers.length) rec.whatsappNumber = waNumbers[0];
  }

  return { rec, wasPhoneSplit };
}

// Read the user prompt from transcript to get full CSV text
const transcript = fs.readFileSync('C:/Users/Naveen S/.gemini/antigravity/brain/fc8d6ab5-f459-42bd-9fa5-27d6fe2badb9/.system_generated/logs/transcript.jsonl', 'utf8');
const lines = transcript.split('\n');
let lastUserContent = '';
for (const l of lines) {
  if (!l.trim()) continue;
  try {
    const p = JSON.parse(l);
    if (p.type === 'USER_INPUT' && p.content) {
      lastUserContent = p.content;
    }
  } catch {}
}

const csvStart = lastUserContent.indexOf('Column 1,Column 2');
if (csvStart !== -1) {
  const userCsv = lastUserContent.slice(csvStart);
  console.log('Found user CSV in transcript, length:', userCsv.length);
  const { headers, rows } = parseWorkbook(Buffer.from(userCsv));
  console.log('Detected Headers:', headers);
  console.log('Detected Rows:', rows.length);
  const mapping = suggestMapping(headers);
  console.log('Suggested Mapping:', mapping);

  let valid = 0;
  let invalid = 0;
  let phoneSplit = 0;
  const invalidReasons = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const raw = rows[idx];
    const { rec, wasPhoneSplit } = processRowRecord(raw, mapping, 'BULK_UPLOAD');
    if (wasPhoneSplit) phoneSplit++;

    const errors = [];
    if (!rec.name || rec.name.length < 2) errors.push('Company Name is required');
    if (rec.email && !/^\S+@\S+\.\S+$/.test(rec.email)) errors.push(`Invalid email: ${rec.email}`);
    if (rec.primaryPhone && normalizePhone(rec.primaryPhone).length < 7) errors.push(`Invalid phone: ${rec.primaryPhone}`);

    if (errors.length) {
      invalid++;
      invalidReasons.push({ row: idx + 1, name: rec.name, errors });
    } else {
      valid++;
    }
  }

  console.log(`TOTAL ROWS: ${rows.length} | VALID: ${valid} | INVALID: ${invalid} | PHONE AUTO-SPLIT: ${phoneSplit}`);
  if (invalidReasons.length) {
    console.log('Invalid reasons sample:', invalidReasons.slice(0, 10));
  }
} else {
  console.log('Could not find user CSV in transcript');
}
