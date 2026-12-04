import type {
  AuthUser,
  CompanyLoginLogsResponse,
  CompanyProfile,
  FirmAccountRole,
  PlasiyerAccount,
  PlasiyerLoginLogEntry,
  PlasiyerLoginRepSummary,
  SalesRep,
  ServerConfig,
} from '../types';
import { buildSqlHeaders, isDemoMode, resolveApiBaseUrlAsync } from './apiService';

const ACCOUNTS_STORAGE_KEY = 'plasiyer_rep_accounts';
const PROFILES_STORAGE_KEY = 'plasiyer_company_profiles';
const SERVER_CONFIG_KEY = 'plasiyer_server_config';
const REP_STORAGE_KEY = 'plasiyer_rep';
const AUTH_USER_KEY = 'plasiyer_auth_user';
const AUTH_TOKEN_KEY = 'plasiyer_auth_token';
const ADMIN_SESSION_CRED_KEY = 'plasiyer_admin_session_cred';
const PENDING_LOGIN_LOGS_KEY = 'plasiyer_pending_login_logs_v1';
const LOCAL_LOGIN_LOGS_PREFIX = 'plasiyer_login_logs_cache_';
const CLIENT_DEVICE_ID_KEY = 'polatlar_device_lock_id_v1';
const CLIENT_DEVICE_COOKIE = 'polatlar_dev_id';
const LOCAL_BOUND_OWNER_KEY = 'polatlar_device_bound_owner_v1';

// GUNEYLERLUKS öncesinde kurulmuş muaf firmalar; GUNEYLERLUKS ve sonraki tüm firmalarda 1'e 1 Cihaz Kilidi aktiftir.
export const LEGACY_DEVICE_UNLOCKED_COMPANIES = new Set<string>([
  'POLATLARYAZILIM',
  'GUNEYLERTOPTAN',
  '01',
  '02',
  'POLATLAR',
]);

export function isCompanyDeviceLockActive(
  companyCode?: string | null,
  explicitFlag?: boolean
): boolean {
  const cCode = (companyCode || '').trim().toUpperCase();
  if (!cCode || LEGACY_DEVICE_UNLOCKED_COMPANIES.has(cCode)) return false;
  if (typeof explicitFlag === 'boolean') return explicitFlag;
  return true;
}

function readCookieValue(name: string): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.match(
    new RegExp('(?:^|;\\s*)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)')
  );
  return match ? decodeURIComponent(match[1]) : '';
}

