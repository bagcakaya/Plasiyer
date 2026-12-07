import type {
  AuthUser,
  Customer,
  ErpRouteDefinition,
  PlasiyerAccount,
  Product,
} from '../types';
import { formatFullName, plasiyerAuthService } from '../services/plasiyerAuthService';
import { apiService, isDemoMode } from '../services/apiService';
import { resolveProductCategory } from './categoryHierarchy';

export const CUSTOM_ERP_ROUTE_PREFIX = 'ERP12_RUT:';

export function normalizeRegionName(val?: string | null): string {
  return String(val || '')
    .trim()
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .toLocaleUpperCase('tr-TR');
}

export function normalizePersonIdentity(val?: string | null): string {
  return String(val || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleUpperCase('tr-TR');
}

function foldTurkishAscii(val: string): string {
  return val
    .replace(/Ğ/g, 'G')
    .replace(/Ü/g, 'U')
    .replace(/Ş/g, 'S')
    .replace(/İ/g, 'I')
    .replace(/Ö/g, 'O')
    .replace(/Ç/g, 'C');
}

function doPersonNamesMatch(nameA?: string | null, nameB?: string | null): boolean {
  const a = normalizePersonIdentity(nameA);
  const b = normalizePersonIdentity(nameB);
  if (!a || !b) return false;
  if (a === b) return true;
  // Çok kelimeli tam ad-soyadlarda Türkçe/ASCII karakter farkını (örn. AĞCAKAYA / AGCAKAYA) güvenle eşleştir
  if (a.includes(' ') && b.includes(' ') && foldTurkishAscii(a) === foldTurkishAscii(b)) {
    return true;
  }
  return false;
}

export function encodeCustomErpRouteToken(routeName: string): string {
  const clean = normalizeRegionName(routeName);
  return clean ? `${CUSTOM_ERP_ROUTE_PREFIX}${clean}` : '';
}

export function extractCustomErpRouteNames(rawList?: string[] | null): string[] | undefined {
  if (!Array.isArray(rawList)) return undefined;
  // Yalnızca gerçek ERP12_RUT: önekli rut atamaları özel rut seçimi sayılır;
  // eski ilçe/kod tahmini dizileri otomatik olarak yoksayılır (hiçbir firmada atanmamış cari sızmaz).
  const hasPrefixed = rawList.some((item) =>
    String(item || '').trim().toUpperCase().startsWith(CUSTOM_ERP_ROUTE_PREFIX)
  );
  const hasExplicitEmptyMarker = rawList.some(
    (item) => String(item || '').trim().toUpperCase() === `${CUSTOM_ERP_ROUTE_PREFIX}__NONE__`
  );
  if (!hasPrefixed && !hasExplicitEmptyMarker) {
    return undefined;
  }
  return rawList
    .map((item) => String(item || '').trim())
    .filter(
      (item) =>
        item.toUpperCase().startsWith(CUSTOM_ERP_ROUTE_PREFIX) &&
        item.toUpperCase() !== `${CUSTOM_ERP_ROUTE_PREFIX}__NONE__`
    )
    .map((item) => normalizeRegionName(item.slice(CUSTOM_ERP_ROUTE_PREFIX.length)))
    .filter(Boolean);
}

export function getCustomerRegionCode(customer: Customer): string {
  if (Array.isArray(customer.erpRouteNames) && customer.erpRouteNames.length > 0) {
    return normalizeRegionName(customer.erpRouteNames[0]);
  }
  if (customer.regionCode && customer.regionCode.trim()) {
    return normalizeRegionName(customer.regionCode);
  }
  const cleanCode = normalizeRegionName(customer.code);
  if (cleanCode) {
    const match = cleanCode.match(/^(.+?)[-_ ]+\d+[A-Z]?$/);
    if (match && match[1]) {
      const prefix = normalizeRegionName(match[1].replace(/[-_ ]+$/, ''));
      if (
        prefix.length >= 2 &&
        !/^(CR|C|M|MUS|CARI|ALICI|SATICI|0+|120|320)$/i.test(prefix) &&
        !/^\d+$/.test(prefix)
      ) {
        return prefix;
      }
    }
  }
  const cleanDist = normalizeRegionName(customer.district);
  if (cleanDist && cleanDist !== 'MERKEZ') return cleanDist;
  return 'GENEL';
}

export interface ActivePlasiyerScope {
  isRestrictedPlasiyer: boolean;
  repCode: string;
  erpCariId: string;
  erpCariCode: string;
  personFullNames: string[];
  locationName: string;
  viewAllRoutes: boolean;
  effectiveRouteRegions: string[];
  hasCustomRouteOverride: boolean;
  viewAllStocks: boolean;
  effectiveStockGroups: string[];
  hasCustomStockOverride: boolean;
  forbiddenStockGroups: string[];
  canEditDocs: boolean;
  canSellOutOfStock: boolean;
}

export function resolveActivePlasiyerScope(
  currentUser: AuthUser | null,
  isCompanyManager: boolean,
  accountsOverride?: PlasiyerAccount[]
): ActivePlasiyerScope {
  const cCode = (currentUser?.companyCode || '').trim().toUpperCase();
  const rCode = (currentUser?.salesRepCode || currentUser?.code || '').trim().toUpperCase();
  const allAccounts = accountsOverride || plasiyerAuthService.getLocalAccounts();
  const matchedAcc = allAccounts.find(
    (a) =>
      (!cCode || a.companyCode.toUpperCase() === cCode) &&
      a.repCode.toUpperCase() === rCode
  );

  const personFullNames = Array.from(
    new Set(
      [
        currentUser?.name ? normalizePersonIdentity(currentUser.name) : '',
        matchedAcc
          ? normalizePersonIdentity(formatFullName(matchedAcc.firstName, matchedAcc.lastName))
          : '',
      ].filter(Boolean)
    )
  );
  const erpCariId = String(matchedAcc?.erpCariId || '').trim();
  const erpCariCode = String(matchedAcc?.erpCariCode || '').trim().toUpperCase();

  if (!currentUser || currentUser.role !== 'plasiyer' || isCompanyManager) {
    const managerCanEdit =
      currentUser?.role === 'admin'
        ? true
        : isCompanyManager
        ? matchedAcc?.canEditDocs ?? currentUser?.canEditDocs ?? true
        : false;
    const managerCanSellOutOfStock =
      currentUser?.role === 'admin'
        ? true
        : isCompanyManager
        ? matchedAcc?.canSellOutOfStock ?? currentUser?.canSellOutOfStock ?? true
        : false;
    return {
      isRestrictedPlasiyer: false,
      repCode: rCode,
      erpCariId,
      erpCariCode,
      personFullNames,
      locationName: currentUser?.locationName || '',
      viewAllRoutes: true,
      effectiveRouteRegions: [],
      hasCustomRouteOverride: false,
      viewAllStocks: true,
      effectiveStockGroups: [],
      hasCustomStockOverride: false,
      forbiddenStockGroups: [],
      canEditDocs: managerCanEdit,
      canSellOutOfStock: managerCanSellOutOfStock,
    };
  }

  // KURAL (Tüm Şimdiki ve Gelecekteki Firmalar İçin Zorunlu Mimari):
  // Plasiyer rolündeki hiçbir kullanıcı kendine tanımlanmayan carileri göremez (viewAllRoutes daima false).
  const rawCustomRoutes = matchedAcc?.allowedRouteRegions ?? currentUser.allowedRouteRegions;
  const customErpRoutes = extractCustomErpRouteNames(rawCustomRoutes);
  const erpRoutes = matchedAcc?.erpAssignedRegions ?? currentUser.erpAssignedRegions ?? [];
  const hasCustomRouteOverride = Array.isArray(customErpRoutes);
  const effectiveRouteRegions = (hasCustomRouteOverride ? customErpRoutes : erpRoutes)
    .map((r) => normalizeRegionName(r))
    .filter(Boolean);

  const viewAllStocks = Boolean(matchedAcc?.viewAllStocks ?? currentUser.viewAllStocks ?? false);
  const customStocks = matchedAcc?.allowedStockGroups ?? currentUser.allowedStockGroups;
  const erpStocks = matchedAcc?.erpAssignedStockGroups ?? currentUser.erpAssignedStockGroups ?? [];
  const hasCustomStockOverride = Array.isArray(customStocks);
  const effectiveStockGroups = (hasCustomStockOverride ? customStocks : erpStocks)
    .map((g) => String(g || '').trim())
    .filter(Boolean);

  const forbiddenStockGroups = (
    matchedAcc?.erpForbiddenStockGroups ??
    currentUser.erpForbiddenStockGroups ??
    []
  )
    .map((g) => String(g || '').trim())
    .filter(Boolean);

  const canEditDocs = Boolean(matchedAcc?.canEditDocs ?? currentUser.canEditDocs ?? false);
  const canSellOutOfStock = Boolean(
    matchedAcc?.canSellOutOfStock ?? currentUser.canSellOutOfStock ?? false
  );

  return {
    isRestrictedPlasiyer: true,
    repCode: rCode,
    erpCariId,
    erpCariCode,
    personFullNames,
    locationName: (matchedAcc?.locationName || currentUser.locationName || '').trim(),
    viewAllRoutes: false,
    effectiveRouteRegions,
    hasCustomRouteOverride,
    viewAllStocks,
    effectiveStockGroups,
    hasCustomStockOverride,
    forbiddenStockGroups,
    canEditDocs,
    canSellOutOfStock,
  };
}

export function doesErpRouteBelongToScope(
  route: ErpRouteDefinition,
  scope: ActivePlasiyerScope,
  extraNames?: Array<string | undefined | null>
): boolean {
  const rRepCode = String(route.repCode || '').trim().toUpperCase();
  const rCariId = String(route.personelCariId || '').trim();
  const rCariCode = String(route.personelCariCode || '').trim().toUpperCase();
  const rPersonName = normalizePersonIdentity(route.personelName);

  if (rRepCode && scope.repCode && rRepCode === scope.repCode) return true;
  if (rCariId && scope.erpCariId && rCariId === scope.erpCariId) return true;
  if (
    rCariCode &&
    ((scope.erpCariCode && rCariCode === scope.erpCariCode) ||
      (scope.repCode && rCariCode === scope.repCode))
  ) {
    return true;
  }
  if (rPersonName) {
    for (const candidate of [...scope.personFullNames, ...(extraNames || [])]) {
      if (doPersonNamesMatch(rPersonName, candidate)) return true;
    }
  }
  return false;
}

export function getAuthorizedErpRoutesForUser(
  allErpRoutes: ErpRouteDefinition[],
  currentUser: AuthUser | null,
  isCompanyManager: boolean,
  accountsOverride?: PlasiyerAccount[],
  extraNames?: Array<string | undefined | null>
): ErpRouteDefinition[] {
  const scope = resolveActivePlasiyerScope(currentUser, isCompanyManager, accountsOverride);
  if (!scope.isRestrictedPlasiyer) {
    return [...allErpRoutes].sort((a, b) => {
      const aSelf = doesErpRouteBelongToScope(a, scope, extraNames) ? 0 : 1;
      const bSelf = doesErpRouteBelongToScope(b, scope, extraNames) ? 0 : 1;
      if (aSelf !== bSelf) return aSelf - bSelf;
      return (a.siraNo || 0) - (b.siraNo || 0);
    });
  }

  if (scope.hasCustomRouteOverride) {
    if (scope.effectiveRouteRegions.length === 0) return [];
    const allowedSet = new Set(scope.effectiveRouteRegions.map((r) => normalizeRegionName(r)));
    return allErpRoutes.filter((r) => allowedSet.has(normalizeRegionName(r.routeName)));
  }

  return allErpRoutes.filter((r) => doesErpRouteBelongToScope(r, scope, extraNames));
}

export function doesRecordMatchSalesRep(
  record: { salesRepCode?: string; salesRepName?: string; notes?: string },
  repCode?: string,
  repName?: string,
  erpCariId?: string
): boolean {
  const targetCode = String(repCode || '').trim().toUpperCase();
  const targetErpId = String(erpCariId || '').trim().toUpperCase();
  const targetName = String(repName || '').trim().toLocaleUpperCase('tr-TR');

  const docCode = String(record.salesRepCode || '').trim().toUpperCase();
  const docName = String(record.salesRepName || '').trim().toLocaleUpperCase('tr-TR');
  const docNotes = String(record.notes || '').trim().toLocaleUpperCase('tr-TR');

  if (targetCode && docCode && docCode === targetCode) return true;
  if (targetErpId && docCode && docCode === targetErpId) return true;
  if (targetName && docName && docName === targetName) return true;
  if (
    targetName &&
    !docCode &&
    !docName &&
    (docNotes === targetName || docNotes.startsWith(`${targetName} -`))
  ) {
    return true;
  }
  return false;
}

export function filterCustomersForPlasiyer(
  customers: Customer[],
  currentUser: AuthUser | null,
  isCompanyManager: boolean,
  accountsOverride?: PlasiyerAccount[]
): Customer[] {
  const scope = resolveActivePlasiyerScope(currentUser, isCompanyManager, accountsOverride);
  if (!scope.isRestrictedPlasiyer) {
    return customers;
  }

  if (customers.length === 0) return [];

  // Çevrimdışı / sunucusuz Demo modunda demo carileri koru
  if (typeof window !== 'undefined') {
    try {
      const rawCfg = localStorage.getItem('plasiyer_server_config');
      const parsedCfg = rawCfg ? JSON.parse(rawCfg) : undefined;
      if (isDemoMode(parsedCfg) && !currentUser?.companyCode) {
        return customers;
      }
    } catch {
      // ignore
    }
  }

  // Yedek/tamamlayıcı kaynak olarak yerel önbellekteki ERP12 Tanımlı Rutları (CARI_ROOT_CARI stops) da oku
  const cachedErpRoutes = apiService.getCachedErpRoutes();
  const authorizedCachedRoutes = getAuthorizedErpRoutesForUser(
    cachedErpRoutes,
    currentUser,
    false,
    accountsOverride
  );
  const allowedStopIds = new Set<string>();
  const allowedStopCodes = new Set<string>();
  for (const r of authorizedCachedRoutes) {
    for (const stop of r.stops || []) {
      const sid = String(stop.customerId || '').trim();
      const scode = String(stop.customerCode || '').trim().toUpperCase();
      if (sid) allowedStopIds.add(sid);
      if (scode) allowedStopCodes.add(scode);
    }
  }

  // 1. Yönetici Ayarlardan özel ERP12 Rut listesi (ERP12_RUT:...) tanımladıysa:
  // YALNIZCA o ERP12 rutlarının (CARI_ROOT_CARI) içindeki cariler gösterilir (ilçe/kod tahmini yapılmaz!).
  if (scope.hasCustomRouteOverride) {
    if (scope.effectiveRouteRegions.length === 0) {
      return [];
    }
    const customRouteSet = new Set(scope.effectiveRouteRegions.map((r) => normalizeRegionName(r)));
    return customers.filter((c) => {
      if (
        Array.isArray(c.erpRouteNames) &&
        c.erpRouteNames.some((rn) => customRouteSet.has(normalizeRegionName(rn)))
      ) {
        return true;
      }
      const cid = String(c.id || '').trim();
      const ccode = String(c.code || '').trim().toUpperCase();
      if (cid && allowedStopIds.has(cid)) return true;
      if (ccode && allowedStopCodes.has(ccode)) return true;
      return false;
    });
  }

  // 2. Standart ERP12 Modu (Tüm Şimdiki ve Gelecekteki Firmalar):
  // Plasiyer YALNIZCA kendine tanımlı ERP12 Rutlarındaki (CARI_ROOT & CARI_ROOT_CARI) carileri görebilir.
  // Kendine tanımlı rut yoksa veya cari o rutlarda değilse KESİNLİKLE gösterilmez (0 cari döner).
  return customers.filter((c) => {
    const cid = String(c.id || '').trim();
    const ccode = String(c.code || '').trim().toUpperCase();

    if (cid && allowedStopIds.has(cid)) return true;
    if (ccode && allowedStopCodes.has(ccode)) return true;

    // Eski önbellek şemasından kalmış (erpRouteSynced !== true) kayıtlarda eski SIPARIS/FIS kaynaklı assignedRepCodes'a güvenme!
    if (!c.erpRouteSynced) {
      return false;
    }

    if (
      scope.repCode &&
      Array.isArray(c.routeRepCodes) &&
      c.routeRepCodes.some((rc) => rc.trim().toUpperCase() === scope.repCode)
    ) {
      return true;
    }

    if (
      scope.erpCariId &&
      Array.isArray(c.routePersonelCariIds) &&
      c.routePersonelCariIds.some((pid) => pid.trim() === scope.erpCariId)
    ) {
      return true;
    }

    if (
      Array.isArray(c.routePersonelCariCodes) &&
      c.routePersonelCariCodes.some((pcode) => {
        const up = pcode.trim().toUpperCase();
        return (
          (scope.erpCariCode && up === scope.erpCariCode) ||
          (scope.repCode && up === scope.repCode)
        );
      })
    ) {
      return true;
    }

    if (
      scope.personFullNames.length > 0 &&
      Array.isArray(c.routePersonelNames) &&
      c.routePersonelNames.some((pName) =>
        scope.personFullNames.some((myName) => doPersonNamesMatch(pName, myName))
      )
    ) {
      return true;
    }

    return false;
  });
}

export function filterProductsForPlasiyer(
  products: Product[],
  currentUser: AuthUser | null,
  isCompanyManager: boolean,
  accountsOverride?: PlasiyerAccount[]
): Product[] {
  const scope = resolveActivePlasiyerScope(currentUser, isCompanyManager, accountsOverride);
  if (!scope.isRestrictedPlasiyer || scope.viewAllStocks) {
    return products;
  }

  const repCode = scope.repCode;
  const locName = scope.locationName;
  const locUpper = locName.toLocaleUpperCase('tr-TR');

  const forbiddenGroupSet = new Set(
    scope.forbiddenStockGroups.map((g) => g.toLocaleUpperCase('tr-TR'))
  );
  const allowedGroupSet =
    scope.effectiveStockGroups.length > 0
      ? new Set(scope.effectiveStockGroups.map((g) => g.toLocaleUpperCase('tr-TR')))
      : null;

  const hasExplicitRouteStocks = products.some(
    (p) =>
      Array.isArray(p.routeRepCodes) &&
      p.routeRepCodes.some((r) => r.trim().toUpperCase() === repCode)
  );

  const hasLocationTaggedProducts =
    Boolean(locUpper) &&
    products.some(
      (p) =>
        Array.isArray(p.locationNames) &&
        p.locationNames.some((l) => l.trim().toLocaleUpperCase('tr-TR') === locUpper)
    );

  const filtered: Product[] = [];

  for (const p of products) {
    const catUpper = (p.category || '').trim().toLocaleUpperCase('tr-TR');
    const resolvedCat = resolveProductCategory(p);
    const mainUpper = resolvedCat.mainCategory.toLocaleUpperCase('tr-TR');
    const subUpper = resolvedCat.subCategory.toLocaleUpperCase('tr-TR');

    // 1. ERP12 Personel Tanıtım Kartı -> Perakende satılamaz ürünler / gruplar her zaman gizlenir
    if (
      Array.isArray(p.forbiddenRepCodes) &&
      p.forbiddenRepCodes.some((r) => r.trim().toUpperCase() === repCode)
    ) {
      continue;
    }
    if (
      forbiddenGroupSet.has(catUpper) ||
      forbiddenGroupSet.has(mainUpper) ||
      (subUpper && forbiddenGroupSet.has(subUpper))
    ) {
      continue;
    }

    // 2. Stok Grubu filtresi (Yöneticinin seçtiği veya ERP12'den plasiyere tanımlı gruplar)
    if (
      allowedGroupSet &&
      !allowedGroupSet.has(catUpper) &&
      !allowedGroupSet.has(mainUpper) &&
      (!subUpper || !allowedGroupSet.has(subUpper))
    ) {
      continue;
    }
    if (scope.hasCustomStockOverride && (!allowedGroupSet || allowedGroupSet.size === 0)) {
      continue;
    }

    // 3. CARI_ROOT_STOK tablosunda plasiyere özel rut stokları tanımlıysa
    if (hasExplicitRouteStocks) {
      const inRoute =
        Array.isArray(p.routeRepCodes) &&
        p.routeRepCodes.some((r) => r.trim().toUpperCase() === repCode);
      if (!inRoute && !scope.canSellOutOfStock) continue;
    } else if (
      hasLocationTaggedProducts &&
      !scope.hasCustomStockOverride &&
      !scope.canSellOutOfStock
    ) {
      // 4. Varsayılan ERP12 Lokasyon Stoku Filtresi (Örn: Plasiyerin Lokasyonu = "25 ADY 050")
      // Not: Stoksuz satış yetkisi açıksa plasiyerin aracında/lokasyonunda hareket görmemiş (0 stoklu) ürünler de Tükendi olarak listelenir ve satılabilir.
      const inLocation =
        Array.isArray(p.locationNames) &&
        p.locationNames.some((l) => l.trim().toLocaleUpperCase('tr-TR') === locUpper);
      if (!inLocation) continue;
    }

    // Plasiyere tanımlı lokasyon varsa o lokasyondaki stok miktarını göster
    if (hasLocationTaggedProducts) {
      const matchedLocKey = p.locationStocks
        ? Object.keys(p.locationStocks).find(
            (k) => k.trim().toLocaleUpperCase('tr-TR') === locUpper
          )
        : undefined;
      if (matchedLocKey !== undefined && p.locationStocks) {
        filtered.push({
          ...p,
          stockQuantity: Number(p.locationStocks[matchedLocKey] ?? p.stockQuantity ?? 0),
        });
        continue;
      }
      if (scope.canSellOutOfStock && !scope.hasCustomStockOverride) {
        filtered.push({
          ...p,
          stockQuantity: 0,
        });
        continue;
      }
    }

    filtered.push(p);
  }

  return filtered;
}
