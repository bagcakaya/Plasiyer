import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { get, put } from '@vercel/blob';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Yerel geliştirme ortamında .env.local içindeki BLOB_READ_WRITE_TOKEN'ı da yükle
if (!process.env.BLOB_READ_WRITE_TOKEN) {
  dotenv.config({ path: path.resolve(__dirname, '../../.env.local') });
}

const REGISTRY_BLOB_PATH = 'registry/master-v1.json';
const LOCAL_FALLBACK_FILE = path.resolve(__dirname, '../data/master-registry.json');
const LOCAL_LOGIN_LOGS_DIR = path.resolve(__dirname, '../data/login-logs');
const MAX_LOGIN_LOGS_PER_COMPANY = 2500;

export const ADMIN_COMPANY_CODE = 'POLATLAR';
export const ADMIN_USERNAME = 'admin';
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '16051990Sa.';
let cachedCustomAdminPassword = null;
export const LICENSE_EXPIRED_MESSAGE =
  'Lisans süreniz dolmuştur. Lütfen servis sağlayıcınız ile görüşünüz';

// GUNEYLERLUKS öncesinde kurulmuş muaf firmalar; GUNEYLERLUKS ve bundan sonra kurulacak TÜM firmalarda 1'e 1 Cihaz Kilidi otomatik aktiftir.
export const LEGACY_DEVICE_UNLOCKED_COMPANIES = new Set([
  'POLATLARYAZILIM',
  'GUNEYLERTOPTAN',
  '01',
  '02',
  ADMIN_COMPANY_CODE,
]);

export function isCompanyDeviceLockEnabled(companyCode, profile = null) {
  const cCode = String(companyCode || profile?.code || '').trim().toUpperCase();
  if (!cCode || LEGACY_DEVICE_UNLOCKED_COMPANIES.has(cCode)) {
    return false;
  }
  if (profile && typeof profile.deviceLockEnabled === 'boolean') {
    return profile.deviceLockEnabled;
  }
  return true;
}

function getSessionHmacKey() {
  const secret =
    process.env.AUTH_SECRET ||
    process.env.BLOB_READ_WRITE_TOKEN ||
    `polatlar-erp12-auth-hmac:${ADMIN_PASSWORD}`;
  return crypto.createHash('sha256').update(secret).digest();
}

