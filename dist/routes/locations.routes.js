import { Router } from 'express';
import { AppError, asyncHandler, ok } from '../utils/response.js';

const router = Router();
const pincodeCache = new Map();
const districtCache = new Map();

function cleanDistrictQuery(district = '') {
  return String(district)
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchJsonWithTimeout(url, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

router.get(
  '/pincode/:code',
  asyncHandler(async (req, res) => {
    const code = String(req.params.code || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(code)) {
      throw new AppError(422, 'INVALID_PINCODE', 'Enter a valid 6-digit Indian Pin Code');
    }

    if (pincodeCache.has(code)) {
      return ok(res, pincodeCache.get(code));
    }

    const raw = await fetchJsonWithTimeout(`https://api.postalpincode.in/pincode/${code}`).catch(() => null);
    const entry = Array.isArray(raw) ? raw[0] : null;
    const offices = entry?.Status === 'Success' && Array.isArray(entry.PostOffice) ? entry.PostOffice : [];

    if (!offices.length) {
      throw new AppError(404, 'PINCODE_NOT_FOUND', `No location found for Pin Code ${code}`);
    }

    const first = offices[0];
    const areas = [...new Set(offices.map((o) => String(o.Name || '').trim()).filter(Boolean))];
    const payload = {
      pincode: code,
      country: first.Country || 'India',
      state: first.State || '',
      district: first.District || '',
      areas,
      defaultArea: areas[0] || '',
      postOffices: offices.map((o) => ({
        area: o.Name || '',
        pincode: o.Pincode || code,
        district: o.District || '',
        state: o.State || '',
        country: o.Country || 'India',
      })),
    };

    pincodeCache.set(code, payload);
    return ok(res, payload);
  })
);

router.get(
  '/district/:district',
  asyncHandler(async (req, res) => {
    const rawDistrict = String(req.params.district || '').trim();
    const state = String(req.query.state || '').trim();
    if (!rawDistrict) {
      return ok(res, { district: '', state, pincodes: [] });
    }

    const clean = cleanDistrictQuery(rawDistrict);
    const cacheKey = `${state.toLowerCase()}::${clean.toLowerCase()}`;
    if (districtCache.has(cacheKey)) {
      return ok(res, districtCache.get(cacheKey));
    }

    let data = await fetchJsonWithTimeout(
      `https://api.postalpincode.in/postoffice/${encodeURIComponent(clean)}`
    ).catch(() => null);

    let entry = Array.isArray(data) ? data[0] : null;
    let offices = entry?.Status === 'Success' && Array.isArray(entry.PostOffice) ? entry.PostOffice : [];

    if (!offices.length) {
      const aliasMatch = rawDistrict.match(/\(([^)]+)\)/);
      const alias = aliasMatch?.[1]?.trim();
      if (alias && alias.toLowerCase() !== clean.toLowerCase()) {
        data = await fetchJsonWithTimeout(
          `https://api.postalpincode.in/postoffice/${encodeURIComponent(alias)}`
        ).catch(() => null);
        entry = Array.isArray(data) ? data[0] : null;
        offices = entry?.Status === 'Success' && Array.isArray(entry.PostOffice) ? entry.PostOffice : [];
      }
    }

    const stateLower = state.toLowerCase();
    const filtered = stateLower
      ? offices.filter((o) => String(o.State || '').toLowerCase() === stateLower)
      : offices;
    const list = filtered.length ? filtered : offices;

    const byPin = new Map();
    for (const o of list) {
      const pin = String(o.Pincode || '').trim();
      const area = String(o.Name || '').trim();
      if (!pin) continue;
      if (!byPin.has(pin)) {
        byPin.set(pin, {
          pincode: pin,
          area,
          areas: area ? [area] : [],
          district: o.District || clean,
          state: o.State || state,
          country: o.Country || 'India',
        });
      } else if (area) {
        const existing = byPin.get(pin);
        if (!existing.areas.includes(area)) existing.areas.push(area);
      }
    }

    const pincodes = [...byPin.values()].sort((a, b) => a.pincode.localeCompare(b.pincode));
    const payload = { district: clean, state, pincodes };
    districtCache.set(cacheKey, payload);
    return ok(res, payload);
  })
);

export default router;