function writePersistentCookie(name: string, value: string): void {
  if (typeof document === 'undefined') return;
  try {
    document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=315360000; Path=/; SameSite=Lax`;
  } catch {
    // ignore cookie error
  }
}

export function getOrCreateClientDeviceId(): string {
  if (typeof window === 'undefined') return 'server-env';
  let id = '';
  try {
    id = (localStorage.getItem(CLIENT_DEVICE_ID_KEY) || '').trim();
  } catch {
    // ignore
  }
  if (!id) {
    id = readCookieValue(CLIENT_DEVICE_COOKIE).trim();
  }
  if (!id) {
    const randHex =
      typeof crypto !== 'undefined' && crypto.getRandomValues
        ? Array.from(crypto.getRandomValues(new Uint8Array(12)))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('')
        : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
    id = `dev-${Date.now().toString(36)}-${randHex}`;
  }
  try {
    localStorage.setItem(CLIENT_DEVICE_ID_KEY, id);
  } catch {
    // ignore
  }
  writePersistentCookie(CLIENT_DEVICE_COOKIE, id);
  return id;
}

interface LocalBoundOwnerInfo {
  companyCode: string;
  repCode: string;
  fullName: string;
  deviceId: string;
}

function saveLocalBoundOwner(info: LocalBoundOwnerInfo | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!info) {
      localStorage.removeItem(LOCAL_BOUND_OWNER_KEY);
    } else {
      localStorage.setItem(LOCAL_BOUND_OWNER_KEY, JSON.stringify(info));
    }
  } catch {
    // ignore
  }
}

function readLocalBoundOwner(): LocalBoundOwnerInfo | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LOCAL_BOUND_OWNER_KEY);
    return raw ? (JSON.parse(raw) as LocalBoundOwnerInfo) : null;
  } catch {
    return null;
  }
}

function getClientDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Tarayıcı';
  const ua = navigator.userAgent || '';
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
  return 'Web Tarayıcı';
}

function formatLocalLogParts(isoStr: string): {
  iso: string;
  isoDate: string;
  dateTR: string;
  timeTR: string;
} {
  const d = new Date(isoStr);
  const valid = Number.isNaN(d.getTime()) ? new Date() : d;
  try {
    const isoDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(valid);
    const [yyyy, mm, dd] = isoDate.split('-');
    const timeTR = new Intl.DateTimeFormat('tr-TR', {
      timeZone: 'Europe/Istanbul',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(valid);
    return {
      iso: valid.toISOString(),
      isoDate,
      dateTR: `${dd}.${mm}.${yyyy}`,
      timeTR,
    };
  } catch {
    const iso = valid.toISOString();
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

export const ADMIN_COMPANY_CODE = 'POLATLAR';
export const ADMIN_USERNAME = 'admin';
// Süper yönetici şifresi istemci kodunda AÇIK METİN OLARAK TUTULMAZ (Tek yönlü SHA-256 özeti)
const ADMIN_CREDENTIAL_SHA256 =
  '7a392f0eac4fd9dce75fddd1c075cee0c76bc64898e5bbaa86b1d4eb54355305';

async function computeSha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(input);
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '';
}

export const LICENSE_EXPIRED_MESSAGE =
  'Lisans süreniz dolmuştur. Lütfen servis sağlayıcınız ile görüşünüz';
export const LICENSE_EXPIRED_SESSION_KEY = 'polatlar_license_expired_notice';

export function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isLicenseExpired(expireDate?: string | null): boolean {
  if (!expireDate) return false;
  const exp = expireDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) return false;
  return exp < getLocalTodayIso();
}

export function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const cleaned = (fullName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return { firstName: '', lastName: '' };
  const parts = cleaned.split(' ');
  if (parts.length === 1) {
    return { firstName: parts[0], lastName: '' };
  }
  const lastName = parts[parts.length - 1];
  const firstName = parts.slice(0, -1).join(' ');
  return { firstName, lastName };
}

export function formatFullName(firstName: string, lastName: string): string {
  return [firstName?.trim() || '', lastName?.trim() || ''].filter(Boolean).join(' ').trim();
}

const makeAccountKey = (companyCode: string, repCode: string): string =>
  `${companyCode.trim().toUpperCase()}::${repCode.trim().toUpperCase()}`;

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
}

function encodeBase64UrlUtf8(str: string): string {
  return encodeBase64Utf8(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64UrlUtf8(encoded: string): string {
  let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) {
    b64 += '=';
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function isUntouchedDefaultServerConfig(cfg?: ServerConfig | null): boolean {
  if (!cfg || !cfg.companyCode) return true;
  const code = cfg.companyCode.trim().toUpperCase();
  if (!code || code === ADMIN_COMPANY_CODE) return true;
  const title = (cfg.companyTitle || '').trim();
  const host = (cfg.sqlHost || '').trim().toLowerCase();
  if (
    code === '01' &&
    (host === '' || host === 'localhost') &&
    (!title || title.includes('Ahmet Gıda') || title.includes('Demo & Çevrimdışı'))
  ) {
    return true;
  }
  return false;
}

export const plasiyerAuthService = {
  async fetchRegistryApi(subpath: string, init?: RequestInit): Promise<Response> {
    try {
      const baseUrl = await resolveApiBaseUrlAsync();
      if (baseUrl && baseUrl !== '/api') {
        const localRes = await fetch(`${baseUrl}/registry${subpath}`, init);
        if (localRes.ok) {
          return localRes;
        }
      }
    } catch {
      // Yerel köprü erişilemezse doğrudan bulut endpoint'ine devam et
    }
    return fetch(`/api/registry${subpath}`, init);
  },

  buildAdminHeaders(): Record<string, string> {
    if (typeof window === 'undefined') return {};
    const token =
      localStorage.getItem(AUTH_TOKEN_KEY) || sessionStorage.getItem(AUTH_TOKEN_KEY) || '';
    const sessionCred = sessionStorage.getItem(ADMIN_SESSION_CRED_KEY) || '';
    const headers: Record<string, string> = {};
    if (token) {
      headers['X-Auth-Token'] = token;
      headers['X-Admin-Auth'] = encodeBase64Utf8(
        `${ADMIN_COMPANY_CODE}:${ADMIN_USERNAME}:${token}`
      );
    }
    if (sessionCred) {
      headers['X-Admin-Auth'] = sessionCred;
    }
    return headers;
  },

  buildRegistryAuthHeaders(overrideCompanyCode?: string): Record<string, string> {
    if (typeof window === 'undefined') return {};
    try {
      const role = localStorage.getItem('b2b_user_role');
      const authRaw = localStorage.getItem(AUTH_USER_KEY);
      const authUser = authRaw ? (JSON.parse(authRaw) as AuthUser) : null;
      const token =
        localStorage.getItem(AUTH_TOKEN_KEY) ||
        sessionStorage.getItem(AUTH_TOKEN_KEY) ||
        authUser?.token ||
        '';

      if (role === 'admin' || authUser?.role === 'admin') {
        return this.buildAdminHeaders();
      }

      const headers: Record<string, string> = {};
      if (token) {
        headers['X-Auth-Token'] = token;
      }

      const cCode = (overrideCompanyCode || authUser?.companyCode || '').trim().toUpperCase();
      const rCode = (authUser?.salesRepCode || authUser?.code || '').trim().toUpperCase();
      if (cCode && rCode) {
        const localAcc = this.getLocalAccounts().find(
          (a) => a.companyCode.toUpperCase() === cCode && a.repCode.toUpperCase() === rCode
        );
        if (localAcc?.password || token) {
          headers['X-Plasiyer-Auth'] = encodeBase64Utf8(
            JSON.stringify({
              companyCode: cCode,
              repCode: rCode,
              password: localAcc?.password || '',
              token: token || undefined,
            })
          );
        }
      }
      return headers;
    } catch {
      // ignore storage errors
    }
    return {};
  },

  getLocalAccounts(): PlasiyerAccount[] {
    if (typeof window === 'undefined') return [];
    const raw = localStorage.getItem(ACCOUNTS_STORAGE_KEY);
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // ignore parse errors
      }
    }

    // Henüz plasiyer hesabı tanımlanmadıysa mevcut ayarlarla başlangıç kaydı oluştur
    let defaultCompany = 'OSMANLI';
    try {
      const cfgRaw = localStorage.getItem(SERVER_CONFIG_KEY);
      if (cfgRaw) {
        const cfg = JSON.parse(cfgRaw) as ServerConfig;
        if (cfg.companyCode?.trim()) {
          defaultCompany = cfg.companyCode.trim().toUpperCase();
        }
      }
    } catch {
      // ignore
    }

    let defaultCode = 'PLS01';
    let defaultFirst = 'Ahmet';
    let defaultLast = 'Yılmaz';
    let defaultPassword = '1234';
    try {
      const repRaw = localStorage.getItem(REP_STORAGE_KEY);
      if (repRaw) {
        const rep = JSON.parse(repRaw) as SalesRep;
        if (rep.code?.trim()) defaultCode = rep.code.trim().toUpperCase();
        if (rep.firstName !== undefined || rep.lastName !== undefined) {
          defaultFirst = rep.firstName || '';
          defaultLast = rep.lastName || '';
        } else if (rep.name) {
          const split = splitFullName(rep.name);
          defaultFirst = split.firstName;
          defaultLast = split.lastName;
        }
        if (rep.password) defaultPassword = rep.password;
      }
    } catch {
      // ignore
    }

    const seeded: PlasiyerAccount[] = [
      {
        id: `acc-${defaultCompany}-${defaultCode}`,
        companyCode: defaultCompany,
        repCode: defaultCode,
        firstName: defaultFirst || 'Ahmet',
        lastName: defaultLast || 'Yılmaz',
        password: defaultPassword,
        isDefaultSeed: true,
        updatedAt: new Date().toISOString(),
      },
    ];
    localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(seeded));
    return seeded;
  },

  saveLocalAccounts(accounts: PlasiyerAccount[]): void {
    if (typeof window === 'undefined') return;
    localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(accounts));
  },

  hasOnlyDefaultSeed(): boolean {
    const list = this.getLocalAccounts();
    return list.length === 1 && Boolean(list[0]?.isDefaultSeed);
  },

  upsertAccountLocal(input: {
    companyCode: string;
    repCode: string;
    firstName: string;
    lastName: string;
    password: string;
    accountRole?: FirmAccountRole;
    isErpSynced?: boolean;
    erpCariId?: string;
    erpCariCode?: string;
    locationName?: string;
    viewAllRoutes?: boolean;
    allowedRouteRegions?: string[];
    erpAssignedRegions?: string[];
    viewAllStocks?: boolean;
    allowedStockGroups?: string[];
    erpAssignedStockGroups?: string[];
    erpForbiddenStockGroups?: string[];
    canEditDocs?: boolean;
    canSellOutOfStock?: boolean;
    canEditPrices?: boolean;
    boundDeviceId?: string;
    boundDeviceLabel?: string;
    boundAt?: string;
    revokedDeviceIds?: string[];
    deviceLockUpdatedAt?: string;
    updatedAt?: string;
  }): PlasiyerAccount {
    const companyCode = input.companyCode.trim().toUpperCase();
    const repCode = input.repCode.trim().toUpperCase();
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const password = input.password;

    const current = this.getLocalAccounts().filter(
      (a) =>
        !a.isDefaultSeed ||
        makeAccountKey(a.companyCode, a.repCode) !== makeAccountKey(companyCode, repCode)
    );
    const targetKey = makeAccountKey(companyCode, repCode);
    const existingIdx = current.findIndex(
      (a) => makeAccountKey(a.companyCode, a.repCode) === targetKey
    );
    const existing = existingIdx >= 0 ? current[existingIdx] : undefined;
    const resolvedRole: FirmAccountRole =
      input.accountRole === 'manager' || input.accountRole === 'plasiyer'
        ? input.accountRole
        : existing?.accountRole === 'manager'
        ? 'manager'
        : 'plasiyer';

    const updatedAccount: PlasiyerAccount = {
      id: `acc-${companyCode}-${repCode}`,
      companyCode,
      repCode,
      firstName,
      lastName,
      password,
      accountRole: resolvedRole,
      isDefaultSeed: false,
      isErpSynced: input.isErpSynced ?? existing?.isErpSynced,
      erpCariId: input.erpCariId ?? existing?.erpCariId,
      erpCariCode: input.erpCariCode ?? existing?.erpCariCode,
      locationName: input.locationName ?? existing?.locationName,
      viewAllRoutes: input.viewAllRoutes ?? existing?.viewAllRoutes ?? false,
      allowedRouteRegions:
        input.allowedRouteRegions !== undefined
          ? input.allowedRouteRegions
          : existing?.allowedRouteRegions,
      erpAssignedRegions: input.erpAssignedRegions ?? existing?.erpAssignedRegions,
      viewAllStocks: input.viewAllStocks ?? existing?.viewAllStocks ?? false,
      allowedStockGroups:
        input.allowedStockGroups !== undefined
          ? input.allowedStockGroups
          : existing?.allowedStockGroups,
      erpAssignedStockGroups: input.erpAssignedStockGroups ?? existing?.erpAssignedStockGroups,
      erpForbiddenStockGroups: input.erpForbiddenStockGroups ?? existing?.erpForbiddenStockGroups,
      canEditDocs:
        input.canEditDocs !== undefined
          ? input.canEditDocs
          : resolvedRole === 'manager'
          ? existing?.canEditDocs ?? true
          : Boolean(existing?.canEditDocs),
      canSellOutOfStock:
        input.canSellOutOfStock !== undefined
          ? input.canSellOutOfStock
          : resolvedRole === 'manager'
          ? existing?.canSellOutOfStock ?? true
          : Boolean(existing?.canSellOutOfStock),
      canEditPrices:
        input.canEditPrices !== undefined
          ? input.canEditPrices
          : resolvedRole === 'manager'
          ? existing?.canEditPrices ?? true
          : Boolean(existing?.canEditPrices),
      boundDeviceId:
        resolvedRole === 'manager'
          ? undefined
          : input.boundDeviceId !== undefined
          ? input.boundDeviceId || undefined
          : existing?.boundDeviceId,
      boundDeviceLabel:
        resolvedRole === 'manager'
          ? undefined
          : input.boundDeviceLabel !== undefined
          ? input.boundDeviceLabel || undefined
          : existing?.boundDeviceLabel,
      boundAt:
        resolvedRole === 'manager'
          ? undefined
          : input.boundAt !== undefined
          ? input.boundAt || undefined
          : existing?.boundAt,
      revokedDeviceIds:
        resolvedRole === 'manager'
          ? undefined
          : input.revokedDeviceIds !== undefined
          ? input.revokedDeviceIds
          : existing?.revokedDeviceIds,
      deviceLockUpdatedAt:
        resolvedRole === 'manager'
          ? undefined
          : input.deviceLockUpdatedAt !== undefined
          ? input.deviceLockUpdatedAt || undefined
          : existing?.deviceLockUpdatedAt,
      updatedAt: input.updatedAt || new Date().toISOString(),
    };

    let next: PlasiyerAccount[];
    if (existingIdx >= 0) {
      next = [...current];
      next[existingIdx] = updatedAccount;
    } else {
      const withoutUntouchedSeed = current.filter((a) => !a.isDefaultSeed);
      next = [...withoutUntouchedSeed, updatedAccount];
    }

    this.saveLocalAccounts(next);
    return updatedAccount;
  },

  async upsertAccount(
    input: {
      companyCode: string;
      repCode: string;
      firstName: string;
      lastName: string;
      password: string;
      accountRole?: FirmAccountRole;
      viewAllRoutes?: boolean;
      allowedRouteRegions?: string[];
      viewAllStocks?: boolean;
      allowedStockGroups?: string[];
      canEditDocs?: boolean;
      canSellOutOfStock?: boolean;
      canEditPrices?: boolean;
    },
    serverConfig?: ServerConfig
  ): Promise<PlasiyerAccount> {
    const authHeaders = this.buildRegistryAuthHeaders(input.companyCode);
    const savedLocal = this.upsertAccountLocal(input);
    const payload = {
      companyCode: savedLocal.companyCode,
      repCode: savedLocal.repCode,
      firstName: savedLocal.firstName,
      lastName: savedLocal.lastName,
      password: savedLocal.password,
      accountRole: savedLocal.accountRole || 'plasiyer',
      viewAllRoutes: Boolean(savedLocal.viewAllRoutes),
      allowedRouteRegions: savedLocal.allowedRouteRegions,
      viewAllStocks: Boolean(savedLocal.viewAllStocks),
      allowedStockGroups: savedLocal.allowedStockGroups,
      canEditDocs: Boolean(savedLocal.canEditDocs),
      canSellOutOfStock: Boolean(savedLocal.canSellOutOfStock),
      canEditPrices: Boolean(savedLocal.canEditPrices),
    };

    // 1. Merkezi bulut kaydına (ve buluttan erişilebiliyorsa SQL'e) yaz
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        await fetch('/api/plasiyers', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
            ...(serverConfig && !isDemoMode(serverConfig) ? buildSqlHeaders(serverConfig) : {}),
          },
          body: JSON.stringify(payload),
        });
      } catch {
        // Çevrimdışı durumda yerel kayıt yeterlidir
      }

      // 2. Eğer yerel köprü (localhost:4000) kullanılıyorsa oraya da senkronize et
      if (serverConfig && !isDemoMode(serverConfig)) {
        try {
          const baseUrl = await resolveApiBaseUrlAsync(serverConfig);
          if (baseUrl !== '/api') {
            await fetch(`${baseUrl}/plasiyers`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...authHeaders,
                ...buildSqlHeaders(serverConfig),
              },
              body: JSON.stringify(payload),
            });
          }
        } catch {
          // ignore local bridge warning
        }
      }
    }

    return savedLocal;
  },

  async deleteAccount(
    companyCode: string,
    repCode: string,
    serverConfig?: ServerConfig
  ): Promise<PlasiyerAccount[]> {
    const targetKey = makeAccountKey(companyCode, repCode);
    const remaining = this.getLocalAccounts().filter(
      (a) => makeAccountKey(a.companyCode, a.repCode) !== targetKey
    );
    this.saveLocalAccounts(remaining);

    const authHeaders = this.buildRegistryAuthHeaders(companyCode);
    const qs = `companyCode=${encodeURIComponent(companyCode)}&repCode=${encodeURIComponent(repCode)}`;

    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        await fetch(`/api/plasiyers?${qs}`, {
          method: 'DELETE',
          headers: {
            ...authHeaders,
            ...(serverConfig && !isDemoMode(serverConfig) ? buildSqlHeaders(serverConfig) : {}),
          },
        });
      } catch {
        // ignore network error
      }

      if (serverConfig && !isDemoMode(serverConfig)) {
        try {
          const baseUrl = await resolveApiBaseUrlAsync(serverConfig);
          if (baseUrl !== '/api') {
            await fetch(`${baseUrl}/plasiyers?${qs}`, {
              method: 'DELETE',
              headers: {
                ...authHeaders,
                ...buildSqlHeaders(serverConfig),
              },
            });
          }
        } catch {
          // ignore
        }
      }
    }

    return remaining;
  },

  async syncAccountsFromSql(serverConfig?: ServerConfig): Promise<PlasiyerAccount[]> {
    const localList = this.getLocalAccounts();
    if (typeof navigator !== 'undefined' && !navigator.onLine) return localList;

    const targetCompany = (serverConfig?.companyCode || '').trim().toUpperCase();
    const authHeaders = this.buildRegistryAuthHeaders(targetCompany || undefined);
    const qs =
      targetCompany && targetCompany !== ADMIN_COMPANY_CODE
        ? `?companyCode=${encodeURIComponent(targetCompany)}`
        : '';

    try {
      const res = await fetch(`/api/plasiyers${qs}`, {
        headers: {
          ...authHeaders,
          ...(serverConfig && !isDemoMode(serverConfig) ? buildSqlHeaders(serverConfig) : {}),
        },
      });
      if (!res.ok) return localList;
      const data = await res.json();
      if (!Array.isArray(data?.accounts)) {
        return localList;
      }

      const map = new Map<string, PlasiyerAccount>();
      // Diğer firmalara ait yerel hesapları koru; hedef firmanın listesini bulut/SQL ile eşitle
      localList
        .filter((a) => !a.isDefaultSeed)
        .forEach((acc) => {
          if (!targetCompany || acc.companyCode.toUpperCase() !== targetCompany) {
            map.set(makeAccountKey(acc.companyCode, acc.repCode), acc);
          } else if (data.accounts.length === 0) {
            map.set(makeAccountKey(acc.companyCode, acc.repCode), acc);
          }
        });

      for (const remote of data.accounts as PlasiyerAccount[]) {
        if (!remote.companyCode || !remote.repCode || !remote.password) continue;
        const key = makeAccountKey(remote.companyCode, remote.repCode);
        const prev = map.get(key);
        map.set(key, {
          ...prev,
          id: `acc-${remote.companyCode.toUpperCase()}-${remote.repCode.toUpperCase()}`,
          companyCode: remote.companyCode.toUpperCase(),
          repCode: remote.repCode.toUpperCase(),
          firstName: remote.firstName || '',
          lastName: remote.lastName || '',
          password: remote.password,
          accountRole: remote.accountRole === 'manager' ? 'manager' : 'plasiyer',
          isDefaultSeed: false,
          isErpSynced: remote.isErpSynced ?? prev?.isErpSynced,
          erpCariId: remote.erpCariId ?? prev?.erpCariId,
          erpCariCode: remote.erpCariCode ?? prev?.erpCariCode,
          locationName: remote.locationName ?? prev?.locationName,
          viewAllRoutes: Boolean(remote.viewAllRoutes ?? prev?.viewAllRoutes),
          allowedRouteRegions: remote.allowedRouteRegions ?? prev?.allowedRouteRegions,
          erpAssignedRegions: remote.erpAssignedRegions ?? prev?.erpAssignedRegions,
          viewAllStocks: Boolean(remote.viewAllStocks ?? prev?.viewAllStocks),
          allowedStockGroups: remote.allowedStockGroups ?? prev?.allowedStockGroups,
          erpAssignedStockGroups: remote.erpAssignedStockGroups ?? prev?.erpAssignedStockGroups,
          erpForbiddenStockGroups: remote.erpForbiddenStockGroups ?? prev?.erpForbiddenStockGroups,
          canEditDocs:
            remote.accountRole === 'manager'
              ? remote.canEditDocs ?? prev?.canEditDocs ?? true
              : Boolean(remote.canEditDocs ?? prev?.canEditDocs),
          canSellOutOfStock:
            remote.accountRole === 'manager'
              ? remote.canSellOutOfStock ?? prev?.canSellOutOfStock ?? true
              : Boolean(remote.canSellOutOfStock ?? prev?.canSellOutOfStock),
          canEditPrices:
            remote.accountRole === 'manager'
              ? remote.canEditPrices ?? prev?.canEditPrices ?? true
              : Boolean(remote.canEditPrices ?? prev?.canEditPrices),
          boundDeviceId: remote.boundDeviceId || undefined,
          boundDeviceLabel: remote.boundDeviceLabel || undefined,
          boundAt: remote.boundAt || undefined,
          revokedDeviceIds: remote.revokedDeviceIds || undefined,
          deviceLockUpdatedAt: remote.deviceLockUpdatedAt || undefined,
          updatedAt: remote.updatedAt || new Date().toISOString(),
        });
      }

      const merged = Array.from(map.values());
      if (merged.length > 0) {
        this.saveLocalAccounts(merged);
        // Eğer bu cihaza bağlı plasiyerin kilidi yönetici tarafından sıfırlandıysa yerel kilit kaydını da temizle
        const localOwner = readLocalBoundOwner();
        const myDevId = getOrCreateClientDeviceId();
        if (localOwner && localOwner.deviceId === myDevId && localOwner.companyCode === targetCompany) {
          const matchedOwner = merged.find(
            (a) => a.companyCode === targetCompany && a.repCode === localOwner.repCode
          );
          if (matchedOwner && !matchedOwner.boundDeviceId) {
            saveLocalBoundOwner(null);
          }
        }
        return merged;
      }
    } catch {
      // ignore offline error
    }

    return localList;
  },

  /**
   * Yetkili Kurum (Admin) için PC ve Mobil dahil tüm cihazlar arasında
   * müşteri firmalarını ve plasiyer hesaplarını merkezi bulut ile çift yönlü senkronize eder.
   */
  async syncAdminCloudRegistry(): Promise<{
    synced: boolean;
    profiles: CompanyProfile[];
    accounts: PlasiyerAccount[];
  }> {
    const localProfiles = this.getCompanyProfiles();
    const realFirmCodes = new Set(localProfiles.map((p) => p.code.trim().toUpperCase()));
    const localRealAccounts = this.getLocalAccounts()
      .filter((a) => !a.isDefaultSeed || realFirmCodes.has(a.companyCode.trim().toUpperCase()))
      .map((a) => (a.isDefaultSeed ? { ...a, isDefaultSeed: false } : a));

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { synced: false, profiles: localProfiles, accounts: localRealAccounts };
    }

    try {
      const res = await this.fetchRegistryApi('/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.buildAdminHeaders(),
        },
        body: JSON.stringify({
          profiles: localProfiles,
          accounts: localRealAccounts,
        }),
      });

      if (!res.ok) {
        return { synced: false, profiles: localProfiles, accounts: localRealAccounts };
      }

      const data = await res.json();
      if (!data?.success) {
        return { synced: false, profiles: localProfiles, accounts: localRealAccounts };
      }

      const cloudProfiles: CompanyProfile[] = Array.isArray(data.profiles) ? data.profiles : [];
      const cloudAccounts: PlasiyerAccount[] = Array.isArray(data.accounts) ? data.accounts : [];

      this.saveCompanyProfiles(cloudProfiles);
      this.saveLocalAccounts(cloudAccounts);

      // Eğer SERVER_CONFIG_KEY içindeki firma bulutta güncellenmişse (örn: GUNEYLERB2B -> GUNEYLERB3B) anında eşitle; silinmişse temizle
      try {
        const cfgRaw = localStorage.getItem(SERVER_CONFIG_KEY);
        if (cfgRaw) {
          const cfg = JSON.parse(cfgRaw) as ServerConfig;
          const activeCode = (cfg.companyCode || '').trim().toUpperCase();
          if (
            activeCode &&
            activeCode !== ADMIN_COMPANY_CODE &&
            !isUntouchedDefaultServerConfig(cfg)
          ) {
            const matchedCloud = cloudProfiles.find(
              (p) => p.code.trim().toUpperCase() === activeCode
            );
            if (!matchedCloud) {
              localStorage.removeItem(SERVER_CONFIG_KEY);
            } else {
              const syncedCfg: ServerConfig = {
                ...cfg,
                ...this.profileToServerConfig(matchedCloud),
              };
              localStorage.setItem(SERVER_CONFIG_KEY, JSON.stringify(syncedCfg));
            }
          }
        }
      } catch {
        // ignore
      }

      return {
        synced: true,
        profiles: cloudProfiles,
        accounts: cloudAccounts,
      };
    } catch {
      return { synced: false, profiles: localProfiles, accounts: localRealAccounts };
    }
  },

  getCompanyProfiles(): CompanyProfile[] {
    if (typeof window === 'undefined') return [];
    let profiles: CompanyProfile[] = [];
    try {
      const raw = localStorage.getItem(PROFILES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          profiles = parsed.filter(
            (p) => p?.code && p.code.trim().toUpperCase() !== ADMIN_COMPANY_CODE
          );
        }
      }
    } catch {
      profiles = [];
    }

    // Aktif serverConfig gerçek bir müşteri firmasıysa ve listede yoksa otomatik dahil et
    try {
      const cfgRaw = localStorage.getItem(SERVER_CONFIG_KEY);
      if (cfgRaw) {
        const cfg = JSON.parse(cfgRaw) as ServerConfig;
        const activeCode = (cfg.companyCode || '').trim().toUpperCase();
        if (
          activeCode &&
          activeCode !== ADMIN_COMPANY_CODE &&
          !isUntouchedDefaultServerConfig(cfg)
        ) {
          const exists = profiles.some((p) => p.code.trim().toUpperCase() === activeCode);
          if (!exists) {
            profiles.unshift({
              id: `prof-${activeCode}`,
              name: cfg.companyTitle?.trim() || activeCode,
              code: activeCode,
              period: cfg.period || '2026',
              serverUrl: isDemoMode(cfg) ? 'demo' : '/api',
              companyTitle: cfg.companyTitle?.trim() || activeCode,
              sqlHost: cfg.sqlHost,
              sqlPort: cfg.sqlPort || '1433',
              sqlDatabase: cfg.sqlDatabase,
              sqlUser: cfg.sqlUser,
              sqlPassword: cfg.sqlPassword,
              licenseExpireDate: cfg.licenseExpireDate || '2027-12-31',
              updatedAt: '2020-01-01T00:00:00.000Z',
            });
          }
        }
      }
    } catch {
      // ignore
    }

    return profiles;
  },

  saveCompanyProfiles(profiles: CompanyProfile[]): void {
    if (typeof window === 'undefined') return;
    const filtered = profiles.filter(
      (p) => p?.code && p.code.trim().toUpperCase() !== ADMIN_COMPANY_CODE
    );
    localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(filtered));
  },

  saveCompanyProfileLocalOnly(
    profileInput: Omit<CompanyProfile, 'id'> & { id?: string }
  ): CompanyProfile {
    const codeUpper = profileInput.code.trim().toUpperCase();
    const profiles = this.getCompanyProfiles();

    const entry: CompanyProfile = {
      id: profileInput.id || `prof-${codeUpper}`,
      name: profileInput.companyTitle?.trim() || profileInput.name?.trim() || codeUpper,
      code: codeUpper,
      period: profileInput.period?.trim() || '2026',
      serverUrl: profileInput.serverUrl && profileInput.serverUrl !== 'demo' ? '/api' : 'demo',
      companyTitle: profileInput.companyTitle?.trim() || profileInput.name?.trim() || codeUpper,
      sqlHost: profileInput.sqlHost?.trim() || '',
      sqlPort: profileInput.sqlPort?.trim() || '1433',
      sqlDatabase: profileInput.sqlDatabase?.trim() || '',
      sqlUser: profileInput.sqlUser?.trim() || '',
      sqlPassword: profileInput.sqlPassword ?? '',
      licenseExpireDate: profileInput.licenseExpireDate?.trim() || '2027-12-31',
      isDefault: profileInput.isDefault,
      updatedAt: profileInput.updatedAt || new Date().toISOString(),
    };

    const idx = profiles.findIndex((p) => p.code.trim().toUpperCase() === codeUpper);
    if (idx >= 0) {
      profiles[idx] = { ...profiles[idx], ...entry };
    } else {
      profiles.unshift(entry);
    }

    this.saveCompanyProfiles(profiles);
    return entry;
  },

  upsertCompanyProfile(profileInput: Omit<CompanyProfile, 'id'> & { id?: string }): CompanyProfile {
    const entry = this.saveCompanyProfileLocalOnly({
      ...profileInput,
      updatedAt: new Date().toISOString(),
    });

    // Arka planda merkezi buluta da gönder (Admin oturumu açıksa)
    const adminHeaders = this.buildRegistryAuthHeaders();
    if (adminHeaders['X-Admin-Auth'] && (typeof navigator === 'undefined' || navigator.onLine)) {
      this.fetchRegistryApi('/companies', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...adminHeaders,
        },
        body: JSON.stringify({ profile: entry }),
      }).catch(() => {});
    }

    return entry;
  },

  async upsertCompanyProfileAsync(
    profileInput: Omit<CompanyProfile, 'id'> & { id?: string }
  ): Promise<CompanyProfile> {
    const entry = this.saveCompanyProfileLocalOnly({
      ...profileInput,
      updatedAt: new Date().toISOString(),
    });

    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const res = await this.fetchRegistryApi('/companies', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...this.buildAdminHeaders(),
          },
          body: JSON.stringify({ profile: entry }),
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.profiles)) {
            this.saveCompanyProfiles(data.profiles);
          }
          if (Array.isArray(data?.accounts)) {
            this.saveLocalAccounts(data.accounts);
          }
        }
      } catch {
        // Çevrimdışı durumda yerel kayıt sonraki senkronda buluta aktarılır
      }
    }

    return entry;
  },

  async syncErpPlasiyersForCompany(
    companyCode?: string,
    sqlConfig?: ServerConfig
  ): Promise<{
    success: boolean;
    syncedCount: number;
    erpPlasiyers: PlasiyerAccount[];
    accounts: PlasiyerAccount[];
    error?: string;
  }> {
    try {
      const baseUrl = await resolveApiBaseUrlAsync(sqlConfig);
      const res = await fetch(`${baseUrl}/plasiyers/sync-erp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.buildRegistryAuthHeaders(companyCode),
          ...(sqlConfig ? buildSqlHeaders(sqlConfig) : {}),
        },
        body: JSON.stringify({
          companyCode: (companyCode || '').trim().toUpperCase(),
          sqlConfig,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        if (Array.isArray(data.accounts)) {
          this.saveLocalAccounts(data.accounts);
        }
        return {
          success: true,
          syncedCount: Number(data.syncedCount || data.erpPlasiyers?.length || 0),
          erpPlasiyers: Array.isArray(data.erpPlasiyers) ? data.erpPlasiyers : [],
          accounts: Array.isArray(data.accounts) ? data.accounts : this.getLocalAccounts(),
        };
      }
      return {
        success: false,
        syncedCount: 0,
        erpPlasiyers: [],
        accounts: this.getLocalAccounts(),
        error: data?.error || 'ERP12 Personel kartlarından plasiyerler çekilemedi.',
      };
    } catch (err: any) {
      return {
        success: false,
        syncedCount: 0,
        erpPlasiyers: [],
        accounts: this.getLocalAccounts(),
        error: err?.message || 'ERP12 Personel senkronizasyonu sırasında bağlantı hatası oluştu.',
      };
    }
  },

  deleteCompanyProfile(codeOrId: string): CompanyProfile[] {
    const target = codeOrId.trim().toUpperCase();
    // SERVER_CONFIG_KEY içinde aynı firma varsa temizle ki yeniden dirilmesin
    try {
      const cfgRaw = localStorage.getItem(SERVER_CONFIG_KEY);
      if (cfgRaw) {
        const cfg = JSON.parse(cfgRaw) as ServerConfig;
        if ((cfg.companyCode || '').trim().toUpperCase() === target) {
          localStorage.removeItem(SERVER_CONFIG_KEY);
        }
      }
    } catch {
      // ignore
    }

    const remaining = this.getCompanyProfiles().filter(
      (p) => p.id.toUpperCase() !== target && p.code.trim().toUpperCase() !== target
    );
    this.saveCompanyProfiles(remaining);

    if (typeof navigator === 'undefined' || navigator.onLine) {
      this.fetchRegistryApi(`/companies/${encodeURIComponent(target)}`, {
        method: 'DELETE',
        headers: this.buildAdminHeaders(),
      }).catch(() => {});
    }

    return remaining;
  },

  async deleteCompanyProfileAsync(codeOrId: string): Promise<CompanyProfile[]> {
    const remaining = this.deleteCompanyProfile(codeOrId);
    const target = codeOrId.trim().toUpperCase();
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const res = await this.fetchRegistryApi(`/companies/${encodeURIComponent(target)}`, {
          method: 'DELETE',
          headers: this.buildAdminHeaders(),
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.profiles)) {
            this.saveCompanyProfiles(data.profiles);
            return data.profiles;
          }
        }
      } catch {
        // ignore offline error
      }
    }
    return remaining;
  },

  profileToServerConfig(profile: CompanyProfile): ServerConfig {
    return {
      apiUrl: profile.serverUrl && profile.serverUrl !== 'demo' ? '/api' : 'demo',
      companyCode: profile.code.trim().toUpperCase(),
      period: profile.period || '2026',
      autoSync: true,
      companyTitle: profile.companyTitle || profile.name,
      sqlHost: profile.sqlHost,
      sqlPort: profile.sqlPort || '1433',
      sqlDatabase: profile.sqlDatabase,
      sqlUser: profile.sqlUser,
      sqlPassword: profile.sqlPassword,
      licenseExpireDate: profile.licenseExpireDate || '2027-12-31',
    };
  },

  upsertCompanyProfileFromConfig(config: ServerConfig): void {
    if (typeof window === 'undefined' || !config.companyCode?.trim()) return;
    if (isUntouchedDefaultServerConfig(config)) return;
    const codeUpper = config.companyCode.trim().toUpperCase();
    if (codeUpper === ADMIN_COMPANY_CODE) return;

    this.upsertCompanyProfile({
      id: `prof-${codeUpper}`,
      name: config.companyTitle?.trim() || codeUpper,
      code: codeUpper,
      period: config.period || '2026',
      serverUrl: isDemoMode(config) ? 'demo' : '/api',
      companyTitle: config.companyTitle?.trim() || codeUpper,
      sqlHost: config.sqlHost,
      sqlPort: config.sqlPort,
      sqlDatabase: config.sqlDatabase,
      sqlUser: config.sqlUser,
      sqlPassword: config.sqlPassword,
      licenseExpireDate: config.licenseExpireDate,
    });
  },

  findServerConfigByCompanyCode(companyCode: string): ServerConfig | null {
    if (typeof window === 'undefined' || !companyCode.trim()) return null;
    const codeUpper = companyCode.trim().toUpperCase();

    const profiles = this.getCompanyProfiles();
    const found = profiles.find((p) => p.code?.trim().toUpperCase() === codeUpper);
    if (found) {
      return this.profileToServerConfig(found);
    }

    try {
      const cfgRaw = localStorage.getItem(SERVER_CONFIG_KEY);
      if (cfgRaw) {
        const cfg = JSON.parse(cfgRaw) as ServerConfig;
        if (cfg.companyCode?.trim().toUpperCase() === codeUpper) {
          return cfg;
        }
      }
    } catch {
      // ignore
    }

    return null;
  },

  syncLocalLicenseExpireDate(companyCode: string, licenseExpireDate?: string): void {
    if (typeof window === 'undefined' || !companyCode.trim() || !licenseExpireDate?.trim()) return;
    const codeUpper = companyCode.trim().toUpperCase();
    const exp = licenseExpireDate.trim();

    try {
      const profiles = this.getCompanyProfiles();
      let changed = false;
      const updatedProfiles = profiles.map((p) => {
        if (p.code?.trim().toUpperCase() === codeUpper && p.licenseExpireDate !== exp) {
          changed = true;
          return { ...p, licenseExpireDate: exp };
        }
        return p;
      });
      if (changed) {
        this.saveCompanyProfiles(updatedProfiles);
      }
    } catch {
      // ignore
    }

    try {
      const cfgRaw = localStorage.getItem(SERVER_CONFIG_KEY);
      if (cfgRaw) {
        const cfg = JSON.parse(cfgRaw) as ServerConfig;
        if (cfg.companyCode?.trim().toUpperCase() === codeUpper && cfg.licenseExpireDate !== exp) {
          localStorage.setItem(
            SERVER_CONFIG_KEY,
            JSON.stringify({ ...cfg, licenseExpireDate: exp })
          );
        }
      }
    } catch {
      // ignore
    }
  },

  async checkCompanyLicenseStatus(companyCode?: string): Promise<{
    licenseExpired: boolean;
    licenseExpireDate?: string;
    matchedServerConfig?: ServerConfig | null;
    error?: string;
  }> {
    const codeUpper = (companyCode || '').trim().toUpperCase();
    if (!codeUpper || codeUpper === ADMIN_COMPANY_CODE) {
      return { licenseExpired: false };
    }

    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const res = await this.fetchRegistryApi(
          `/license-status?companyCode=${encodeURIComponent(codeUpper)}`,
          {
            headers: {
              ...this.buildRegistryAuthHeaders(codeUpper),
            },
          }
        );
        if (res.ok) {
          const data = await res.json();
          const remoteCfg = (data?.matchedServerConfig as ServerConfig | null) || null;
          if (remoteCfg?.companyCode) {
            this.saveCompanyProfileLocalOnly({
              code: remoteCfg.companyCode,
              name: remoteCfg.companyTitle || remoteCfg.companyCode,
              companyTitle: remoteCfg.companyTitle || remoteCfg.companyCode,
              period: remoteCfg.period || '2026',
              serverUrl: isDemoMode(remoteCfg) ? 'demo' : '/api',
              sqlHost: remoteCfg.sqlHost,
              sqlPort: remoteCfg.sqlPort,
              sqlDatabase: remoteCfg.sqlDatabase,
              sqlUser: remoteCfg.sqlUser,
              sqlPassword: remoteCfg.sqlPassword,
              licenseExpireDate: remoteCfg.licenseExpireDate,
            });
          }
          if (data?.foundCompany && data?.licenseExpireDate) {
            this.syncLocalLicenseExpireDate(codeUpper, data.licenseExpireDate);
          }
          if (data?.licenseExpired || isLicenseExpired(data?.licenseExpireDate)) {
            return {
              licenseExpired: true,
              licenseExpireDate: data?.licenseExpireDate,
              matchedServerConfig: remoteCfg,
              error: LICENSE_EXPIRED_MESSAGE,
            };
          }
          if (data?.foundCompany) {
            return {
              licenseExpired: false,
              licenseExpireDate: data?.licenseExpireDate,
              matchedServerConfig: remoteCfg,
            };
          }
        }
      } catch {
        // Ağ hatasında yerel lisans tarihini kontrol et
      }
    }

    const localCfg = this.findServerConfigByCompanyCode(codeUpper);
    if (isLicenseExpired(localCfg?.licenseExpireDate)) {
      return {
        licenseExpired: true,
        licenseExpireDate: localCfg?.licenseExpireDate,
        matchedServerConfig: localCfg,
        error: LICENSE_EXPIRED_MESSAGE,
      };
    }

    return {
      licenseExpired: false,
      licenseExpireDate: localCfg?.licenseExpireDate,
      matchedServerConfig: localCfg,
    };
  },

  async authenticate(params: {
    companyCode: string;
    repCode: string;
    password: string;
    skipLoginLog?: boolean;
  }): Promise<{
    success: boolean;
    isAdmin?: boolean;
    adminUser?: AuthUser;
    account?: PlasiyerAccount;
    matchedServerConfig?: ServerConfig | null;
    licenseExpired?: boolean;
    deviceLockedViolation?: boolean;
    error?: string;
  }> {
    const cCode = params.companyCode.trim().toUpperCase();
    const rawUser = params.repCode.trim();
    const rCode = rawUser.toUpperCase();
    const pwd = params.password;
    const clientDeviceId = getOrCreateClientDeviceId();
    const clientDeviceLabel = getClientDeviceLabel();

    if (!cCode) {
      return { success: false, error: 'Lütfen Firma Kodunu giriniz.' };
    }
    if (!rawUser) {
      return { success: false, error: 'Lütfen Kullanıcı / Plasiyer Kodunu giriniz.' };
    }
    if (!pwd) {
      return { success: false, error: 'Lütfen Şifrenizi giriniz.' };
    }

    // 0. YETKİLİ KURUM (POLATLAR YAZILIM) SÜPER ADMİN GİRİŞ KONTROLÜ (Sunucu + SHA-256 Doğrulamalı)
    if (cCode === ADMIN_COMPANY_CODE) {
      let serverToken = '';
      if (typeof navigator === 'undefined' || navigator.onLine) {
        try {
          const adminRes = await this.fetchRegistryApi('/authenticate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              companyCode: cCode,
              repCode: rawUser,
              password: pwd,
            }),
          });
          if (adminRes.ok) {
            const adminData = await adminRes.json();
            if (adminData?.authenticated && adminData?.isAdmin) {
              serverToken = adminData.authToken || '';
            } else if (adminData?.found) {
              return {
                success: false,
                error:
                  adminData.error || 'Yetkili Kurum (POLATLAR) kullanıcı adı veya şifresi hatalı!',
              };
            }
          }
        } catch {
          // Çevrimdışıysa yerel SHA-256 doğrulamasına düş
        }
      }

      const digest = await computeSha256Hex(
        `${ADMIN_COMPANY_CODE}:${rawUser.toLowerCase()}:${pwd}`
      );
      if (serverToken || (rawUser.toLowerCase() === ADMIN_USERNAME && digest === ADMIN_CREDENTIAL_SHA256)) {
        if (typeof window !== 'undefined') {
          if (serverToken) {
            localStorage.setItem(AUTH_TOKEN_KEY, serverToken);
            sessionStorage.setItem(AUTH_TOKEN_KEY, serverToken);
          }
          sessionStorage.setItem(
            ADMIN_SESSION_CRED_KEY,
            encodeBase64Utf8(`${ADMIN_COMPANY_CODE}:${ADMIN_USERNAME}:${pwd}`)
          );
        }
        return {
          success: true,
          isAdmin: true,
          adminUser: {
            id: 'admin-polatlar',
            role: 'admin',
            code: ADMIN_USERNAME,
            name: 'Polatlar Yazılım (Yetkili Kurum)',
            companyCode: ADMIN_COMPANY_CODE,
            token: serverToken || undefined,
          },
        };
      }
      return {
        success: false,
        error: 'Yetkili Kurum (POLATLAR) kullanıcı adı veya şifresi hatalı!',
      };
    }

    // 1. Çevrimiçi ise önce Merkezi Bulut Kayıt Defterinden doğrula (yeni telefon/PC kurulum linki gerekmeden giriş yapabilsin)
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const cloudRes = await this.fetchRegistryApi('/authenticate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companyCode: cCode,
            repCode: rCode,
            password: pwd,
            skipLoginLog: Boolean(params.skipLoginLog),
            deviceId: clientDeviceId,
            deviceLabel: clientDeviceLabel,
          }),
        });

        if (cloudRes.ok) {
          const cloudData = await cloudRes.json();
          if (cloudData?.deviceLockedViolation) {
            return {
              success: false,
              deviceLockedViolation: true,
              error:
                cloudData.error ||
                'Başka bir cihazla / cihazdan giriş yapamazsınız. Giriş denemeniz yönetici loglarına bildirilmiştir.',
            };
          }
          if (cloudData?.licenseExpired) {
            if (cloudData.licenseExpireDate) {
              this.syncLocalLicenseExpireDate(cCode, cloudData.licenseExpireDate);
            }
            return {
              success: false,
              licenseExpired: true,
              error: LICENSE_EXPIRED_MESSAGE,
            };
          }

          if (cloudData?.authenticated && cloudData?.account) {
            if (cloudData.authToken && typeof window !== 'undefined') {
              localStorage.setItem(AUTH_TOKEN_KEY, cloudData.authToken);
              sessionStorage.setItem(AUTH_TOKEN_KEY, cloudData.authToken);
            }
            const remoteCfg = (cloudData.matchedServerConfig as ServerConfig | null) || null;
            if (remoteCfg?.companyCode) {
              localStorage.setItem(SERVER_CONFIG_KEY, JSON.stringify(remoteCfg));
              this.saveCompanyProfileLocalOnly({
                code: remoteCfg.companyCode,
                name: remoteCfg.companyTitle || remoteCfg.companyCode,
                companyTitle: remoteCfg.companyTitle || remoteCfg.companyCode,
                period: remoteCfg.period || '2026',
                serverUrl: isDemoMode(remoteCfg) ? 'demo' : '/api',
                sqlHost: remoteCfg.sqlHost,
                sqlPort: remoteCfg.sqlPort,
                sqlDatabase: remoteCfg.sqlDatabase,
                sqlUser: remoteCfg.sqlUser,
                sqlPassword: remoteCfg.sqlPassword,
                licenseExpireDate: remoteCfg.licenseExpireDate,
              });
            }

            const syncedAcc = this.upsertAccountLocal({
              companyCode: cloudData.account.companyCode || cCode,
              repCode: cloudData.account.repCode || rCode,
              firstName: cloudData.account.firstName || '',
              lastName: cloudData.account.lastName || '',
              password: pwd,
              accountRole: cloudData.account.accountRole === 'manager' ? 'manager' : 'plasiyer',
              isErpSynced: Boolean(cloudData.account.isErpSynced),
              erpCariId: cloudData.account.erpCariId,
              erpCariCode: cloudData.account.erpCariCode,
              locationName: cloudData.account.locationName,
              viewAllRoutes: Boolean(cloudData.account.viewAllRoutes),
              allowedRouteRegions: cloudData.account.allowedRouteRegions,
              erpAssignedRegions: cloudData.account.erpAssignedRegions,
              viewAllStocks: Boolean(cloudData.account.viewAllStocks),
              allowedStockGroups: cloudData.account.allowedStockGroups,
              erpAssignedStockGroups: cloudData.account.erpAssignedStockGroups,
              erpForbiddenStockGroups: cloudData.account.erpForbiddenStockGroups,
              canEditDocs:
                cloudData.account.accountRole === 'manager'
                  ? cloudData.account.canEditDocs ?? true
                  : Boolean(cloudData.account.canEditDocs),
              canSellOutOfStock:
                cloudData.account.accountRole === 'manager'
                  ? cloudData.account.canSellOutOfStock ?? true
                  : Boolean(cloudData.account.canSellOutOfStock),
              canEditPrices:
                cloudData.account.accountRole === 'manager'
                  ? cloudData.account.canEditPrices ?? true
                  : Boolean(cloudData.account.canEditPrices),
              boundDeviceId: cloudData.account.boundDeviceId,
              boundDeviceLabel: cloudData.account.boundDeviceLabel,
              boundAt: cloudData.account.boundAt,
              revokedDeviceIds: cloudData.account.revokedDeviceIds,
              deviceLockUpdatedAt: cloudData.account.deviceLockUpdatedAt,
              updatedAt: cloudData.account.updatedAt,
            });

            if (
              syncedAcc.accountRole !== 'manager' &&
              syncedAcc.boundDeviceId === clientDeviceId &&
              isCompanyDeviceLockActive(syncedAcc.companyCode, remoteCfg?.deviceLockEnabled)
            ) {
              saveLocalBoundOwner({
                companyCode: syncedAcc.companyCode,
                repCode: syncedAcc.repCode,
                fullName: formatFullName(syncedAcc.firstName, syncedAcc.lastName) || syncedAcc.repCode,
                deviceId: clientDeviceId,
              });
            }

            // Varsa daha önce çevrimdışı oluşmuş bekleyen log/ihlal kayıtlarını arka planda gönder
            this.flushPendingLoginLogs(syncedAcc.companyCode).catch(() => {});

            return {
              success: true,
              account: syncedAcc,
              matchedServerConfig: remoteCfg || this.findServerConfigByCompanyCode(cCode),
            };
          }

          if (cloudData?.found && !cloudData?.authenticated) {
            const localMatch = this.getLocalAccounts().find(
              (a) =>
                a.companyCode.toUpperCase() === cCode &&
                a.repCode.toUpperCase() === rCode &&
                a.password === pwd
            );
            if (!localMatch) {
              return {
                success: false,
                error: cloudData.error || 'Giriş şifresi hatalı! Lütfen şifrenizi kontrol ediniz.',
              };
            }
          }
        }
      } catch {
        // Ağ hatasında yerel/SQL doğrulamaya devam et
      }
    }

    const matchedServerConfig = this.findServerConfigByCompanyCode(cCode);

    // Lisans Bitiş Tarihi kontrolü
    if (isLicenseExpired(matchedServerConfig?.licenseExpireDate)) {
      return {
        success: false,
        licenseExpired: true,
        error: LICENSE_EXPIRED_MESSAGE,
      };
    }

    // 2. Bağlı canlı SQL veritabanı (veya yerel köprü) varsa oradan doğrula
    if (matchedServerConfig && !isDemoMode(matchedServerConfig) && navigator.onLine) {
      try {
        const baseUrl = await resolveApiBaseUrlAsync(matchedServerConfig);
        const res = await fetch(`${baseUrl}/plasiyers/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildSqlHeaders(matchedServerConfig),
          },
          body: JSON.stringify({
            companyCode: cCode,
            repCode: rCode,
            password: pwd,
            skipLoginLog: Boolean(params.skipLoginLog),
            deviceId: clientDeviceId,
            deviceLabel: clientDeviceLabel,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.deviceLockedViolation) {
            return {
              success: false,
              deviceLockedViolation: true,
              error:
                data.error ||
                'Başka bir cihazla / cihazdan giriş yapamazsınız. Giriş denemeniz yönetici loglarına bildirilmiştir.',
            };
          }
          if (data?.licenseExpired) {
            if (data.licenseExpireDate) {
              this.syncLocalLicenseExpireDate(cCode, data.licenseExpireDate);
            }
            return {
              success: false,
              licenseExpired: true,
              error: LICENSE_EXPIRED_MESSAGE,
            };
          }
          if (data?.found && data?.authenticated && data?.account) {
            const syncedAcc = this.upsertAccountLocal({
              companyCode: data.account.companyCode || cCode,
              repCode: data.account.repCode || rCode,
              firstName: data.account.firstName || '',
              lastName: data.account.lastName || '',
              password: pwd,
              accountRole: data.account.accountRole === 'manager' ? 'manager' : 'plasiyer',
              isErpSynced: Boolean(data.account.isErpSynced),
              erpCariId: data.account.erpCariId,
              erpCariCode: data.account.erpCariCode,
              locationName: data.account.locationName,
              viewAllRoutes: Boolean(data.account.viewAllRoutes),
              allowedRouteRegions: data.account.allowedRouteRegions,
              erpAssignedRegions: data.account.erpAssignedRegions,
              viewAllStocks: Boolean(data.account.viewAllStocks),
              allowedStockGroups: data.account.allowedStockGroups,
              erpAssignedStockGroups: data.account.erpAssignedStockGroups,
              erpForbiddenStockGroups: data.account.erpForbiddenStockGroups,
              canEditDocs:
                data.account.accountRole === 'manager'
                  ? data.account.canEditDocs ?? true
                  : Boolean(data.account.canEditDocs),
              canSellOutOfStock:
                data.account.accountRole === 'manager'
                  ? data.account.canSellOutOfStock ?? true
                  : Boolean(data.account.canSellOutOfStock),
              canEditPrices:
                data.account.accountRole === 'manager'
                  ? data.account.canEditPrices ?? true
                  : Boolean(data.account.canEditPrices),
              boundDeviceId: data.account.boundDeviceId,
              boundDeviceLabel: data.account.boundDeviceLabel,
              boundAt: data.account.boundAt,
              revokedDeviceIds: data.account.revokedDeviceIds,
              deviceLockUpdatedAt: data.account.deviceLockUpdatedAt,
            });
            if (
              syncedAcc.accountRole !== 'manager' &&
              syncedAcc.boundDeviceId === clientDeviceId &&
              isCompanyDeviceLockActive(syncedAcc.companyCode, matchedServerConfig?.deviceLockEnabled)
            ) {
              saveLocalBoundOwner({
                companyCode: syncedAcc.companyCode,
                repCode: syncedAcc.repCode,
                fullName: formatFullName(syncedAcc.firstName, syncedAcc.lastName) || syncedAcc.repCode,
                deviceId: clientDeviceId,
              });
            }
            return {
              success: true,
              account: syncedAcc,
              matchedServerConfig,
            };
          }
          if (data?.found && !data?.authenticated) {
            const localAccounts = this.getLocalAccounts();
            const localMatch = localAccounts.find(
              (a) =>
                a.companyCode.toUpperCase() === cCode &&
                a.repCode.toUpperCase() === rCode &&
                a.password === pwd
            );
            if (localMatch) {
              return { success: true, account: localMatch, matchedServerConfig };
            }
            return {
              success: false,
              error: data.error || 'Giriş şifresi hatalı! Lütfen şifrenizi kontrol ediniz.',
            };
          }
        }
      } catch {
        // Ağ hatasında yerel kayıtlardan doğrulamaya devam et
      }
    }

    // 3. Yerel plasiyer hesaplarından doğrula (Çevrimdışı çalışma desteği + Çevrimdışı Cihaz Kilidi Koruması)
    const accounts = this.getLocalAccounts();
    const companyAccounts = accounts.filter((a) => a.companyCode.toUpperCase() === cCode);
    if (companyAccounts.length === 0) {
      return {
        success: false,
        error: `"${cCode}" Firma Koduna ait tanımlı hesap bulunamadı. Firma Kodunu kontrol ediniz veya yetkili kurumdan destek alınız.`,
      };
    }

    const repAccount = companyAccounts.find((a) => a.repCode.toUpperCase() === rCode);
    if (!repAccount) {
      return {
        success: false,
        error: `"${cCode}" firmasında "${rCode}" kullanıcı/plasiyer kodu bulunamadı.`,
      };
    }

    // YÖNETİCİ KİMLİĞİNE SAHİP KULLANICILARDA HİÇBİR CİHAZ KİLİDİ KISITLAMASI YOKTUR
    const isManagerAttempt = repAccount.accountRole === 'manager' || rCode === 'YONETICI';

    if (!isManagerAttempt) {
      const localOwner = readLocalBoundOwner();
      if (
        localOwner &&
        localOwner.deviceId === clientDeviceId &&
        isCompanyDeviceLockActive(localOwner.companyCode) &&
        !(localOwner.companyCode === cCode && localOwner.repCode === rCode)
      ) {
        const detail = `Kilitli cihazdan başka bir plasiyer hesabıyla çevrimdışı giriş denemesi engellendi! Bu cihaz "${localOwner.fullName} (${localOwner.repCode})" plasiyerine kilitlidir; denenen hesap: "${rCode}".`;
        this.queueOfflineViolationLog({
          companyCode: localOwner.companyCode,
          repCode: rCode,
          fullName: rCode,
          violationType: 'DEVICE_BOUND_TO_OTHER_USER',
          violationDetail: detail,
        });
        return {
          success: false,
          deviceLockedViolation: true,
          error: `Bu cihaz "${localOwner.fullName} (${localOwner.repCode})" plasiyer hesabına kilitlenmiştir. Kilitlenen cihazdan başka bir plasiyer hesabıyla veya başka bir cihazdan giriş yapamazsınız. Giriş denemeniz yönetici loglarına kaydedilmiştir.`,
        };
      }

      if (isCompanyDeviceLockActive(cCode, matchedServerConfig?.deviceLockEnabled)) {
        const isRevokedOffline = accounts.some(
          (a) =>
            a.accountRole !== 'manager' &&
            isCompanyDeviceLockActive(a.companyCode) &&
            Array.isArray(a.revokedDeviceIds) &&
            a.revokedDeviceIds.includes(clientDeviceId)
        );
        if (isRevokedOffline) {
          const fullName = formatFullName(repAccount.firstName, repAccount.lastName) || repAccount.repCode;
          this.queueOfflineViolationLog({
            companyCode: cCode,
            repCode: repAccount.repCode,
            fullName,
            violationType: 'REVOKED_DEVICE_BLOCKED',
            violationDetail: 'Daha önce kilitlenip sıfırlanan eski cihazdan çevrimdışı giriş denemesi engellendi!',
          });
          return {
            success: false,
            deviceLockedViolation: true,
            error:
              'Bu cihaz daha önce kilitlenip yönetici tarafından sıfırlanmıştır. Daha önce kilitlenen bu cihazdan tekrar giriş yapılamaz; lütfen yeni cihazınızdan giriş yapınız.',
          };
        }

        if (repAccount.boundDeviceId && repAccount.boundDeviceId !== clientDeviceId) {
          const fullName = formatFullName(repAccount.firstName, repAccount.lastName) || repAccount.repCode;
          const lockedLabel = repAccount.boundDeviceLabel || 'Kayıtlı Cihaz';
          this.queueOfflineViolationLog({
            companyCode: cCode,
            repCode: repAccount.repCode,
            fullName,
            violationType: 'USER_BOUND_TO_OTHER_DEVICE',
            violationDetail: `Plasiyer çevrimdışı modda farklı bir cihazdan giriş yapmak istedi ve engellendi! (Kayıtlı Cihaz: ${lockedLabel})`,
          });
          return {
            success: false,
            deviceLockedViolation: true,
            error: `Hesabınız ilk giriş yaptığınız cihaza (${lockedLabel}) kilitlenmiştir. Başka bir cihazla / cihazdan giriş yapamazsınız. Giriş denemeniz yönetici loglarına kaydedilmiştir.`,
          };
        }
        if (!repAccount.boundDeviceId) {
          return {
            success: false,
            deviceLockedViolation: true,
            error: 'İlk girişte cihaz eşleştirmesi ve cihaz kilidi yapılabilmesi için lütfen internet bağlantınızı açınız.',
          };
        }
      }
    }

    if (repAccount.password !== pwd) {
      return {
        success: false,
        error: 'Giriş şifresi hatalı! Lütfen şifrenizi kontrol ediniz.',
      };
    }

    if (!params.skipLoginLog) {
      this.queueOfflineLoginLog(repAccount);
    }

    return {
      success: true,
      account: repAccount,
      matchedServerConfig,
    };
  },

  resolveMobileInviteOrigin(): string {
    if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
      return window.location.origin;
    }
    return 'https://plasiyer.vercel.app';
  },

  buildMobileInviteLink(account: PlasiyerAccount, serverConfig: ServerConfig): string {
    const origin = this.resolveMobileInviteOrigin();
    const payload = {
      v: 1,
      cfg: {
        apiUrl: isDemoMode(serverConfig) ? 'demo' : '/api',
        companyCode: account.companyCode.toUpperCase(),
        period: serverConfig.period || '2026',
        companyTitle: serverConfig.companyTitle || account.companyCode.toUpperCase(),
        sqlHost: serverConfig.sqlHost || '',
        sqlPort: serverConfig.sqlPort || '1433',
        sqlDatabase: serverConfig.sqlDatabase || '',
        sqlUser: serverConfig.sqlUser || '',
        sqlPassword: serverConfig.sqlPassword || '',
        licenseExpireDate: serverConfig.licenseExpireDate || '2027-12-31',
      },
      acc: {
        companyCode: account.companyCode.toUpperCase(),
        repCode: account.repCode.toUpperCase(),
        firstName: account.firstName,
        lastName: account.lastName,
        password: account.password,
        accountRole: account.accountRole || 'plasiyer',
      },
    };
    const encoded = encodeBase64UrlUtf8(JSON.stringify(payload));
    return `${origin}/?invite=${encoded}`;
  },

  buildCompanyInviteLink(profile: CompanyProfile, accounts?: PlasiyerAccount[]): string {
    const origin = this.resolveMobileInviteOrigin();
    const codeUpper = profile.code.trim().toUpperCase();
    const firmAccounts =
      accounts ??
      this.getLocalAccounts().filter(
        (a) => a.companyCode.toUpperCase() === codeUpper && !a.isDefaultSeed
      );
    const primaryAcc =
      firmAccounts.find((a) => a.accountRole === 'manager') || firmAccounts[0];

    const payload = {
      v: 2,
      cfg: {
        apiUrl: profile.serverUrl && profile.serverUrl !== 'demo' ? '/api' : 'demo',
        companyCode: codeUpper,
        period: profile.period || '2026',
        companyTitle: profile.companyTitle || profile.name || codeUpper,
        sqlHost: profile.sqlHost || '',
        sqlPort: profile.sqlPort || '1433',
        sqlDatabase: profile.sqlDatabase || '',
        sqlUser: profile.sqlUser || '',
        sqlPassword: profile.sqlPassword || '',
        licenseExpireDate: profile.licenseExpireDate || '2027-12-31',
      },
      acc: primaryAcc
        ? {
            companyCode: codeUpper,
            repCode: primaryAcc.repCode.toUpperCase(),
            firstName: primaryAcc.firstName,
            lastName: primaryAcc.lastName,
            password: primaryAcc.password,
            accountRole: primaryAcc.accountRole || 'plasiyer',
          }
        : undefined,
      accs: firmAccounts.map((a) => ({
        companyCode: codeUpper,
        repCode: a.repCode.toUpperCase(),
        firstName: a.firstName,
        lastName: a.lastName,
        password: a.password,
        accountRole: a.accountRole || 'plasiyer',
      })),
    };
    const encoded = encodeBase64UrlUtf8(JSON.stringify(payload));
    return `${origin}/?invite=${encoded}`;
  },

  consumeInviteFromUrl(): {
    imported: boolean;
    companyCode?: string;
    repCode?: string;
    licenseExpired?: boolean;
  } {
    if (typeof window === 'undefined') return { imported: false };
    try {
      const url = new URL(window.location.href);
      const token = url.searchParams.get('invite');
      if (!token) return { imported: false };

      const decoded = JSON.parse(decodeBase64UrlUtf8(token));
      if (decoded?.cfg?.companyCode) {
        const importedCfg: ServerConfig = {
          apiUrl: decoded.cfg.apiUrl || '/api',
          companyCode: String(decoded.cfg.companyCode).toUpperCase(),
          period: decoded.cfg.period || '2026',
          autoSync: true,
          companyTitle: decoded.cfg.companyTitle,
          sqlHost: decoded.cfg.sqlHost,
          sqlPort: decoded.cfg.sqlPort || '1433',
          sqlDatabase: decoded.cfg.sqlDatabase,
          sqlUser: decoded.cfg.sqlUser,
          sqlPassword: decoded.cfg.sqlPassword,
          licenseExpireDate: decoded.cfg.licenseExpireDate,
        };
        localStorage.setItem(SERVER_CONFIG_KEY, JSON.stringify(importedCfg));
        this.saveCompanyProfileLocalOnly({
          code: importedCfg.companyCode,
          name: importedCfg.companyTitle || importedCfg.companyCode,
          companyTitle: importedCfg.companyTitle || importedCfg.companyCode,
          period: importedCfg.period || '2026',
          serverUrl: isDemoMode(importedCfg) ? 'demo' : '/api',
          sqlHost: importedCfg.sqlHost,
          sqlPort: importedCfg.sqlPort,
          sqlDatabase: importedCfg.sqlDatabase,
          sqlUser: importedCfg.sqlUser,
          sqlPassword: importedCfg.sqlPassword,
          licenseExpireDate: importedCfg.licenseExpireDate,
        });
      }

      if (Array.isArray(decoded?.accs)) {
        for (const item of decoded.accs) {
          if (item?.companyCode && item?.repCode && item?.password) {
            this.upsertAccountLocal({
              companyCode: String(item.companyCode).toUpperCase(),
              repCode: String(item.repCode).toUpperCase(),
              firstName: String(item.firstName || ''),
              lastName: String(item.lastName || ''),
              password: String(item.password),
              accountRole: item.accountRole === 'manager' ? 'manager' : 'plasiyer',
            });
          }
        }
      } else if (decoded?.acc?.companyCode && decoded?.acc?.repCode && decoded?.acc?.password) {
        this.upsertAccountLocal({
          companyCode: String(decoded.acc.companyCode).toUpperCase(),
          repCode: String(decoded.acc.repCode).toUpperCase(),
          firstName: String(decoded.acc.firstName || ''),
          lastName: String(decoded.acc.lastName || ''),
          password: String(decoded.acc.password),
          accountRole: decoded.acc.accountRole === 'manager' ? 'manager' : 'plasiyer',
        });
      }

      url.searchParams.delete('invite');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);

      return {
        imported: true,
        companyCode: decoded?.acc?.companyCode || decoded?.cfg?.companyCode,
        repCode: decoded?.acc?.repCode,
        licenseExpired: isLicenseExpired(decoded?.cfg?.licenseExpireDate),
      };
    } catch {
      return { imported: false };
    }
  },

  async changeAdminPassword(
    currentPassword: string,
    newPassword: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await this.fetchRegistryApi('/admin-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.buildAdminHeaders(),
        },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        if (typeof window !== 'undefined') {
          if (data.authToken) {
            localStorage.setItem(AUTH_TOKEN_KEY, data.authToken);
            sessionStorage.setItem(AUTH_TOKEN_KEY, data.authToken);
          }
          sessionStorage.setItem(
            ADMIN_SESSION_CRED_KEY,
            encodeBase64Utf8(`${ADMIN_COMPANY_CODE}:${ADMIN_USERNAME}:${newPassword}`)
          );
        }
        return { success: true };
      }
      return {
        success: false,
        error: data?.error || 'Yönetici şifresi güncellenemedi.',
      };
    } catch {
      return {
        success: false,
        error: 'Sunucuya bağlanılamadı. Lütfen internet bağlantınızı kontrol ediniz.',
      };
    }
  },

  queueOfflineLoginLog(account: PlasiyerAccount): void {
    if (typeof window === 'undefined') return;
    const cCode = (account.companyCode || '').trim().toUpperCase();
    const rCode = (account.repCode || '').trim().toUpperCase();
    if (!cCode || !rCode || cCode === ADMIN_COMPANY_CODE) return;

    const parts = formatLocalLogParts(new Date().toISOString());
    const fullName = formatFullName(account.firstName, account.lastName) || rCode;
    const entry: PlasiyerLoginLogEntry = {
      id: `offlog-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      companyCode: cCode,
      repCode: rCode,
      fullName,
      accountRole: account.accountRole === 'manager' ? 'manager' : 'plasiyer',
      loggedAt: parts.iso,
      isoDate: parts.isoDate,
      dateTR: parts.dateTR,
      timeTR: parts.timeTR,
      deviceLabel: getClientDeviceLabel(),
    };

    try {
      const pendingRaw = localStorage.getItem(PENDING_LOGIN_LOGS_KEY);
      const pending: PlasiyerLoginLogEntry[] = pendingRaw ? JSON.parse(pendingRaw) : [];
      pending.unshift(entry);
      localStorage.setItem(PENDING_LOGIN_LOGS_KEY, JSON.stringify(pending.slice(0, 500)));
    } catch {
      // ignore storage quota
    }

    try {
      const cacheKey = `${LOCAL_LOGIN_LOGS_PREFIX}${cCode}`;
      const cacheRaw = localStorage.getItem(cacheKey);
      const cached: PlasiyerLoginLogEntry[] = cacheRaw ? JSON.parse(cacheRaw) : [];
      localStorage.setItem(cacheKey, JSON.stringify([entry, ...cached].slice(0, 1000)));
    } catch {
      // ignore
    }
  },

  queueOfflineViolationLog(params: {
    companyCode: string;
    repCode: string;
    fullName: string;
    violationType:
      | 'USER_BOUND_TO_OTHER_DEVICE'
      | 'DEVICE_BOUND_TO_OTHER_USER'
      | 'REVOKED_DEVICE_BLOCKED';
    violationDetail: string;
  }): void {
    if (typeof window === 'undefined') return;
    const cCode = (params.companyCode || '').trim().toUpperCase();
    const rCode = (params.repCode || '').trim().toUpperCase();
    if (!cCode || !rCode || cCode === ADMIN_COMPANY_CODE) return;

    const parts = formatLocalLogParts(new Date().toISOString());
    const entry: PlasiyerLoginLogEntry = {
      id: `viol-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      companyCode: cCode,
      repCode: rCode,
      fullName: params.fullName || rCode,
      accountRole: 'plasiyer',
      loggedAt: parts.iso,
      isoDate: parts.isoDate,
      dateTR: parts.dateTR,
      timeTR: parts.timeTR,
      deviceLabel: getClientDeviceLabel(),
      deviceId: getOrCreateClientDeviceId(),
      status: 'blocked',
      eventType: 'device_violation',
      violationType: params.violationType,
      violationDetail: params.violationDetail,
    };

    try {
      const pendingRaw = localStorage.getItem(PENDING_LOGIN_LOGS_KEY);
      const pending: PlasiyerLoginLogEntry[] = pendingRaw ? JSON.parse(pendingRaw) : [];
      pending.unshift(entry);
      localStorage.setItem(PENDING_LOGIN_LOGS_KEY, JSON.stringify(pending.slice(0, 500)));
    } catch {
      // ignore
    }

    try {
      const cacheKey = `${LOCAL_LOGIN_LOGS_PREFIX}${cCode}`;
      const cacheRaw = localStorage.getItem(cacheKey);
      const cached: PlasiyerLoginLogEntry[] = cacheRaw ? JSON.parse(cacheRaw) : [];
      localStorage.setItem(cacheKey, JSON.stringify([entry, ...cached].slice(0, 1000)));
    } catch {
      // ignore
    }
  },

  async resetDeviceLock(
    companyCode: string,
    repCode: string
  ): Promise<{ success: boolean; error?: string }> {
    const cleanComp = (companyCode || '').trim().toUpperCase();
    const cleanRep = (repCode || '').trim().toUpperCase();
    if (!cleanComp || !cleanRep) {
      return { success: false, error: 'Firma kodu ve plasiyer kodu zorunludur.' };
    }
    try {
      const res = await this.fetchRegistryApi('/reset-device-lock', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.buildRegistryAuthHeaders(cleanComp),
        },
        body: JSON.stringify({
          companyCode: cleanComp,
          repCode: cleanRep,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        return {
          success: false,
          error: data?.error || 'Cihaz kilidi sıfırlanamadı.',
        };
      }
      const serverAcc = data.account as PlasiyerAccount | undefined;
      const current = this.getLocalAccounts();
      const updated = current.map((a) => {
        if (a.companyCode.toUpperCase() === cleanComp && a.repCode.toUpperCase() === cleanRep) {
          const nextRevoked = Array.from(
            new Set([
              ...(Array.isArray(a.revokedDeviceIds) ? a.revokedDeviceIds : []),
              ...(Array.isArray(serverAcc?.revokedDeviceIds) ? serverAcc!.revokedDeviceIds! : []),
              ...(a.boundDeviceId ? [a.boundDeviceId] : []),
            ])
          );
          return {
            ...a,
            boundDeviceId: undefined,
            boundDeviceLabel: undefined,
            boundAt: undefined,
            revokedDeviceIds: nextRevoked.length > 0 ? nextRevoked : undefined,
            deviceLockUpdatedAt: serverAcc?.deviceLockUpdatedAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
        }
        return a;
      });
      this.saveLocalAccounts(updated);
      const localOwner = readLocalBoundOwner();
      if (localOwner && localOwner.companyCode === cleanComp && localOwner.repCode === cleanRep) {
        saveLocalBoundOwner(null);
      }
      return { success: true };
    } catch {
      return {
        success: false,
        error: 'Cihaz kilidi sıfırlanırken sunucuya ulaşılamadı. Lütfen internet bağlantınızı kontrol ediniz.',
      };
    }
  },

  async flushPendingLoginLogs(companyCode?: string): Promise<void> {
    if (typeof window === 'undefined' || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      return;
    }
    try {
      const pendingRaw = localStorage.getItem(PENDING_LOGIN_LOGS_KEY);
      if (!pendingRaw) return;
      const pending: PlasiyerLoginLogEntry[] = JSON.parse(pendingRaw);
      if (!Array.isArray(pending) || pending.length === 0) return;

      const targetCompany = (companyCode || '').trim().toUpperCase();
      const toSend = targetCompany
        ? pending.filter((e) => e.companyCode?.toUpperCase() === targetCompany)
        : pending;
      if (toSend.length === 0) return;

      const firmToUse = targetCompany || toSend[0].companyCode;
      const res = await this.fetchRegistryApi('/login-logs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.buildRegistryAuthHeaders(firmToUse),
        },
        body: JSON.stringify({
          companyCode: firmToUse,
          entries: toSend,
        }),
      });
      if (res.ok) {
        const sentIds = new Set(toSend.map((x) => x.id));
        const remaining = pending.filter((x) => !sentIds.has(x.id));
        if (remaining.length > 0) {
          localStorage.setItem(PENDING_LOGIN_LOGS_KEY, JSON.stringify(remaining));
        } else {
          localStorage.removeItem(PENDING_LOGIN_LOGS_KEY);
        }
      }
    } catch {
      // ignore offline error
    }
  },

  buildLocalSummaryFromEntries(
    companyCode: string,
    entries: PlasiyerLoginLogEntry[]
  ): CompanyLoginLogsResponse {
    const todayIso = formatLocalLogParts(new Date().toISOString()).isoDate;
    const sorted = [...entries].sort((a, b) =>
      a.loggedAt < b.loggedAt ? 1 : a.loggedAt > b.loggedAt ? -1 : 0
    );
    const asc = [...sorted].reverse();
    const seqMap = new Map<string, number>();
    const countByRep = new Map<string, number>();
    for (const item of asc) {
      if (item.status === 'blocked') continue;
      const next = (countByRep.get(item.repCode) || 0) + 1;
      countByRep.set(item.repCode, next);
      seqMap.set(item.id, next);
    }
    const enriched = sorted.map((it) => ({
      ...it,
      loginSequence: it.status === 'blocked' ? undefined : seqMap.get(it.id) || 1,
    }));

    const sumMap = new Map<string, PlasiyerLoginRepSummary>();
    for (const item of enriched) {
      let s = sumMap.get(item.repCode);
      if (!s) {
        s = {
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
        sumMap.set(item.repCode, s);
      }
      if (item.status === 'blocked') {
        s.blockedAttempts = (s.blockedAttempts || 0) + 1;
      } else {
        s.totalLogins += 1;
        if (item.isoDate === todayIso) s.todayLogins += 1;
      }
      if (item.loggedAt > s.lastLoginAt) {
        s.lastLoginAt = item.loggedAt;
        s.lastDateTR = item.dateTR;
        s.lastTimeTR = item.timeTR;
        s.lastDeviceLabel = item.deviceLabel;
      }
      if (item.loggedAt < s.firstLoginAt) {
        s.firstLoginAt = item.loggedAt;
      }
    }

    const summary = Array.from(sumMap.values()).sort((a, b) =>
      b.totalLogins !== a.totalLogins
        ? b.totalLogins - a.totalLogins
        : a.lastLoginAt < b.lastLoginAt
          ? 1
          : -1
    );

    const successOnly = enriched.filter((e) => e.status !== 'blocked');
    const blockedOnly = enriched.filter((e) => e.status === 'blocked');

    return {
      success: true,
      companyCode,
      totalCount: successOnly.length,
      todayCount: successOnly.filter((e) => e.isoDate === todayIso).length,
      blockedCount: blockedOnly.length,
      entries: enriched,
      summary,
    };
  },

  async fetchCompanyLoginLogs(companyCode: string): Promise<CompanyLoginLogsResponse> {
    const cleanCompany = (companyCode || '').trim().toUpperCase();
    if (!cleanCompany || cleanCompany === ADMIN_COMPANY_CODE) {
      return {
        success: true,
        companyCode: cleanCompany,
        totalCount: 0,
        todayCount: 0,
        entries: [],
        summary: [],
      };
    }

    const cacheKey = `${LOCAL_LOGIN_LOGS_PREFIX}${cleanCompany}`;

    if (typeof navigator === 'undefined' || navigator.onLine) {
      await this.flushPendingLoginLogs(cleanCompany);
      try {
        const res = await this.fetchRegistryApi(
          `/login-logs?companyCode=${encodeURIComponent(cleanCompany)}`,
          {
            headers: {
              ...this.buildRegistryAuthHeaders(cleanCompany),
            },
          }
        );
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.success) {
          const entries: PlasiyerLoginLogEntry[] = Array.isArray(data.entries) ? data.entries : [];
          if (typeof window !== 'undefined') {
            try {
              localStorage.setItem(cacheKey, JSON.stringify(entries.slice(0, 1000)));
            } catch {
              // ignore
            }
          }
          return {
            success: true,
            companyCode: cleanCompany,
            totalCount: Number(data.totalCount ?? entries.length),
            todayCount: Number(data.todayCount ?? 0),
            blockedCount: Number(data.blockedCount ?? 0),
            entries,
            summary: Array.isArray(data.summary) ? data.summary : [],
          };
        }
        if (res.status === 403 || res.status === 401) {
          return {
            success: false,
            companyCode: cleanCompany,
            totalCount: 0,
            todayCount: 0,
            entries: [],
            summary: [],
            error: data?.error || 'Bu ekranı görüntüleme yetkiniz bulunmuyor.',
          };
        }
      } catch {
        // Çevrimdışıysa yerel önbellekten devam et
      }
    }

    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(cacheKey);
        const cached: PlasiyerLoginLogEntry[] = raw ? JSON.parse(raw) : [];
        return this.buildLocalSummaryFromEntries(cleanCompany, cached);
      } catch {
        // ignore
      }
    }

    return {
      success: true,
      companyCode: cleanCompany,
      totalCount: 0,
      todayCount: 0,
      entries: [],
      summary: [],
    };
  },

  async clearCompanyLoginLogs(
    companyCode: string,
    repCode?: string
  ): Promise<CompanyLoginLogsResponse> {
    const cleanCompany = (companyCode || '').trim().toUpperCase();
    const cleanRep = (repCode || '').trim().toUpperCase();
    const cacheKey = `${LOCAL_LOGIN_LOGS_PREFIX}${cleanCompany}`;

    const clearLocalSubset = () => {
      if (typeof window === 'undefined') return [];
      try {
        if (!cleanRep) {
          localStorage.removeItem(cacheKey);
          const pendingRaw = localStorage.getItem(PENDING_LOGIN_LOGS_KEY);
          if (pendingRaw) {
            const pending: PlasiyerLoginLogEntry[] = JSON.parse(pendingRaw);
            const rem = pending.filter((x) => x.companyCode?.toUpperCase() !== cleanCompany);
            if (rem.length > 0) localStorage.setItem(PENDING_LOGIN_LOGS_KEY, JSON.stringify(rem));
            else localStorage.removeItem(PENDING_LOGIN_LOGS_KEY);
          }
          return [];
        }
        const raw = localStorage.getItem(cacheKey);
        const cached: PlasiyerLoginLogEntry[] = raw ? JSON.parse(raw) : [];
        const filtered = cached.filter((x) => x.repCode?.toUpperCase() !== cleanRep);
        localStorage.setItem(cacheKey, JSON.stringify(filtered));
        return filtered;
      } catch {
        return [];
      }
    };

    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const qs = `companyCode=${encodeURIComponent(cleanCompany)}${
          cleanRep ? `&repCode=${encodeURIComponent(cleanRep)}` : ''
        }`;
        const res = await this.fetchRegistryApi(`/login-logs?${qs}`, {
          method: 'DELETE',
          headers: {
            ...this.buildRegistryAuthHeaders(cleanCompany),
          },
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.success) {
          clearLocalSubset();
          const entries: PlasiyerLoginLogEntry[] = Array.isArray(data.entries) ? data.entries : [];
          if (typeof window !== 'undefined' && entries.length > 0) {
            try {
              localStorage.setItem(cacheKey, JSON.stringify(entries.slice(0, 1000)));
            } catch {
              // ignore
            }
          }
          return {
            success: true,
            companyCode: cleanCompany,
            totalCount: Number(data.totalCount ?? entries.length),
            todayCount: Number(data.todayCount ?? 0),
            blockedCount: Number(data.blockedCount ?? 0),
            entries,
            summary: Array.isArray(data.summary) ? data.summary : [],
          };
        }
        return {
          success: false,
          companyCode: cleanCompany,
          totalCount: 0,
          todayCount: 0,
          entries: [],
          summary: [],
          error: data?.error || 'Loglar temizlenemedi.',
        };
      } catch {
        return {
          success: false,
          companyCode: cleanCompany,
          totalCount: 0,
          todayCount: 0,
          entries: [],
          summary: [],
          error: 'Logları temizlemek için internet bağlantısı gereklidir.',
        };
      }
    }

    const remaining = clearLocalSubset();
    return this.buildLocalSummaryFromEntries(cleanCompany, remaining);
  },
};