export function issueSessionToken(claims = {}) {
  const payload = {
    role: claims.role || 'plasiyer',
    companyCode: String(claims.companyCode || '').trim().toUpperCase(),
    repCode: String(claims.repCode || '').trim().toUpperCase(),
    accountRole: claims.accountRole || 'plasiyer',
    iat: Date.now(),
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000, // 30 gün
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionHmacKey())
    .update(bodyB64, 'utf8')
    .digest('base64url');
  return `tok.${bodyB64}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.startsWith('tok.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, bodyB64, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionHmacKey())
    .update(bodyB64, 'utf8')
    .digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
    if (!payload || (payload.exp && Date.now() > Number(payload.exp))) return null;
    return payload;
  } catch {
    return null;
  }
}

export function getTurkeyTodayIso() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function isLicenseDateExpired(licenseExpireDate) {
  if (!licenseExpireDate) return false;
  const exp = String(licenseExpireDate).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) return false;
  return exp < getTurkeyTodayIso();
}

const makeAccountKey = (companyCode, repCode) =>
  `${String(companyCode || '').trim().toUpperCase()}::${String(repCode || '').trim().toUpperCase()}`;

function createEmptyStore() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    profiles: [],
    accounts: [],
    deletedCompanies: {},
    deletedAccounts: {},
  };
}

function isPlaceholderProfile(p) {
  if (!p || !p.code) return true;
  const code = String(p.code).trim().toUpperCase();
  if (!code || code === ADMIN_COMPANY_CODE) return true;
  // Varsayılan yerel demo şablonlarını ("01" / "Ahmet Gıda" / "POLATLAR GIDA - Demo") gerçek müşteri olarak buluta taşıma
  const title = String(p.companyTitle || p.name || '').trim();
  const host = String(p.sqlHost || '').trim().toLowerCase();
  if (
    code === '01' &&
    (host === '' || host === 'localhost') &&
    (title.includes('Ahmet Gıda') || title.includes('Demo & Çevrimdışı'))
  ) {
    return true;
  }
  if (code === '02' && host === '78.189.45.12') {
    return true;
  }
  return false;
}

import { resolveIncomingSqlConfig } from './db.js';

function normalizeProfile(p) {
  const resolved = resolveIncomingSqlConfig(p || {});
  const code = String(resolved.code || '').trim().toUpperCase();
  const title = String(resolved.companyTitle || resolved.name || code).trim() || code;
  const serverUrl = resolved.serverUrl && resolved.serverUrl !== 'demo' ? '/api' : 'demo';
  return {
    id: `prof-${code}`,
    code,
    name: title,
    companyTitle: title,
    period: String(resolved.period || '2026').trim() || '2026',
    serverUrl,
    sqlHost: serverUrl === 'demo' ? '' : String(resolved.sqlHost || '').trim(),
    sqlPort: String(resolved.sqlPort || '1433').trim() || '1433',
    sqlDatabase: serverUrl === 'demo' ? '' : String(resolved.sqlDatabase || '').trim(),
    sqlUser: serverUrl === 'demo' ? '' : String(resolved.sqlUser || '').trim(),
    sqlPassword: serverUrl === 'demo' ? '' : String(resolved.sqlPassword ?? ''),
    licenseExpireDate: String(resolved.licenseExpireDate || '2027-12-31').trim() || '2027-12-31',
    deviceLockEnabled: isCompanyDeviceLockEnabled(code, p),
    isDefault: Boolean(resolved.isDefault),
    updatedAt: resolved.updatedAt || new Date().toISOString(),
  };
}

function isPlaceholderAccount(a) {
  if (!a || !a.repCode) return true;
  if (a.isDefaultSeed) return true;
  const rCode = String(a.repCode || '').trim().toUpperCase();
  const fName = String(a.firstName || '').trim().toLocaleLowerCase('tr-TR');
  const lName = String(a.lastName || '').trim().toLocaleLowerCase('tr-TR');
  if (rCode === 'PLS01' && fName === 'ahmet' && (lName === 'yılmaz' || lName === 'yilmaz')) {
    return true;
  }
  return false;
}

function normalizeStringArray(arr) {
  if (!Array.isArray(arr)) return undefined;
  return Array.from(
    new Set(
      arr
        .map((x) => String(x || '').trim())
        .filter(Boolean)
    )
  );
}

function normalizeAccount(a) {
  const companyCode = String(a.companyCode || '').trim().toUpperCase();
  const repCode = String(a.repCode || '').trim().toUpperCase();
  const accountRole = a.accountRole === 'manager' ? 'manager' : 'plasiyer';
  const canEditDocs =
    accountRole === 'manager'
      ? a.canEditDocs !== undefined
        ? Boolean(a.canEditDocs)
        : true
      : Boolean(a.canEditDocs);
  const canSellOutOfStock =
    accountRole === 'manager'
      ? a.canSellOutOfStock !== undefined
        ? Boolean(a.canSellOutOfStock)
        : true
      : Boolean(a.canSellOutOfStock);
  const canEditPrices =
    accountRole === 'manager'
      ? a.canEditPrices !== undefined
        ? Boolean(a.canEditPrices)
        : true
      : Boolean(a.canEditPrices);
  return {
    id: `acc-${companyCode}-${repCode}`,
    companyCode,
    repCode,
    firstName: String(a.firstName || '').trim(),
    lastName: String(a.lastName || '').trim(),
    password: String(a.password ?? ''),
    accountRole,
    isDefaultSeed: false,
    isErpSynced: Boolean(a.isErpSynced),
    erpCariId: a.erpCariId ? String(a.erpCariId).trim() : undefined,
    erpCariCode: a.erpCariCode ? String(a.erpCariCode).trim() : undefined,
    locationName: a.locationName ? String(a.locationName).trim() : undefined,
    viewAllRoutes: Boolean(a.viewAllRoutes),
    allowedRouteRegions: normalizeStringArray(a.allowedRouteRegions),
    erpAssignedRegions: normalizeStringArray(a.erpAssignedRegions),
    viewAllStocks: Boolean(a.viewAllStocks),
    allowedStockGroups: normalizeStringArray(a.allowedStockGroups),
    erpAssignedStockGroups: normalizeStringArray(a.erpAssignedStockGroups),
    erpForbiddenStockGroups: normalizeStringArray(a.erpForbiddenStockGroups),
    canEditDocs,
    canSellOutOfStock,
    canEditPrices,
    boundDeviceId:
      accountRole === 'manager'
        ? undefined
        : a.boundDeviceId
        ? String(a.boundDeviceId).trim()
        : undefined,
    boundDeviceLabel:
      accountRole === 'manager'
        ? undefined
        : a.boundDeviceLabel
        ? String(a.boundDeviceLabel).trim()
        : undefined,
    boundAt:
      accountRole === 'manager'
        ? undefined
        : a.boundAt
        ? String(a.boundAt).trim()
        : undefined,
    revokedDeviceIds:
      accountRole === 'manager' ? undefined : normalizeStringArray(a.revokedDeviceIds),
    deviceLockUpdatedAt:
      accountRole === 'manager'
        ? undefined
        : a.deviceLockUpdatedAt
        ? String(a.deviceLockUpdatedAt).trim()
        : undefined,
    updatedAt: a.updatedAt || new Date().toISOString(),
  };
}

function profileToServerConfig(profile) {
  return {
    apiUrl: profile.serverUrl && profile.serverUrl !== 'demo' ? '/api' : 'demo',
    companyCode: profile.code,
    period: profile.period || '2026',
    autoSync: true,
    companyTitle: profile.companyTitle || profile.name || profile.code,
    sqlHost: profile.sqlHost || '',
    sqlPort: profile.sqlPort || '1433',
    sqlDatabase: profile.sqlDatabase || '',
    sqlUser: profile.sqlUser || '',
    sqlPassword: profile.sqlPassword || '',
    licenseExpireDate: profile.licenseExpireDate || '2027-12-31',
    deviceLockEnabled: isCompanyDeviceLockEnabled(profile.code, profile),
  };
}

async function readRawStore() {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const res = await get(REGISTRY_BLOB_PATH, {
        access: 'private',
        useCache: false,
      });
      if (res && res.statusCode === 200 && res.stream) {
        const text = await new Response(res.stream).text();
        const parsed = JSON.parse(text);
        return {
          ...createEmptyStore(),
          ...parsed,
          profiles: Array.isArray(parsed?.profiles) ? parsed.profiles : [],
          accounts: Array.isArray(parsed?.accounts) ? parsed.accounts : [],
          deletedCompanies: parsed?.deletedCompanies || {},
          deletedAccounts: parsed?.deletedAccounts || {},
        };
      }
      return createEmptyStore();
    } catch (err) {
      // İlk kurulumda blob henüz yoksa boş mağaza döndür
      if (
        err?.name === 'BlobNotFoundError' ||
        String(err?.message || '').toLowerCase().includes('not found')
      ) {
        return createEmptyStore();
      }
      console.warn('⚠️ Bulut kayıt okuma uyarısı:', err.message);
      return createEmptyStore();
    }
  }

  // Yerel dosya yedeği (BLOB_READ_WRITE_TOKEN yoksa)
  try {
    const raw = await fs.readFile(LOCAL_FALLBACK_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...createEmptyStore(),
      ...parsed,
      profiles: Array.isArray(parsed?.profiles) ? parsed.profiles : [],
      accounts: Array.isArray(parsed?.accounts) ? parsed.accounts : [],
      deletedCompanies: parsed?.deletedCompanies || {},
      deletedAccounts: parsed?.deletedAccounts || {},
    };
  } catch {
    return createEmptyStore();
  }
}

async function writeRawStore(store) {
  const payload = {
    ...store,
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  const body = JSON.stringify(payload, null, 2);

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    await put(REGISTRY_BLOB_PATH, body, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: 0,
      contentType: 'application/json',
    });
    return payload;
  }

  await fs.mkdir(path.dirname(LOCAL_FALLBACK_FILE), { recursive: true });
  await fs.writeFile(LOCAL_FALLBACK_FILE, body, 'utf8');
  return payload;
}

// Eşzamanlı yazmaları sıraya sok
let writeQueue = Promise.resolve();
function runSerialized(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

const companyLogQueues = new Map();
function runCompanyLogSerialized(companyKey, fn) {
  const prev = companyLogQueues.get(companyKey) || Promise.resolve();
  const next = prev.then(fn, fn);
  companyLogQueues.set(
    companyKey,
    next.catch(() => {})
  );
  return next;
}

function sanitizeCompanyLogKey(companyCode) {
  return String(companyCode || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
}

function detectLoginDeviceLabel(userAgent = '', explicitLabel = '') {
  const cleanExplicit = String(explicitLabel || '').trim();
  if (cleanExplicit && cleanExplicit !== 'Web Tarayıcı') return cleanExplicit.slice(0, 80);

  const ua = String(userAgent || '');
  if (!ua) return cleanExplicit || 'Bilinmeyen Cihaz';

  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
    ? 'Chrome'
    : /Firefox\//i.test(ua)
    ? 'Firefox'
    : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
    ? 'Safari'
    : '';

  if (
    /Zebra|TC21|TC26|TC52|MC33|Urovo|DT40|DT50|Honeywell|EDA5|CT40|CT60|Newland|NLS-|MT65|MT90|Sunmi|L2s|L2K|CipherLab|Chainway|M3Mobile|PointMobile|Handheld/i.test(
      ua
    ) ||
    (/;\s*wv\)/i.test(ua) && /Android\s*(7|8|9|10|11)/i.test(ua))
  ) {
    return 'El Terminali';
  }
  if (/iPhone/i.test(ua)) return browser ? `iPhone (${browser})` : 'iPhone';
  if (/iPad/i.test(ua)) return browser ? `iPad (${browser})` : 'iPad';
  if (/Android/i.test(ua)) return browser ? `Android Telefon (${browser})` : 'Android Telefon';
  if (/Windows/i.test(ua)) return browser ? `Windows PC (${browser})` : 'Windows PC';
  if (/Macintosh|Mac OS X/i.test(ua)) return browser ? `Mac Bilgisayar (${browser})` : 'Mac Bilgisayar';
  return cleanExplicit || 'Web Tarayıcı';
}

function formatIstanbulParts(isoString) {
  const d = new Date(isoString);
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
  try {
    const isoDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(validDate);
    const [yyyy, mm, dd] = isoDate.split('-');
    const dateTR = yyyy && mm && dd ? `${dd}.${mm}.${yyyy}` : isoDate;
    const timeTR = new Intl.DateTimeFormat('tr-TR', {
      timeZone: 'Europe/Istanbul',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(validDate);
    return { isoDate, dateTR, timeTR, iso: validDate.toISOString() };
  } catch {
    const iso = validDate.toISOString();
    const isoDate = iso.slice(0, 10);
    const [yyyy, mm, dd] = isoDate.split('-');
    return {
      iso,
      isoDate,
      dateTR: `${dd}.${mm}.${yyyy}`,
      timeTR: iso.slice(11, 19),
    };
  }
}

async function readCompanyLoginLogsRaw(companyKey) {
  if (!companyKey) return [];
  const blobPath = `login-logs/${companyKey}.json`;
  const localFile = path.join(LOCAL_LOGIN_LOGS_DIR, `${companyKey}.json`);

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const res = await get(blobPath, {
        access: 'private',
        useCache: false,
      });
      if (res && res.statusCode === 200 && res.stream) {
        const txt = await new Response(res.stream).text();
        const parsed = JSON.parse(txt);
        return Array.isArray(parsed?.entries) ? parsed.entries : [];
      }
      return [];
    } catch (err) {
      if (
        err?.name === 'BlobNotFoundError' ||
        String(err?.message || '').toLowerCase().includes('not found')
      ) {
        return [];
      }
      console.warn(`⚠️ Giriş logu okuma uyarısı (${companyKey}):`, err.message);
      return [];
    }
  }

  try {
    const raw = await fs.readFile(localFile, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

async function writeCompanyLoginLogsRaw(companyKey, entries) {
  const payload = {
    version: 1,
    companyCode: companyKey,
    updatedAt: new Date().toISOString(),
    entries: Array.isArray(entries) ? entries : [],
  };
  const body = JSON.stringify(payload, null, 2);

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    await put(`login-logs/${companyKey}.json`, body, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: 0,
      contentType: 'application/json',
    });
    return payload;
  }

  await fs.mkdir(LOCAL_LOGIN_LOGS_DIR, { recursive: true });
  await fs.writeFile(path.join(LOCAL_LOGIN_LOGS_DIR, `${companyKey}.json`), body, 'utf8');
  return payload;
}

function buildLoginLogsPayload(companyKey, rawEntries, companyAccounts = []) {
  const accountMap = new Map();
  for (const acc of companyAccounts) {
    const rCode = String(acc?.repCode || '').trim().toUpperCase();
    if (!rCode) continue;
    const fullName = [acc?.firstName, acc?.lastName]
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .join(' ');
    accountMap.set(rCode, {
      fullName,
      accountRole: acc?.accountRole === 'manager' ? 'manager' : 'plasiyer',
    });
  }

  const todayIso = getTurkeyTodayIso();
  const normalizedEntries = (Array.isArray(rawEntries) ? rawEntries : [])
    .filter((e) => e && e.repCode)
    .map((e) => {
      const repCode = String(e.repCode || '').trim().toUpperCase();
      const known = accountMap.get(repCode);
      const parts = formatIstanbulParts(e.loggedAt || new Date().toISOString());
      const storedName = String(e.fullName || '').trim();
      const fullName = storedName || known?.fullName || repCode;
      const accountRole =
        e.accountRole === 'manager' || known?.accountRole === 'manager' ? 'manager' : 'plasiyer';
      const status = e.status === 'blocked' ? 'blocked' : 'success';
      const eventType =
        e.eventType === 'device_violation' ||
        e.eventType === 'device_bound' ||
        e.eventType === 'device_reset'
          ? e.eventType
          : status === 'blocked'
          ? 'device_violation'
          : 'login';
      return {
        id: String(e.id || `${repCode}-${parts.iso}`),
        companyCode: companyKey,
        repCode,
        fullName,
        accountRole,
        loggedAt: parts.iso,
        isoDate: parts.isoDate,
        dateTR: parts.dateTR,
        timeTR: parts.timeTR,
        deviceLabel: String(e.deviceLabel || 'Web Tarayıcı'),
        deviceId: e.deviceId ? String(e.deviceId) : undefined,
        status,
        eventType,
        violationType: e.violationType ? String(e.violationType) : undefined,
        violationDetail: e.violationDetail ? String(e.violationDetail) : undefined,
      };
    })
    .sort((a, b) => (a.loggedAt < b.loggedAt ? 1 : a.loggedAt > b.loggedAt ? -1 : 0));

  const summaryMap = new Map();
  // Kronolojik sıradan da günlük/toplam başarılı giriş sıra numarası hesaplayalım
  const ascEntries = [...normalizedEntries].reverse();
  const runningCountByRep = new Map();
  const loginSeqById = new Map();

  for (const item of ascEntries) {
    if (item.status === 'blocked') continue;
    const nextSeq = (runningCountByRep.get(item.repCode) || 0) + 1;
    runningCountByRep.set(item.repCode, nextSeq);
    loginSeqById.set(item.id, nextSeq);
  }

  const enrichedEntries = normalizedEntries.map((item) => ({
    ...item,
    loginSequence: item.status === 'blocked' ? undefined : loginSeqById.get(item.id) || 1,
  }));

  for (const item of enrichedEntries) {
    let sum = summaryMap.get(item.repCode);
    if (!sum) {
      sum = {
        repCode: item.repCode,
        fullName: item.fullName,
        accountRole: item.accountRole,
        totalLogins: 0,
        todayLogins: 0,
        blockedAttempts: 0,
        lastLoginAt: item.loggedAt,
        lastDateTR: item.dateTR,
        lastTimeTR: item.timeTR,
        lastDeviceLabel: item.deviceLabel,
        firstLoginAt: item.loggedAt,
      };
      summaryMap.set(item.repCode, sum);
    }
    if (item.status === 'blocked') {
      sum.blockedAttempts += 1;
    } else {
      sum.totalLogins += 1;
      if (item.isoDate === todayIso) {
        sum.todayLogins += 1;
      }
    }
    if (item.loggedAt > sum.lastLoginAt) {
      sum.lastLoginAt = item.loggedAt;
      sum.lastDateTR = item.dateTR;
      sum.lastTimeTR = item.timeTR;
      sum.lastDeviceLabel = item.deviceLabel;
    }
    if (item.loggedAt < sum.firstLoginAt) {
      sum.firstLoginAt = item.loggedAt;
    }
  }

  const summary = Array.from(summaryMap.values()).sort((a, b) => {
    if ((b.blockedAttempts || 0) !== (a.blockedAttempts || 0)) {
      return (b.blockedAttempts || 0) - (a.blockedAttempts || 0);
    }
    if (b.totalLogins !== a.totalLogins) return b.totalLogins - a.totalLogins;
    return a.lastLoginAt < b.lastLoginAt ? 1 : -1;
  });

  const successEntries = enrichedEntries.filter((e) => e.status !== 'blocked');
  const blockedEntries = enrichedEntries.filter((e) => e.status === 'blocked');

  return {
    companyCode: companyKey,
    totalCount: successEntries.length,
    todayCount: successEntries.filter((e) => e.isoDate === todayIso).length,
    blockedCount: blockedEntries.length,
    entries: enrichedEntries,
    summary,
  };
}

export function verifyAdminAuthHeader(req) {
  const tokenHeader =
    req.headers['x-auth-token'] ||
    (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '');
  if (tokenHeader) {
    const claims = verifySessionToken(String(tokenHeader));
    if (claims && claims.role === 'admin' && claims.companyCode === ADMIN_COMPANY_CODE) {
      return true;
    }
  }

  const raw = req.headers['x-admin-auth'];
  if (!raw || typeof raw !== 'string') return false;
  if (raw.startsWith('tok.')) {
    const claims = verifySessionToken(raw);
    return Boolean(claims && claims.role === 'admin' && claims.companyCode === ADMIN_COMPANY_CODE);
  }
  try {
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    if (decoded.startsWith('tok.')) {
      const claims = verifySessionToken(decoded);
      return Boolean(claims && claims.role === 'admin' && claims.companyCode === ADMIN_COMPANY_CODE);
    }
    const [company, user, pass] = decoded.split(':');
    if (pass && pass.startsWith('tok.')) {
      const claims = verifySessionToken(pass);
      return Boolean(claims && claims.role === 'admin' && claims.companyCode === ADMIN_COMPANY_CODE);
    }
    return (
      String(company || '').trim().toUpperCase() === ADMIN_COMPANY_CODE &&
      String(user || '').trim().toLowerCase() === ADMIN_USERNAME &&
      (pass === (cachedCustomAdminPassword || ADMIN_PASSWORD) || pass === ADMIN_PASSWORD)
    );
  } catch {
    return false;
  }
}

export async function verifyFirmOrAdminAuth(req, targetCompanyCode) {
  if (verifyAdminAuthHeader(req)) {
    return { authorized: true, isAdmin: true, accountRole: 'admin', canEditDocs: true };
  }

  const resolveAccountCanEdit = async (cCode, rCode, accountRole) => {
    try {
      const store = await readRawStore();
      const found = store.accounts.find(
        (a) =>
          String(a.companyCode || '').toUpperCase() === cCode &&
          String(a.repCode || '').toUpperCase() === String(rCode || '').toUpperCase()
      );
      if (accountRole === 'manager') {
        return found?.canEditDocs !== undefined ? Boolean(found.canEditDocs) : true;
      }
      return Boolean(found?.canEditDocs);
    } catch {
      return accountRole === 'manager';
    }
  };

  const tokenHeader =
    req.headers['x-auth-token'] ||
    (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '');
  if (tokenHeader) {
    const claims = verifySessionToken(String(tokenHeader));
    if (claims && claims.companyCode) {
      const cCode = String(claims.companyCode).trim().toUpperCase();
      if (!targetCompanyCode || cCode === String(targetCompanyCode).trim().toUpperCase()) {
        const accountRole = claims.accountRole === 'manager' ? 'manager' : 'plasiyer';
        const canEditDocs = await resolveAccountCanEdit(cCode, claims.repCode, accountRole);
        return {
          authorized: true,
          isAdmin: false,
          companyCode: cCode,
          repCode: claims.repCode,
          accountRole,
          isCompanyManager: accountRole === 'manager',
          canEditDocs,
        };
      }
    }
  }

  const raw = req.headers['x-plasiyer-auth'];
  if (!raw || typeof raw !== 'string') return { authorized: false };

  try {
    const jsonStr = Buffer.from(raw, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr);
    if (parsed?.token) {
      const claims = verifySessionToken(String(parsed.token));
      if (claims && claims.companyCode) {
        const cCode = String(claims.companyCode).trim().toUpperCase();
        if (!targetCompanyCode || cCode === String(targetCompanyCode).trim().toUpperCase()) {
          const accountRole = claims.accountRole === 'manager' ? 'manager' : 'plasiyer';
          const canEditDocs = await resolveAccountCanEdit(cCode, claims.repCode, accountRole);
          return {
            authorized: true,
            isAdmin: false,
            companyCode: cCode,
            repCode: claims.repCode,
            accountRole,
            isCompanyManager: accountRole === 'manager',
            canEditDocs,
          };
        }
      }
    }
    const cCode = String(parsed?.companyCode || '').trim().toUpperCase();
    const rCode = String(parsed?.repCode || '').trim().toUpperCase();
    const pwd = String(parsed?.password ?? '');
    if (!cCode || !rCode || !pwd) return { authorized: false };
    if (targetCompanyCode && cCode !== String(targetCompanyCode).trim().toUpperCase()) {
      return { authorized: false };
    }

    const store = await readRawStore();
    const acc = store.accounts.find(
      (a) => a.companyCode === cCode && a.repCode === rCode && a.password === pwd
    );
    if (acc) {
      const accountRole = acc.accountRole === 'manager' ? 'manager' : 'plasiyer';
      return {
        authorized: true,
        isAdmin: false,
        companyCode: cCode,
        repCode: acc.repCode,
        accountRole,
        isCompanyManager: accountRole === 'manager',
        canEditDocs:
          accountRole === 'manager'
            ? acc.canEditDocs !== undefined
              ? Boolean(acc.canEditDocs)
              : true
            : Boolean(acc.canEditDocs),
      };
    }
  } catch {
    // ignore parse error
  }

  return { authorized: false };
}

export const cloudRegistry = {
  async getFullRegistry() {
    const store = await readRawStore();
    return {
      profiles: store.profiles,
      accounts: store.accounts,
      updatedAt: store.updatedAt,
    };
  },

  async syncFromAdmin({ profiles: incomingProfiles = [], accounts: incomingAccounts = [] }) {
    return runSerialized(async () => {
      const store = await readRawStore();
      let dirty = false;

      const profileMap = new Map();
      for (const p of store.profiles) {
        if (p?.code) profileMap.set(p.code.toUpperCase(), p);
      }

      for (const rawP of incomingProfiles) {
        if (isPlaceholderProfile(rawP)) continue;
        const norm = normalizeProfile(rawP);
        const deletedAt = store.deletedCompanies[norm.code];
        // Bulutta daha yeni bir silme kaydı varsa yerel eski kopyayı geri getirme
        if (deletedAt && (!rawP.updatedAt || deletedAt >= rawP.updatedAt)) {
          continue;
        }
        const existing = profileMap.get(norm.code);
        if (!existing) {
          profileMap.set(norm.code, norm);
          dirty = true;
        } else if (!existing.sqlDatabase && norm.sqlDatabase) {
          profileMap.set(norm.code, norm);
          dirty = true;
        }
      }

      const accountMap = new Map();
      for (const a of store.accounts) {
        if (a?.companyCode && a?.repCode) {
          if (isPlaceholderAccount(a)) {
            dirty = true;
            continue;
          }
          accountMap.set(makeAccountKey(a.companyCode, a.repCode), a);
        }
      }

      for (const rawA of incomingAccounts) {
        if (!rawA?.companyCode || !rawA?.repCode || !rawA?.password) continue;
        if (isPlaceholderAccount(rawA)) continue;
        const cUpper = String(rawA.companyCode).trim().toUpperCase();
        if (cUpper === ADMIN_COMPANY_CODE) continue;

        const normA = normalizeAccount(rawA);
        const key = makeAccountKey(normA.companyCode, normA.repCode);
        const deletedAt = store.deletedAccounts[key];
        if (deletedAt && (!rawA.updatedAt || deletedAt >= rawA.updatedAt)) {
          continue;
        }
        const existing = accountMap.get(key);
        if (!existing) {
          accountMap.set(key, normA);
          dirty = true;
        } else if (!existing.isErpSynced && rawA.updatedAt && existing.updatedAt && rawA.updatedAt > existing.updatedAt) {
          accountMap.set(key, {
            ...normA,
            boundDeviceId: normA.boundDeviceId || existing.boundDeviceId,
            boundDeviceLabel: normA.boundDeviceLabel || existing.boundDeviceLabel,
            boundAt: normA.boundAt || existing.boundAt,
            revokedDeviceIds: normA.revokedDeviceIds || existing.revokedDeviceIds,
            deviceLockUpdatedAt: normA.deviceLockUpdatedAt || existing.deviceLockUpdatedAt,
          });
          dirty = true;
        }
      }

      store.profiles = Array.from(profileMap.values());
      store.accounts = Array.from(accountMap.values());

      if (dirty) {
        await writeRawStore(store);
      }

      return {
        profiles: store.profiles,
        accounts: store.accounts,
        updatedAt: store.updatedAt,
      };
    });
  },

  async upsertCompany(rawProfile) {
    return runSerialized(async () => {
      const store = await readRawStore();
      const norm = normalizeProfile({ ...rawProfile, updatedAt: new Date().toISOString() });
      delete store.deletedCompanies[norm.code];

      const idx = store.profiles.findIndex((p) => p.code === norm.code);
      if (idx >= 0) {
        store.profiles[idx] = { ...store.profiles[idx], ...norm };
      } else {
        store.profiles.unshift(norm);
      }

      await writeRawStore(store);
      return { profile: norm, profiles: store.profiles };
    });
  },

  async deleteCompany(code) {
    return runSerialized(async () => {
      const store = await readRawStore();
      const target = String(code || '').trim().toUpperCase();
      const now = new Date().toISOString();
      store.deletedCompanies[target] = now;
      store.profiles = store.profiles.filter((p) => p.code !== target);
      await writeRawStore(store);
      return { profiles: store.profiles };
    });
  },

  async getAccountsByCompany(companyCode = '') {
    const store = await readRawStore();
    const target = String(companyCode || '').trim().toUpperCase();
    if (!target) return store.accounts;
    return store.accounts.filter((a) => a.companyCode === target);
  },

  async findCompanyServerConfig(companyCode) {
    const store = await readRawStore();
    const target = String(companyCode || '').trim().toUpperCase();
    const found = store.profiles.find((p) => p.code === target);
    return found ? profileToServerConfig(found) : null;
  },

  async upsertAccount(rawAccount) {
    return runSerialized(async () => {
      const store = await readRawStore();
      const targetCompany = String(rawAccount?.companyCode || '').trim().toUpperCase();
      const targetRep = String(rawAccount?.repCode || '').trim().toUpperCase();
      const key = makeAccountKey(targetCompany, targetRep);
      const idx = store.accounts.findIndex(
        (a) => makeAccountKey(a.companyCode, a.repCode) === key
      );
      const existing = idx >= 0 ? store.accounts[idx] : null;
      const resolvedRole =
        rawAccount?.accountRole === 'manager' || rawAccount?.accountRole === 'plasiyer'
          ? rawAccount.accountRole
          : existing?.accountRole === 'manager'
          ? 'manager'
          : 'plasiyer';

      const norm = normalizeAccount({
        ...existing,
        ...rawAccount,
        accountRole: resolvedRole,
        boundDeviceId:
          rawAccount?.resetDeviceLock || resolvedRole === 'manager'
            ? undefined
            : rawAccount?.boundDeviceId || existing?.boundDeviceId,
        boundDeviceLabel:
          rawAccount?.resetDeviceLock || resolvedRole === 'manager'
            ? undefined
            : rawAccount?.boundDeviceLabel || existing?.boundDeviceLabel,
        boundAt:
          rawAccount?.resetDeviceLock || resolvedRole === 'manager'
            ? undefined
            : rawAccount?.boundAt || existing?.boundAt,
        revokedDeviceIds:
          resolvedRole === 'manager'
            ? undefined
            : rawAccount?.revokedDeviceIds !== undefined
            ? rawAccount.revokedDeviceIds
            : existing?.revokedDeviceIds,
        deviceLockUpdatedAt:
          resolvedRole === 'manager'
            ? undefined
            : rawAccount?.deviceLockUpdatedAt || existing?.deviceLockUpdatedAt,
        viewAllRoutes: resolvedRole === 'manager',
        allowedRouteRegions:
          resolvedRole === 'manager'
            ? undefined
            : rawAccount?.allowedRouteRegions !== undefined
            ? rawAccount.allowedRouteRegions
            : existing?.allowedRouteRegions,
        viewAllStocks:
          typeof rawAccount?.viewAllStocks === 'boolean'
            ? rawAccount.viewAllStocks
            : Boolean(existing?.viewAllStocks),
        allowedStockGroups:
          rawAccount?.allowedStockGroups !== undefined
            ? rawAccount.allowedStockGroups
            : existing?.allowedStockGroups,
        canEditDocs:
          typeof rawAccount?.canEditDocs === 'boolean'
            ? rawAccount.canEditDocs
            : resolvedRole === 'manager'
            ? existing?.canEditDocs ?? true
            : Boolean(existing?.canEditDocs),
        canSellOutOfStock:
          typeof rawAccount?.canSellOutOfStock === 'boolean'
            ? rawAccount.canSellOutOfStock
            : resolvedRole === 'manager'
            ? existing?.canSellOutOfStock ?? true
            : Boolean(existing?.canSellOutOfStock),
        canEditPrices:
          typeof rawAccount?.canEditPrices === 'boolean'
            ? rawAccount.canEditPrices
            : resolvedRole === 'manager'
            ? existing?.canEditPrices ?? true
            : Boolean(existing?.canEditPrices),
        updatedAt: new Date().toISOString(),
      });
      delete store.deletedAccounts[key];

      if (idx >= 0) {
        store.accounts[idx] = norm;
      } else {
        store.accounts.push(norm);
      }

      await writeRawStore(store);
      const companyProfile = store.profiles.find((p) => p.code === norm.companyCode);
      return {
        account: norm,
        accounts: store.accounts,
        matchedServerConfig: companyProfile ? profileToServerConfig(companyProfile) : null,
      };
    });
  },

  async deleteAccount(companyCode, repCode) {
    return runSerialized(async () => {
      const store = await readRawStore();
      const key = makeAccountKey(companyCode, repCode);
      store.deletedAccounts[key] = new Date().toISOString();
      store.accounts = store.accounts.filter(
        (a) => makeAccountKey(a.companyCode, a.repCode) !== key
      );
      await writeRawStore(store);
      return { accounts: store.accounts };
    });
  },

  async syncCompanyErpPlasiyers(companyCode, erpAccounts = []) {
    return runSerialized(async () => {
      const targetCompany = String(companyCode || '').trim().toUpperCase();
      if (!targetCompany || targetCompany === ADMIN_COMPANY_CODE) {
        return { syncedCount: 0, accounts: [] };
      }

      const store = await readRawStore();
      let dirty = false;
      const nowIso = new Date().toISOString();

      // 1. Örnek/sahte (PLS01 Ahmet Yılmaz) hesapları temizle
      const beforeLen = store.accounts.length;
      store.accounts = store.accounts.filter((a) => {
        if (isPlaceholderAccount(a)) {
          store.deletedAccounts[makeAccountKey(a.companyCode, a.repCode)] = nowIso;
          return false;
        }
        return true;
      });
      if (store.accounts.length !== beforeLen) {
        dirty = true;
      }

      if (!Array.isArray(erpAccounts) || erpAccounts.length === 0) {
        if (dirty) await writeRawStore(store);
        return {
          syncedCount: 0,
          companyAccounts: store.accounts.filter((a) => a.companyCode === targetCompany),
          accounts: store.accounts,
        };
      }

      const incomingRepSet = new Set();
      for (const rawErp of erpAccounts) {
        if (!rawErp?.repCode || !rawErp?.password) continue;
        const rUpper = String(rawErp.repCode).trim().toUpperCase();
        incomingRepSet.add(rUpper);
        const key = makeAccountKey(targetCompany, rUpper);
        delete store.deletedAccounts[key];

        const idx = store.accounts.findIndex(
          (a) => makeAccountKey(a.companyCode, a.repCode) === key
        );
        const existing = idx >= 0 ? store.accounts[idx] : null;
        const norm = normalizeAccount({
          ...existing,
          companyCode: targetCompany,
          repCode: rUpper,
          firstName: rawErp.firstName || '',
          lastName: rawErp.lastName || '',
          password: String(rawErp.password).trim(),
          accountRole: existing?.accountRole === 'manager' ? 'manager' : 'plasiyer',
          isErpSynced: true,
          erpCariId: rawErp.erpCariId || existing?.erpCariId,
          erpCariCode: rawErp.erpCariCode || existing?.erpCariCode,
          locationName: rawErp.locationName || existing?.locationName,
          viewAllRoutes: existing?.accountRole === 'manager',
          allowedRouteRegions:
            existing?.accountRole === 'manager' ? undefined : existing?.allowedRouteRegions,
          erpAssignedRegions: Array.isArray(rawErp.erpAssignedRegions)
            ? rawErp.erpAssignedRegions
            : [],
          viewAllStocks: existing ? Boolean(existing.viewAllStocks) : false,
          allowedStockGroups: existing?.allowedStockGroups,
          erpAssignedStockGroups: rawErp.erpAssignedStockGroups || existing?.erpAssignedStockGroups,
          erpForbiddenStockGroups: rawErp.erpForbiddenStockGroups || existing?.erpForbiddenStockGroups,
          canEditDocs:
            existing?.accountRole === 'manager'
              ? existing.canEditDocs ?? true
              : Boolean(existing?.canEditDocs),
          canSellOutOfStock:
            existing?.accountRole === 'manager'
              ? existing.canSellOutOfStock ?? true
              : Boolean(existing?.canSellOutOfStock),
          canEditPrices:
            existing?.accountRole === 'manager'
              ? existing.canEditPrices ?? true
              : Boolean(existing?.canEditPrices),
          updatedAt: nowIso,
        });

        if (idx >= 0) {
          const prevJson = JSON.stringify({ ...existing, updatedAt: '' });
          const nextJson = JSON.stringify({ ...norm, updatedAt: '' });
          if (prevJson !== nextJson) {
            store.accounts[idx] = norm;
            dirty = true;
          }
        } else {
          store.accounts.push(norm);
          dirty = true;
        }
      }

      // ERP12'de pasife çekilmiş (C.AKTIF = 0) olan eski ERP senkronlu plasiyerleri buluttan da kaldır (manager hesaplarına dokunma)
      const afterPrune = store.accounts.filter((a) => {
        if (
          a.companyCode === targetCompany &&
          a.accountRole !== 'manager' &&
          a.isErpSynced &&
          !incomingRepSet.has(a.repCode.toUpperCase())
        ) {
          store.deletedAccounts[makeAccountKey(a.companyCode, a.repCode)] = nowIso;
          dirty = true;
          return false;
        }
        return true;
      });
      store.accounts = afterPrune;

      if (dirty) {
        await writeRawStore(store);
      }

      return {
        syncedCount: incomingRepSet.size,
        companyAccounts: store.accounts.filter((a) => a.companyCode === targetCompany),
        accounts: store.accounts,
      };
    });
  },

  async getCompanyLicenseStatus(companyCode) {
    const cCode = String(companyCode || '').trim().toUpperCase();
    if (!cCode || cCode === ADMIN_COMPANY_CODE) {
      return {
        foundCompany: true,
        companyCode: cCode,
        licenseExpired: false,
      };
    }
    const store = await readRawStore();
    const profile = store.profiles.find((p) => p.code === cCode);
    if (!profile) {
      return {
        foundCompany: false,
        companyCode: cCode,
        licenseExpired: false,
      };
    }
    const exp = String(profile.licenseExpireDate || '').trim();
    const expired = isLicenseDateExpired(exp);
    return {
      foundCompany: true,
      companyCode: cCode,
      licenseExpireDate: exp || undefined,
      licenseExpired: expired,
      matchedServerConfig: profileToServerConfig(profile),
      error: expired ? LICENSE_EXPIRED_MESSAGE : undefined,
    };
  },

  async authenticateCentral({ companyCode, repCode, password }) {
    const cCode = String(companyCode || '').trim().toUpperCase();
    const rawRep = String(repCode || '').trim();
    const rCode = rawRep.toUpperCase();
    const pwd = String(password ?? '');

    const store = await readRawStore();
    if (store.adminPassword) {
      cachedCustomAdminPassword = store.adminPassword;
    }

    // 0. Süper Yönetici (POLATLAR) sunucu tarafı doğrulaması
    if (cCode === ADMIN_COMPANY_CODE) {
      const activeAdminPass = store.adminPassword || ADMIN_PASSWORD;
      if (rawRep.toLowerCase() === ADMIN_USERNAME && pwd === activeAdminPass) {
        const authToken = issueSessionToken({
          role: 'admin',
          companyCode: ADMIN_COMPANY_CODE,
          repCode: ADMIN_USERNAME,
          accountRole: 'admin',
        });
        return {
          foundCompany: true,
          foundAccount: true,
          authenticated: true,
          isAdmin: true,
          authToken,
          adminUser: {
            id: 'admin-polatlar',
            role: 'admin',
            code: ADMIN_USERNAME,
            name: 'Polatlar Yazılım (Yetkili Kurum)',
            companyCode: ADMIN_COMPANY_CODE,
            token: authToken,
          },
        };
      }
      return {
        foundCompany: true,
        foundAccount: true,
        authenticated: false,
        error: 'Yetkili Kurum (POLATLAR) kullanıcı adı veya şifresi hatalı!',
      };
    }

    const profile = store.profiles.find((p) => p.code === cCode);
    const matchedServerConfig = profile ? profileToServerConfig(profile) : null;

    // Lisans bitiş kontrolü (Türkiye saat dilimi bazlı)
    if (isLicenseDateExpired(matchedServerConfig?.licenseExpireDate)) {
      return {
        foundCompany: true,
        foundAccount: false,
        authenticated: false,
        licenseExpired: true,
        licenseExpireDate: matchedServerConfig.licenseExpireDate.trim(),
        error: LICENSE_EXPIRED_MESSAGE,
      };
    }

    const acc = store.accounts.find(
      (a) => a.companyCode === cCode && a.repCode === rCode
    );

    if (acc) {
      if (acc.password === pwd) {
        const authToken = issueSessionToken({
          role: 'plasiyer',
          companyCode: cCode,
          repCode: acc.repCode,
          accountRole: acc.accountRole || 'plasiyer',
        });
        return {
          foundCompany: Boolean(profile),
          foundAccount: true,
          authenticated: true,
          account: acc,
          authToken,
          matchedServerConfig,
        };
      }
      return {
        foundCompany: Boolean(profile),
        foundAccount: true,
        authenticated: false,
        matchedServerConfig,
        error: 'Giriş şifresi hatalı! Lütfen şifrenizi kontrol ediniz.',
      };
    }

    return {
      foundCompany: Boolean(profile),
      foundAccount: false,
      authenticated: false,
      matchedServerConfig,
    };
  },

  async changeAdminPassword({ currentPassword, newPassword }) {
    return runSerialized(async () => {
      const store = await readRawStore();
      const activeAdminPass = store.adminPassword || ADMIN_PASSWORD;
      if (String(currentPassword ?? '') !== activeAdminPass) {
        return {
          success: false,
          error: 'Mevcut yönetici şifresi hatalı!',
        };
      }
      const cleanNew = String(newPassword ?? '').trim();
      if (!cleanNew || cleanNew.length < 4) {
        return {
          success: false,
          error: 'Yeni şifre en az 4 karakter olmalıdır.',
        };
      }
      store.adminPassword = cleanNew;
      cachedCustomAdminPassword = cleanNew;
      await writeRawStore(store);
      const authToken = issueSessionToken({
        role: 'admin',
        companyCode: ADMIN_COMPANY_CODE,
        repCode: ADMIN_USERNAME,
        accountRole: 'admin',
      });
      return {
        success: true,
        authToken,
      };
    });
  },

  async recordLoginLog({
    id,
    companyCode,
    repCode,
    firstName,
    lastName,
    fullName,
    accountRole,
    loggedAt,
    userAgent,
    deviceLabel,
    deviceId,
    status = 'success',
    eventType,
    violationType,
    violationDetail,
  }) {
    const companyKey = sanitizeCompanyLogKey(companyCode);
    const rCode = String(repCode || '').trim().toUpperCase();
    if (!companyKey || !rCode || companyKey === ADMIN_COMPANY_CODE) {
      return null;
    }

    const parts = formatIstanbulParts(loggedAt || new Date().toISOString());
    const resolvedFullName =
      String(fullName || '').trim() ||
      [firstName, lastName]
        .map((s) => String(s || '').trim())
        .filter(Boolean)
        .join(' ') ||
      rCode;
    const entryId =
      String(id || '').trim() ||
      `log-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const device = detectLoginDeviceLabel(userAgent, deviceLabel);
    const cleanStatus = status === 'blocked' ? 'blocked' : 'success';
    const cleanEventType =
      eventType || (cleanStatus === 'blocked' ? 'device_violation' : 'login');

    return runCompanyLogSerialized(companyKey, async () => {
      const existing = await readCompanyLoginLogsRaw(companyKey);
      if (existing.some((e) => e && String(e.id) === entryId)) {
        return existing[0] || null;
      }

      // Çift tıklama / ardışık çift doğrulama durumunda 2 saniye içindeki aynı tür mükerrer kaydı önle
      const tsMs = new Date(parts.iso).getTime();
      const duplicateRecent = existing.find((e) => {
        if (!e || String(e.repCode || '').toUpperCase() !== rCode) return false;
        if ((e.status || 'success') !== cleanStatus) return false;
        if ((e.violationType || '') !== (violationType || '')) return false;
        const prevMs = new Date(e.loggedAt || 0).getTime();
        return Number.isFinite(prevMs) && Math.abs(tsMs - prevMs) < 2000;
      });
      if (duplicateRecent) {
        return duplicateRecent;
      }

      const newEntry = {
        id: entryId,
        companyCode: companyKey,
        repCode: rCode,
        fullName: resolvedFullName,
        accountRole: accountRole === 'manager' ? 'manager' : 'plasiyer',
        loggedAt: parts.iso,
        deviceLabel: device,
        deviceId: deviceId ? String(deviceId).trim() : undefined,
        status: cleanStatus,
        eventType: cleanEventType,
        violationType: violationType ? String(violationType) : undefined,
        violationDetail: violationDetail ? String(violationDetail) : undefined,
      };

      const nextEntries = [newEntry, ...existing]
        .sort((a, b) => (a.loggedAt < b.loggedAt ? 1 : a.loggedAt > b.loggedAt ? -1 : 0))
        .slice(0, MAX_LOGIN_LOGS_PER_COMPANY);

      await writeCompanyLoginLogsRaw(companyKey, nextEntries);
      return newEntry;
    });
  },

  async syncDeviceLockFromSqlAccounts(companyCode, sqlAccounts = []) {
    const cCode = String(companyCode || '').trim().toUpperCase();
    if (!cCode || cCode === ADMIN_COMPANY_CODE || !Array.isArray(sqlAccounts) || sqlAccounts.length === 0) {
      return { toWriteBackToSql: [] };
    }

    return runSerialized(async () => {
      const store = await readRawStore();
      let dirty = false;
      const toWriteBackToSql = [];

      for (const sqlAcc of sqlAccounts) {
        if (!sqlAcc?.repCode) continue;
        const rCode = String(sqlAcc.repCode).trim().toUpperCase();
        const idx = store.accounts.findIndex(
          (a) => a.companyCode === cCode && a.repCode === rCode
        );
        const cloudAcc = idx >= 0 ? store.accounts[idx] : null;
        if ((cloudAcc?.accountRole || sqlAcc.accountRole) === 'manager') continue;

        const sqlStamp = String(sqlAcc.deviceLockUpdatedAt || sqlAcc.boundAt || '').trim();
        const cloudStamp = String(cloudAcc?.deviceLockUpdatedAt || cloudAcc?.boundAt || '').trim();
        const sqlHasState = Boolean(
          sqlAcc.boundDeviceId ||
            (Array.isArray(sqlAcc.revokedDeviceIds) && sqlAcc.revokedDeviceIds.length > 0) ||
            sqlStamp
        );
        const cloudHasState = Boolean(
          cloudAcc?.boundDeviceId ||
            (Array.isArray(cloudAcc?.revokedDeviceIds) && cloudAcc.revokedDeviceIds.length > 0) ||
            cloudStamp
        );

        const mergedRevoked = Array.from(
          new Set([
            ...(Array.isArray(cloudAcc?.revokedDeviceIds) ? cloudAcc.revokedDeviceIds : []),
            ...(Array.isArray(sqlAcc.revokedDeviceIds) ? sqlAcc.revokedDeviceIds : []),
          ])
        );

        if (sqlHasState && (!cloudHasState || (sqlStamp && (!cloudStamp || sqlStamp > cloudStamp)))) {
          const updated = normalizeAccount({
            ...(cloudAcc || sqlAcc),
            companyCode: cCode,
            repCode: rCode,
            boundDeviceId: sqlAcc.boundDeviceId || undefined,
            boundDeviceLabel: sqlAcc.boundDeviceLabel || undefined,
            boundAt: sqlAcc.boundAt || undefined,
            revokedDeviceIds: mergedRevoked.length > 0 ? mergedRevoked : undefined,
            deviceLockUpdatedAt: sqlStamp || new Date().toISOString(),
          });
          if (idx >= 0) {
            if (JSON.stringify(store.accounts[idx]) !== JSON.stringify(updated)) {
              store.accounts[idx] = updated;
              dirty = true;
            }
          } else if (sqlAcc.password) {
            store.accounts.push(updated);
            dirty = true;
          }
        } else if (
          cloudHasState &&
          (!sqlHasState ||
            (cloudStamp && (!sqlStamp || cloudStamp > sqlStamp)) ||
            mergedRevoked.length > (sqlAcc.revokedDeviceIds?.length || 0))
        ) {
          toWriteBackToSql.push({
            ...cloudAcc,
            revokedDeviceIds: mergedRevoked.length > 0 ? mergedRevoked : undefined,
            deviceLockUpdatedAt: cloudStamp || new Date().toISOString(),
          });
        }
      }

      if (dirty) {
        await writeRawStore(store);
      }

      return {
        companyAccounts: store.accounts.filter((a) => a.companyCode === cCode),
        toWriteBackToSql,
      };
    });
  },

  async checkPreAuthDeviceLock({
    companyCode,
    repCode,
    deviceId,
    deviceLabel,
    userAgent,
    sqlMatchedAccount = null,
  }) {
    const cCode = String(companyCode || '').trim().toUpperCase();
    const rCode = String(repCode || '').trim().toUpperCase();
    const cleanDeviceId = String(deviceId || '').trim();
    if (!cCode || cCode === ADMIN_COMPANY_CODE || !rCode) {
      return { blocked: false };
    }

    // YÖNETİCİ KİMLİĞİNE SAHİP KULLANICILARDA HİÇBİR CİHAZ KISITLAMASI YOKTUR (Her cihazdan girebilir)
    if (rCode === 'YONETICI' || sqlMatchedAccount?.accountRole === 'manager') {
      return { blocked: false };
    }

    const store = await readRawStore();
    const attemptedAcc = store.accounts.find(
      (a) => a.companyCode === cCode && a.repCode === rCode
    );
    if (attemptedAcc?.accountRole === 'manager') {
      return { blocked: false };
    }

    const resolvedDevice = detectLoginDeviceLabel(userAgent, deviceLabel);
    const targetProfile = store.profiles.find((p) => p.code === cCode);
    const targetLockEnabled = isCompanyDeviceLockEnabled(cCode, targetProfile);
    const effectiveAttemptedAcc = attemptedAcc || sqlMatchedAccount || null;
    const attemptedName = effectiveAttemptedAcc
      ? [effectiveAttemptedAcc.firstName, effectiveAttemptedAcc.lastName]
          .filter(Boolean)
          .join(' ')
          .trim() || rCode
      : rCode;

    // KURAL 0: Yönetici tarafından daha önce sıfırlanmış (eski kilitli) cihazdan tekrar plasiyer girişi YAPILAMAZ!
    if (cleanDeviceId && targetLockEnabled) {
      const ownRevoked = Array.isArray(effectiveAttemptedAcc?.revokedDeviceIds)
        ? effectiveAttemptedAcc.revokedDeviceIds
        : [];
      const revokedOwner =
        ownRevoked.includes(cleanDeviceId)
          ? effectiveAttemptedAcc
          : store.accounts.find((a) => {
              if (!a || a.accountRole === 'manager') return false;
              const ownerProf = store.profiles.find((p) => p.code === a.companyCode);
              if (!isCompanyDeviceLockEnabled(a.companyCode, ownerProf)) return false;
              return Array.isArray(a.revokedDeviceIds) && a.revokedDeviceIds.includes(cleanDeviceId);
            });

      if (revokedOwner) {
        const detailMsg = `Daha önce kilitlenip sıfırlanan eski cihazdan (${resolvedDevice}) plasiyer giriş denemesi engellendi! Giriş denenen hesap: "${attemptedName} (${rCode})".`;
        await this.recordLoginLog({
          companyCode: cCode,
          repCode: rCode,
          fullName: attemptedName,
          accountRole: 'plasiyer',
          userAgent,
          deviceLabel: resolvedDevice,
          deviceId: cleanDeviceId,
          status: 'blocked',
          eventType: 'device_violation',
          violationType: 'REVOKED_DEVICE_BLOCKED',
          violationDetail: detailMsg,
        }).catch(() => {});

        return {
          blocked: true,
          deviceLockedViolation: true,
          violationType: 'REVOKED_DEVICE_BLOCKED',
          detailMsg,
          error:
            'Bu cihaz daha önce kilitlenip yönetici tarafından sıfırlanmıştır. Daha önce kilitlenen bu cihazdan tekrar giriş yapılamaz; lütfen yeni cihazınızdan giriş yapınız. Giriş denemeniz yönetici loglarına bildirilmiştir.',
        };
      }
    }

    // KURAL 1: Bu cihaz halihazırda kilitli bir plasiyere aitse, bu cihazdan başka bir PLASİYER giremez (Yöneticiler yukarıda muaf tutuldu)
    if (cleanDeviceId) {
      const deviceOwner = store.accounts.find((a) => {
        if (!a || a.accountRole === 'manager' || !a.boundDeviceId) return false;
        if (a.boundDeviceId !== cleanDeviceId) return false;
        const ownerProf = store.profiles.find((p) => p.code === a.companyCode);
        if (!isCompanyDeviceLockEnabled(a.companyCode, ownerProf)) return false;
        return !(a.companyCode === cCode && a.repCode === rCode);
      });

      if (deviceOwner) {
        const ownerName =
          [deviceOwner.firstName, deviceOwner.lastName].filter(Boolean).join(' ').trim() ||
          deviceOwner.repCode;
        const detailMsg = `Kilitli cihazdan başka bir plasiyer hesabıyla giriş denemesi engellendi! Bu cihaz "${ownerName} (${deviceOwner.repCode})" plasiyerine kilitlidir; giriş denenen hesap: "${attemptedName} (${rCode})".`;

        await this.recordLoginLog({
          companyCode: deviceOwner.companyCode,
          repCode: rCode,
          fullName: attemptedName,
          accountRole: 'plasiyer',
          userAgent,
          deviceLabel: resolvedDevice,
          deviceId: cleanDeviceId,
          status: 'blocked',
          eventType: 'device_violation',
          violationType: 'DEVICE_BOUND_TO_OTHER_USER',
          violationDetail: detailMsg,
        }).catch(() => {});

        if (cCode !== deviceOwner.companyCode && targetLockEnabled) {
          await this.recordLoginLog({
            companyCode: cCode,
            repCode: rCode,
            fullName: attemptedName,
            accountRole: 'plasiyer',
            userAgent,
            deviceLabel: resolvedDevice,
            deviceId: cleanDeviceId,
            status: 'blocked',
            eventType: 'device_violation',
            violationType: 'DEVICE_BOUND_TO_OTHER_USER',
            violationDetail: detailMsg,
          }).catch(() => {});
        }

        return {
          blocked: true,
          deviceLockedViolation: true,
          violationType: 'DEVICE_BOUND_TO_OTHER_USER',
          ownerCompanyCode: deviceOwner.companyCode,
          ownerRepCode: deviceOwner.repCode,
          ownerName,
          attemptedName,
          detailMsg,
          error: `Bu cihaz "${ownerName} (${deviceOwner.repCode})" plasiyer hesabına kilitlenmiştir. Kilitlenen cihazdan başka bir plasiyer hesabıyla veya başka bir cihazdan giriş yapamazsınız. Giriş denemeniz yönetici loglarına bildirilmiştir.`,
        };
      }
    }

    // KURAL 2: Bu firmada cihaz kilidi aktifse ve plasiyer daha önce başka bir cihaza kilitlendiyse, başka cihazdan giremez!
    if (targetLockEnabled) {
      const acc = effectiveAttemptedAcc;
      if (acc && acc.accountRole !== 'manager' && acc.boundDeviceId) {
        if (!cleanDeviceId || acc.boundDeviceId !== cleanDeviceId) {
          const accName =
            [acc.firstName, acc.lastName].filter(Boolean).join(' ').trim() || acc.repCode;
          const lockedLabel = acc.boundDeviceLabel || 'Kayıtlı Cihaz';
          const detailMsg = `Plasiyer farklı bir cihazdan giriş yapmak istedi ve engellendi! Kayıtlı kilitli cihazı: "${lockedLabel}" • Giriş denenen cihaz: "${resolvedDevice}".`;

          await this.recordLoginLog({
            companyCode: cCode,
            repCode: acc.repCode,
            firstName: acc.firstName,
            lastName: acc.lastName,
            fullName: accName,
            accountRole: 'plasiyer',
            userAgent,
            deviceLabel: resolvedDevice,
            deviceId: cleanDeviceId || undefined,
            status: 'blocked',
            eventType: 'device_violation',
            violationType: 'USER_BOUND_TO_OTHER_DEVICE',
            violationDetail: detailMsg,
          }).catch(() => {});

          return {
            blocked: true,
            deviceLockedViolation: true,
            violationType: 'USER_BOUND_TO_OTHER_DEVICE',
            ownerCompanyCode: cCode,
            ownerRepCode: acc.repCode,
            ownerName: accName,
            detailMsg,
            error: `Hesabınız ilk giriş yaptığınız cihaza (${lockedLabel}) kilitlenmiştir. Başka bir cihazla / cihazdan giriş yapamazsınız. Giriş denemeniz yönetici loglarına bildirilmiştir.`,
          };
        }
      }
    }

    return { blocked: false };
  },

  async verifyAndBindPlasiyerDevice({
    companyCode,
    repCode,
    verifiedAccount,
    deviceId,
    deviceLabel,
    userAgent,
  }) {
    const cCode = String(companyCode || verifiedAccount?.companyCode || '').trim().toUpperCase();
    const rCode = String(repCode || verifiedAccount?.repCode || '').trim().toUpperCase();
    const cleanDeviceId = String(deviceId || '').trim();
    const resolvedDevice = detectLoginDeviceLabel(userAgent, deviceLabel);

    if (!cCode || cCode === ADMIN_COMPANY_CODE || !rCode) {
      return { blocked: false, account: verifiedAccount, newlyBound: false };
    }

    return runSerialized(async () => {
      const store = await readRawStore();
      const targetProfile = store.profiles.find((p) => p.code === cCode);
      const lockEnabled = isCompanyDeviceLockEnabled(cCode, targetProfile);

      const idx = store.accounts.findIndex(
        (a) => a.companyCode === cCode && a.repCode === rCode
      );
      const existingAcc = idx >= 0 ? store.accounts[idx] : verifiedAccount;
      const role =
        verifiedAccount?.accountRole === 'manager' || existingAcc?.accountRole === 'manager' || rCode === 'YONETICI'
          ? 'manager'
          : 'plasiyer';

      // YÖNETİCİLERDE HİÇBİR CİHAZ KISITLAMASI YOKTUR — Cihaz kilitlemez ve her cihazdan girebilir
      if (!lockEnabled || role === 'manager') {
        return { blocked: false, account: existingAcc || verifiedAccount, newlyBound: false };
      }

      if (!cleanDeviceId) {
        return {
          blocked: true,
          deviceLockedViolation: true,
          violationType: 'USER_BOUND_TO_OTHER_DEVICE',
          error: 'Cihaz kimliği doğrulanamadı. Başka bir cihazla / cihazdan giriş yapamazsınız.',
        };
      }

      // 0) Daha önce kilitlenip sıfırlanmış eski cihaz kontrolü
      const mergedOwnRevoked = Array.from(
        new Set([
          ...(Array.isArray(existingAcc?.revokedDeviceIds) ? existingAcc.revokedDeviceIds : []),
          ...(Array.isArray(verifiedAccount?.revokedDeviceIds) ? verifiedAccount.revokedDeviceIds : []),
        ])
      );
      const isRevoked =
        mergedOwnRevoked.includes(cleanDeviceId) ||
        store.accounts.some((a) => {
          if (!a || a.accountRole === 'manager') return false;
          const ownerProf = store.profiles.find((p) => p.code === a.companyCode);
          if (!isCompanyDeviceLockEnabled(a.companyCode, ownerProf)) return false;
          return Array.isArray(a.revokedDeviceIds) && a.revokedDeviceIds.includes(cleanDeviceId);
        });
      if (isRevoked) {
        return {
          blocked: true,
          deviceLockedViolation: true,
          violationType: 'REVOKED_DEVICE_BLOCKED',
          error:
            'Bu cihaz daha önce kilitlenip yönetici tarafından sıfırlanmıştır. Daha önce kilitlenen bu cihazdan tekrar giriş yapılamaz; lütfen yeni cihazınızdan giriş yapınız.',
        };
      }

      // 1) Kilitli cihazdan başka plasiyer kontrolü
      const deviceOwner = store.accounts.find((a) => {
        if (!a || a.accountRole === 'manager' || !a.boundDeviceId) return false;
        if (a.boundDeviceId !== cleanDeviceId) return false;
        const ownerProf = store.profiles.find((p) => p.code === a.companyCode);
        if (!isCompanyDeviceLockEnabled(a.companyCode, ownerProf)) return false;
        return !(a.companyCode === cCode && a.repCode === rCode);
      });
      if (deviceOwner) {
        const ownerName =
          [deviceOwner.firstName, deviceOwner.lastName].filter(Boolean).join(' ').trim() ||
          deviceOwner.repCode;
        return {
          blocked: true,
          deviceLockedViolation: true,
          violationType: 'DEVICE_BOUND_TO_OTHER_USER',
          error: `Bu cihaz "${ownerName} (${deviceOwner.repCode})" plasiyer hesabına kilitlenmiştir. Kilitlenen cihazdan başka bir plasiyer hesabıyla veya başka bir cihazdan giriş yapamazsınız.`,
        };
      }

      // 2) Hesap zaten farklı bir cihaza kilitliyse engelle
      const currentBoundId = existingAcc?.boundDeviceId || verifiedAccount?.boundDeviceId;
      if (currentBoundId && currentBoundId !== cleanDeviceId) {
        const lockedLabel =
          existingAcc?.boundDeviceLabel || verifiedAccount?.boundDeviceLabel || 'Kayıtlı Cihaz';
        return {
          blocked: true,
          deviceLockedViolation: true,
          violationType: 'USER_BOUND_TO_OTHER_DEVICE',
          error: `Hesabınız ilk giriş yaptığınız cihaza (${lockedLabel}) kilitlenmiştir. Başka bir cihazla / cihazdan giriş yapamazsınız. Giriş denemeniz yönetici loglarına bildirilmiştir.`,
        };
      }

      // 3) Plasiyer İLK KEZ (veya yönetici sıfırlaması sonrası yeni cihazdan ilk kez) giriş yapıyorsa bu cihaza kilitle!
      const nowIso = new Date().toISOString();
      if (!currentBoundId || existingAcc?.boundDeviceLabel !== resolvedDevice) {
        const wasUnbound = !currentBoundId;
        const updatedAcc = normalizeAccount({
          ...(existingAcc || verifiedAccount),
          companyCode: cCode,
          repCode: rCode,
          boundDeviceId: cleanDeviceId,
          boundDeviceLabel: resolvedDevice,
          boundAt: existingAcc?.boundAt || verifiedAccount?.boundAt || nowIso,
          revokedDeviceIds: mergedOwnRevoked.length > 0 ? mergedOwnRevoked : undefined,
          deviceLockUpdatedAt: wasUnbound
            ? nowIso
            : existingAcc?.deviceLockUpdatedAt || verifiedAccount?.deviceLockUpdatedAt || nowIso,
          updatedAt: nowIso,
        });
        if (idx >= 0) {
          store.accounts[idx] = updatedAcc;
        } else {
          store.accounts.push(updatedAcc);
        }
        await writeRawStore(store);
        return { blocked: false, account: updatedAcc, newlyBound: wasUnbound };
      }

      return { blocked: false, account: existingAcc, newlyBound: false };
    });
  },

  async resetAccountDeviceLock({ companyCode, repCode, resetBy = 'YONETICI', fallbackBoundDeviceId = '', fallbackBoundDeviceLabel = '', fallbackRevokedDeviceIds = [] }) {
    const cCode = String(companyCode || '').trim().toUpperCase();
    const rCode = String(repCode || '').trim().toUpperCase();
    if (!cCode || !rCode) {
      throw new Error('Firma kodu ve plasiyer kodu zorunludur.');
    }

    const res = await runSerialized(async () => {
      const store = await readRawStore();
      const idx = store.accounts.findIndex(
        (a) => a.companyCode === cCode && a.repCode === rCode
      );
      if (idx < 0) {
        throw new Error('Plasiyer hesabı bulunamadı.');
      }
      const prev = store.accounts[idx];
      const prevDeviceId = String(prev.boundDeviceId || fallbackBoundDeviceId || '').trim();
      const prevDeviceLabel = String(
        prev.boundDeviceLabel || fallbackBoundDeviceLabel || 'Kayıtlı Cihaz'
      ).trim();
      const nextRevoked = Array.from(
        new Set([
          ...(Array.isArray(prev.revokedDeviceIds) ? prev.revokedDeviceIds : []),
          ...(Array.isArray(fallbackRevokedDeviceIds) ? fallbackRevokedDeviceIds : []),
          ...(prevDeviceId ? [prevDeviceId] : []),
        ])
      );
      const nowIso = new Date().toISOString();
      const updated = normalizeAccount({
        ...prev,
        boundDeviceId: undefined,
        boundDeviceLabel: undefined,
        boundAt: undefined,
        revokedDeviceIds: nextRevoked.length > 0 ? nextRevoked : undefined,
        deviceLockUpdatedAt: nowIso,
        updatedAt: nowIso,
      });
      store.accounts[idx] = updated;
      await writeRawStore(store);
      return {
        account: updated,
        prevDeviceLabel,
        prevDeviceId,
        companyAccounts: store.accounts.filter((a) => a.companyCode === cCode),
        accounts: store.accounts,
      };
    });

    const fullName =
      [res.account.firstName, res.account.lastName].filter(Boolean).join(' ').trim() ||
      rCode;
    await this.recordLoginLog({
      companyCode: cCode,
      repCode: rCode,
      fullName,
      accountRole: res.account.accountRole || 'plasiyer',
      deviceLabel: `Yönetici İşlemi (${resetBy})`,
      status: 'success',
      eventType: 'device_reset',
      violationDetail: `Cihaz kilidi yönetici (${resetBy}) tarafından sıfırlandı. Eski cihaz (${res.prevDeviceLabel}) kalıcı olarak engellendi; plasiyer yeni bir cihazdan ilk giriş yaptığında o cihaza kilitlenecektir.`,
    }).catch(() => {});

    return res;
  },

  async getCompanyLoginLogs(companyCode) {
    const companyKey = sanitizeCompanyLogKey(companyCode);
    if (!companyKey || companyKey === ADMIN_COMPANY_CODE) {
      return { companyCode: companyKey, totalCount: 0, todayCount: 0, entries: [], summary: [] };
    }
    const [rawEntries, store] = await Promise.all([
      readCompanyLoginLogsRaw(companyKey),
      readRawStore().catch(() => createEmptyStore()),
    ]);
    const firmAccounts = (store.accounts || []).filter((a) => a.companyCode === companyKey);
    return buildLoginLogsPayload(companyKey, rawEntries, firmAccounts);
  },

  async clearCompanyLoginLogs(companyCode, repCode = '') {
    const companyKey = sanitizeCompanyLogKey(companyCode);
    const cleanRep = String(repCode || '').trim().toUpperCase();
    if (!companyKey || companyKey === ADMIN_COMPANY_CODE) {
      return { companyCode: companyKey, totalCount: 0, todayCount: 0, entries: [], summary: [] };
    }

    return runCompanyLogSerialized(companyKey, async () => {
      let nextEntries = [];
      if (cleanRep) {
        const existing = await readCompanyLoginLogsRaw(companyKey);
        nextEntries = existing.filter(
          (e) => String(e?.repCode || '').trim().toUpperCase() !== cleanRep
        );
      }
      await writeCompanyLoginLogsRaw(companyKey, nextEntries);
      const store = await readRawStore().catch(() => createEmptyStore());
      const firmAccounts = (store.accounts || []).filter((a) => a.companyCode === companyKey);
      return buildLoginLogsPayload(companyKey, nextEntries, firmAccounts);
    });
  },
};
