import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import type {
  VisitRecord,
  Customer,
  NoOrderReason,
  ErpRouteDefinition,
} from '../types';
import { filterCustomersForPlasiyer } from '../utils/plasiyerScope';
import { apiService } from '../services/apiService';
import { formatFullName, plasiyerAuthService } from '../services/plasiyerAuthService';
import {
  Navigation,
  CheckCircle2,
  Clock,
  Play,
  Check,
  MapPin,
  Phone,
  ShoppingCart,
  Banknote,
  FileText,
  AlertTriangle,
  X,
  RotateCcw,
  TrendingUp,
  Compass,
  Map as MapIcon,
  List,
  Sparkles,
  ShieldCheck,
  RefreshCw,
  Search,
  Route as RouteIcon,
  User,
  LocateFixed,
} from 'lucide-react';
import { CustomerStatementModal } from '../components/CustomerStatementModal';
import { RouteMap } from '../components/RouteMap';
import {
  checkGeofence,
  formatDistance,
  getNavigationUrl,
  getStartedCustomerSyncCoords,
  resolveStartedCustomerExactCoords,
  sortActiveVisitsByProximity,
  getSavedLiveGpsFix,
  saveLiveGpsFix,
  requestLiveGpsViaHttpsBridge,
  type SavedGpsFix,
} from '../services/geoService';

const toLocalIsoDate = (d: Date = new Date()): string => {
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${day}`;
};

const normalizePersonText = (val?: string | null): string =>
  String(val || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleUpperCase('tr-TR');

const STOPS_INITIAL_LIMIT = 40;

const REASON_LABELS: Record<NoOrderReason, string> = {
  stok_yeterli: 'Mevcut Stok Yeterli',
  yetkili_yoktu: 'Yetkili / Karar Verici Yoktu',
  fiyat_yuksek: 'Fiyatları Yüksek Buldu',
  odeme_gecikmesi: 'Borç / Bakiye Geciktiği İçin Sipariş Açılmadı',
  dukkan_kapali: 'İş Yeri / Dükkan Kapalıydı',
  rakip_urun_almis: 'Rakip Firmadan Mal Alınmış',
  diger: 'Diğer (Özel Açıklama)',
};

export const RoutePlanPage: React.FC = () => {
  const {
    userRole,
    currentUser,
    isCompanyManager,
    salesRep,
    selectCustomer,
    setActiveTab,
    openCollectionModal,
    openReturnModal,
    openDailyReportModal,
    serverConfig,
  } = useApp();

  const isManagerUser = isCompanyManager || userRole === 'admin';
  const isHttpInsecureOrigin =
    typeof window !== 'undefined' &&
    !window.isSecureContext &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1';

  const todayIso = toLocalIsoDate();
  const todayDayNum = (() => {
    const d = new Date().getDay();
    return d === 0 ? 1 : Math.min(d, 6);
  })();

  // ERP12 Ayarlar -> Araçta Satış -> Rut Tanımları
  const [allErpRoutes, setAllErpRoutes] = useState<ErpRouteDefinition[]>(() =>
    apiService.getCachedErpRoutes(serverConfig)
  );
  const [isLoadingRoutes, setIsLoadingRoutes] = useState<boolean>(false);
  const [selectedRouteId, setSelectedRouteId] = useState<string>('');
  const [stopSearchTerm, setStopSearchTerm] = useState<string>('');
  const [visibleStopLimit, setVisibleStopLimit] = useState<number>(STOPS_INITIAL_LIMIT);
  const [coordRefreshTick, setCoordRefreshTick] = useState<number>(0);

  const loadErpRoutes = useCallback(
    async (forceRefresh = false) => {
      setIsLoadingRoutes(true);
      try {
        const fetched = await apiService.fetchErpRoutes(serverConfig, forceRefresh);
        setAllErpRoutes(fetched);
      } finally {
        setIsLoadingRoutes(false);
      }
    },
    [serverConfig]
  );

  useEffect(() => {
    loadErpRoutes(false);
    const onRoutesUpdated = () => {
      setAllErpRoutes(apiService.getCachedErpRoutes(serverConfig));
    };
    window.addEventListener('plasiyer-erp-routes-updated', onRoutesUpdated);
    return () => window.removeEventListener('plasiyer-erp-routes-updated', onRoutesUpdated);
  }, [loadErpRoutes, serverConfig]);

  useEffect(() => {
    db.visits
      .filter((v) => !v.erpRouteId && v.status === 'pending')
      .delete()
      .catch(() => {});
  }, []);

  const matchedSelfAccount = useMemo(() => {
    const cCode = (currentUser?.companyCode || serverConfig.companyCode || '').trim().toUpperCase();
    const rCode = (currentUser?.salesRepCode || currentUser?.code || salesRep.code || '')
      .trim()
      .toUpperCase();
    return plasiyerAuthService
      .getLocalAccounts()
      .find(
        (a) =>
          (!cCode || a.companyCode.toUpperCase() === cCode) &&
          a.repCode.toUpperCase() === rCode
      );
  }, [currentUser, serverConfig.companyCode, salesRep.code]);

  const doesRouteMatchLoggedInPersonnel = useCallback(
    (route: ErpRouteDefinition): boolean => {
      const userRepCode = (
        currentUser?.salesRepCode ||
        currentUser?.code ||
        salesRep.code ||
        ''
      )
        .trim()
        .toUpperCase();
      const userErpCariId = String(matchedSelfAccount?.erpCariId || '').trim();
      const userErpCariCode = String(matchedSelfAccount?.erpCariCode || '')
        .trim()
        .toUpperCase();

      const normSalesName = normalizePersonText(salesRep.name);
      const normUserName = normalizePersonText(currentUser?.name);
      const normAccName = matchedSelfAccount
        ? normalizePersonText(
            formatFullName(matchedSelfAccount.firstName, matchedSelfAccount.lastName)
          )
        : '';

      const rRepCode = String(route.repCode || '').trim().toUpperCase();
      const rCariId = String(route.personelCariId || '').trim();
      const rCariCode = String(route.personelCariCode || '').trim().toUpperCase();
      const rPersonName = normalizePersonText(route.personelName);

      if (rRepCode && userRepCode && rRepCode === userRepCode) return true;
      if (rCariId && userErpCariId && rCariId === userErpCariId) return true;
      if (
        rCariCode &&
        ((userErpCariCode && rCariCode === userErpCariCode) ||
          (userRepCode && rCariCode === userRepCode))
      ) {
        return true;
      }
      if (
        rPersonName &&
        ((normSalesName && rPersonName === normSalesName) ||
          (normUserName && rPersonName === normUserName) ||
          (normAccName && rPersonName === normAccName))
      ) {
        return true;
      }
      return false;
    },
    [currentUser, salesRep.code, salesRep.name, matchedSelfAccount]
  );

  const visibleRoutes = useMemo(() => {
    if (isManagerUser) {
      return [...allErpRoutes].sort((a, b) => {
        const aSelf = doesRouteMatchLoggedInPersonnel(a) ? 0 : 1;
        const bSelf = doesRouteMatchLoggedInPersonnel(b) ? 0 : 1;
        if (aSelf !== bSelf) return aSelf - bSelf;
        return (a.siraNo || 0) - (b.siraNo || 0);
      });
    }
    return allErpRoutes.filter((r) => doesRouteMatchLoggedInPersonnel(r));
  }, [allErpRoutes, isManagerUser, doesRouteMatchLoggedInPersonnel]);

  useEffect(() => {
    if (visibleRoutes.length === 0) {
      if (selectedRouteId !== '') setSelectedRouteId('');
      return;
    }
    if (!visibleRoutes.some((r) => r.routeId === selectedRouteId)) {
      setSelectedRouteId(visibleRoutes[0].routeId);
      setVisibleStopLimit(STOPS_INITIAL_LIMIT);
      setStopSearchTerm('');
    }
  }, [visibleRoutes, selectedRouteId]);

  const activeRoute = useMemo(
    () => visibleRoutes.find((r) => r.routeId === selectedRouteId) || visibleRoutes[0] || null,
    [visibleRoutes, selectedRouteId]
  );

  const rawCustomers = useLiveQuery(() => db.customers.toArray(), []) || [];
  const customers = useMemo(
    () => filterCustomersForPlasiyer(rawCustomers, currentUser, isCompanyManager),
    [rawCustomers, currentUser, isCompanyManager]
  );

  // SADECE GERÇEK CANLI KONUM STATE'İ (Sahte / Simüle Konum Yok!)
  const [viewMode, setViewMode] = useState<'split' | 'map' | 'list'>('split');
  const [selectedVisitId, setSelectedVisitId] = useState<number | null>(null);
  const [liveLocation, setLiveLocation] = useState<SavedGpsFix | null>(() => getSavedLiveGpsFix());
  const [isAcquiringGps, setIsAcquiringGps] = useState<boolean>(false);
  const [gpsNotice, setGpsNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [isOptimizing, setIsOptimizing] = useState<boolean>(false);

  // konum-al.html tam sayfa dönüşünden (?gps_lat=...&gps_lon=...) gerçek canlı koordinatı yakala
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const qLat = Number(params.get('gps_lat'));
    const qLon = Number(params.get('gps_lon'));
    const qAcc = Number(params.get('gps_acc') || 15);
    if (params.has('gps_lat') && Number.isFinite(qLat) && Number.isFinite(qLon)) {
      const fix: SavedGpsFix = {
        latitude: qLat,
        longitude: qLon,
        accuracy: qAcc,
        timestamp: Date.now(),
      };
      saveLiveGpsFix(fix);
      setLiveLocation(fix);
      setGpsNotice(null);

      params.delete('gps_lat');
      params.delete('gps_lon');
      params.delete('gps_acc');
      const nextQs = params.toString();
      const cleanUrl = `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
    }
  }, []);

  // HTTPS veya localhost üzerinde doğrudan tarayıcı donanım GPS takibi (Canlı)
  useEffect(() => {
    if (isHttpInsecureOrigin || !('geolocation' in navigator)) {
      return;
    }

    let watchId: number | null = null;

    const startWatching = () => {
      if (document.visibilityState === 'hidden') {
        if (watchId !== null) {
          navigator.geolocation.clearWatch(watchId);
          watchId = null;
        }
        return;
      }

      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
      }

      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const fix: SavedGpsFix = {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            timestamp: pos.timestamp || Date.now(),
          };
          setLiveLocation(fix);
          saveLiveGpsFix(fix);
          setGpsNotice(null);
        },
        (err) => {
          if (err.code === 1) {
            setGpsNotice({
              type: 'error',
              text: 'Cihaz konum izni kapalı. Canlı konumunuzu görmek için tarayıcıdan konum izni verin.',
            });
          }
        },
        {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 10000,
        }
      );
    };

    const stopWatching = () => {
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
    };

    startWatching();

    const onVis = () => {
      if (document.visibilityState === 'hidden') stopWatching();
      else startWatching();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      stopWatching();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [isHttpInsecureOrigin]);

  // Gerçek Canlı GPS Konumunu İste / Yenile (Hem HTTP Sunucu hem HTTPS Uyumlu)
  const handleRequestLiveGps = useCallback(() => {
    setGpsNotice(null);
    if (isHttpInsecureOrigin) {
      setIsAcquiringGps(true);
      requestLiveGpsViaHttpsBridge(
        (fix) => {
          setIsAcquiringGps(false);
          setLiveLocation(fix);
          setGpsNotice(null);
        },
        (errMsg) => {
          setIsAcquiringGps(false);
          setGpsNotice({ type: 'error', text: errMsg });
        }
      );
      return;
    }

    if (!('geolocation' in navigator)) return;
    setIsAcquiringGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const fix: SavedGpsFix = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: pos.timestamp || Date.now(),
        };
        setLiveLocation(fix);
        saveLiveGpsFix(fix);
        setIsAcquiringGps(false);
        setGpsNotice(null);
      },
      () => {
        setIsAcquiringGps(false);
        setGpsNotice({
          type: 'error',
          text: 'Anlık GPS sinyali alınamadı. Konum servisinizin açık olduğundan emin olun.',
        });
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }, [isHttpInsecureOrigin]);

  // Canlı ziyaret kayıtları (Dexie)
  const rawTodayVisits =
    useLiveQuery(
      () => db.visits.where('visitDate').equals(todayIso).toArray(),
      [todayIso]
    ) || [];

  const ensureRouteVisitsSynced = useCallback(async (): Promise<VisitRecord[]> => {
    if (!activeRoute) return [];
    const existingAll = await db.visits.where('visitDate').equals(todayIso).toArray();
    const existingForRoute = existingAll.filter((v) => v.erpRouteId === activeRoute.routeId);
    const byStopKey = new Map<string, VisitRecord>();
    for (const ex of existingForRoute) {
      const key = ex.erpStopId || ex.customerId;
      if (key && !byStopKey.has(key)) {
        byStopKey.set(key, ex);
      }
    }

    const validStopKeys = new Set<string>();
    const toInsert: VisitRecord[] = [];

    activeRoute.stops.forEach((stop, idx) => {
      const stopKey = stop.stopId || stop.customerId;
      validStopKeys.add(stopKey);
      const found = byStopKey.get(stopKey);
      if (!found) {
        toInsert.push({
          customerId: stop.customerId,
          customerCode: stop.customerCode || stop.cardCode,
          customerName: stop.customerName,
          customerAddress: stop.address || undefined,
          salesRepCode: activeRoute.repCode || salesRep.code,
          visitDate: todayIso,
          dayOfWeek: todayDayNum,
          status: 'pending',
          synced: true,
          routeOrder: idx + 1,
          erpRouteId: activeRoute.routeId,
          erpRouteName: activeRoute.routeName,
          erpStopId: stop.stopId,
          cardCode: stop.cardCode || stop.customerCode,
          extraName: stop.extraName || undefined,
        });
      } else if (
        found.id &&
        (found.customerName !== stop.customerName ||
          (stop.address && found.customerAddress !== stop.address) ||
          found.cardCode !== (stop.cardCode || stop.customerCode) ||
          found.extraName !== (stop.extraName || undefined))
      ) {
        db.visits
          .update(found.id, {
            customerName: stop.customerName,
            customerAddress: stop.address || found.customerAddress,
            cardCode: stop.cardCode || stop.customerCode,
            extraName: stop.extraName || undefined,
            erpRouteName: activeRoute.routeName,
          })
          .catch(() => {});
      }
    });

    const staleIds = existingForRoute
      .filter(
        (ex) =>
          ex.id &&
          ex.status === 'pending' &&
          !validStopKeys.has(ex.erpStopId || ex.customerId)
      )
      .map((ex) => ex.id as number);

    if (staleIds.length > 0) {
      await db.visits.bulkDelete(staleIds).catch(() => {});
    }
    if (toInsert.length > 0) {
      await db.visits.bulkAdd(toInsert).catch(() => {});
    }

    const finalRows = await db.visits.where('visitDate').equals(todayIso).toArray();
    return finalRows
      .filter((v) => v.erpRouteId === activeRoute.routeId)
      .sort((a, b) => (a.routeOrder ?? 999999) - (b.routeOrder ?? 999999));
  }, [activeRoute, todayIso, todayDayNum, salesRep.code]);

  useEffect(() => {
    ensureRouteVisitsSynced().catch(() => {});
  }, [ensureRouteVisitsSynced]);

  const visits = useMemo<VisitRecord[]>(() => {
    if (!activeRoute) return [];
    const persisted = rawTodayVisits
      .filter((v) => v.erpRouteId === activeRoute.routeId)
      .sort((a, b) => (a.routeOrder ?? 999999) - (b.routeOrder ?? 999999));

    if (persisted.length > 0) return persisted;

    return activeRoute.stops.map((stop, idx) => ({
      customerId: stop.customerId,
      customerCode: stop.customerCode || stop.cardCode,
      customerName: stop.customerName,
      customerAddress: stop.address || undefined,
      salesRepCode: activeRoute.repCode || salesRep.code,
      visitDate: todayIso,
      dayOfWeek: todayDayNum,
      status: 'pending',
      synced: true,
      routeOrder: idx + 1,
      erpRouteId: activeRoute.routeId,
      erpRouteName: activeRoute.routeName,
      erpStopId: stop.stopId,
      cardCode: stop.cardCode || stop.customerCode,
      extraName: stop.extraName || undefined,
    }));
  }, [activeRoute, rawTodayVisits, salesRep.code, todayIso, todayDayNum]);

  // YALNIZCA Ziyaret Başlatılmış (in_progress) Aktif Cariler!
  const activeInProgressVisits = useMemo(
    () =>
      visits
        .filter((v) => v.status === 'in_progress')
        .sort((a, b) => (a.routeOrder ?? 999999) - (b.routeOrder ?? 999999)),
    [visits]
  );

  // Müşteri haritası (Koordinatlar sadece gerçek ENLEM/BOYLAM veya ziyaret başlatılan carilerin gerçek adresinden gelir)
  const customerMap = useMemo(() => {
    const m = new Map<string, Customer>();
    rawCustomers.forEach((c) => m.set(c.id, c));
    customers.forEach((c) => m.set(c.id, c));

    const startedIds = new Set(activeInProgressVisits.map((v) => v.customerId));

    if (activeRoute) {
      for (const stop of activeRoute.stops) {
        const existing = m.get(stop.customerId);
        const mergedCity =
          stop.city ||
          (existing?.city && existing.city !== 'Erzurum' ? existing.city : undefined) ||
          activeRoute.routeName ||
          '';
        const mergedDistrict =
          stop.district ||
          (existing?.district && existing.district !== 'Merkez' ? existing.district : undefined) ||
          '';
        const mergedAddress = stop.address || existing?.address || '';
        const directLat = stop.latitude ?? existing?.latitude;
        const directLon = stop.longitude ?? existing?.longitude;

        let resolvedLat = directLat;
        let resolvedLon = directLon;

        // Sadece ziyaret başlatılmış cariler için senkron/önbellek koordinat çözümlemesi uygula
        if (startedIds.has(stop.customerId) && (!resolvedLat || !resolvedLon)) {
          const syncCoord = getStartedCustomerSyncCoords(
            {
              id: stop.customerId,
              code: stop.customerCode || stop.cardCode,
              name: stop.customerName,
              city: mergedCity,
              district: mergedDistrict,
              regionCode: existing?.regionCode,
              address: mergedAddress,
              latitude: directLat,
              longitude: directLon,
            },
            {
              routeName: activeRoute.routeName,
              cardCode: stop.cardCode,
            }
          );
          if (syncCoord) {
            resolvedLat = syncCoord.latitude;
            resolvedLon = syncCoord.longitude;
          }
        }

        m.set(stop.customerId, {
          id: stop.customerId,
          code: stop.customerCode || stop.cardCode || existing?.code || '',
          name: stop.customerName || existing?.name || '',
          city: mergedCity,
          district: mergedDistrict,
          regionCode: existing?.regionCode,
          address: mergedAddress,
          phone: stop.phone || existing?.phone || '',
          balance: existing?.balance ?? 0,
          riskLimit: existing?.riskLimit ?? 0,
          salesRepCode: activeRoute.repCode || existing?.salesRepCode || salesRep.code,
          priceList: existing?.priceList ?? 1,
          specialDiscount: existing?.specialDiscount ?? 0,
          latitude: resolvedLat,
          longitude: resolvedLon,
        });
      }
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawCustomers, customers, activeRoute, activeInProgressVisits, salesRep.code, coordRefreshTick]);

  // Ziyaret başlatılmış (in_progress) carilerin açık adreslerini anında nokta atışı geocode et
  useEffect(() => {
    if (activeInProgressVisits.length === 0 || !activeRoute) return;
    let cancelled = false;

    (async () => {
      let changed = false;
      for (const v of activeInProgressVisits) {
        if (cancelled) return;
        const cust = customerMap.get(v.customerId);
        if (!cust) continue;
        const exact = await resolveStartedCustomerExactCoords(cust, {
          routeName: activeRoute.routeName,
          cardCode: v.cardCode,
        });
        if (
          exact &&
          (cust.latitude !== exact.latitude || cust.longitude !== exact.longitude)
        ) {
          changed = true;
        }
      }
      if (!cancelled && changed) {
        setCoordRefreshTick((t) => t + 1);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeInProgressVisits.map((v) => v.customerId).join(','), activeRoute?.routeId]);

  const filteredVisits = useMemo(() => {
    const q = stopSearchTerm.trim().toLocaleLowerCase('tr-TR');
    // Aktif ziyaret başlatılanlar listenin en üstünde görünsün ki plasiyer hemen yönetebilsin
    const ordered = [...visits].sort((a, b) => {
      const aActive = a.status === 'in_progress' ? 0 : 1;
      const bActive = b.status === 'in_progress' ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return (a.routeOrder ?? 999999) - (b.routeOrder ?? 999999);
    });
    if (!q) return ordered;
    return ordered.filter(
      (v) =>
        v.customerName.toLocaleLowerCase('tr-TR').includes(q) ||
        v.customerCode.toLocaleLowerCase('tr-TR').includes(q) ||
        (v.cardCode || '').toLocaleLowerCase('tr-TR').includes(q) ||
        (v.extraName || '').toLocaleLowerCase('tr-TR').includes(q) ||
        (v.customerAddress || '').toLocaleLowerCase('tr-TR').includes(q)
    );
  }, [visits, stopSearchTerm]);

  // Modallar
  const [statementCustomer, setStatementCustomer] = useState<Customer | null>(null);
  const [noOrderModalVisit, setNoOrderModalVisit] = useState<VisitRecord | null>(null);
  const [selectedReason, setSelectedReason] = useState<NoOrderReason>('stok_yeterli');
  const [reasonNotes, setReasonNotes] = useState('');

  // Ziyaret Başlat: Carinin konumunu çözer ve haritada canlı konumunuzdan o cariye rota oluşturur!
  const handleStartVisit = async (visit: VisitRecord) => {
    let targetVisitId = visit.id;
    if (!targetVisitId && visit.erpRouteId) {
      const syncedRows = await ensureRouteVisitsSynced();
      const found = syncedRows.find((v) =>
        visit.erpStopId ? v.erpStopId === visit.erpStopId : v.customerId === visit.customerId
      );
      targetVisitId = found?.id;
    }
    if (!targetVisitId) return;

    const cust = customerMap.get(visit.customerId);
    let exactCoords: { latitude: number; longitude: number } | null = null;
    if (cust) {
      exactCoords = await resolveStartedCustomerExactCoords(cust, {
        routeName: activeRoute?.routeName,
        cardCode: visit.cardCode,
      });
    }

    let distance = 0;
    let isWithin: boolean | undefined = undefined;
    let status: 'inside' | 'outside' | 'unknown' = 'unknown';

    if (liveLocation && exactCoords) {
      const gf = checkGeofence(
        liveLocation.latitude,
        liveLocation.longitude,
        exactCoords.latitude,
        exactCoords.longitude,
        cust?.geofenceRadiusMeters || 150
      );
      distance = gf.distanceMeters;
      isWithin = gf.isWithin;
      status = gf.status;
    }

    const nowIso = new Date().toISOString();
    await db.visits.update(targetVisitId, {
      status: 'in_progress',
      checkInTime: nowIso,
      checkInLatitude: liveLocation?.latitude,
      checkInLongitude: liveLocation?.longitude,
      distanceMeters: distance || undefined,
      isWithinGeofence: isWithin,
      geofenceStatus: status,
    });

    setCoordRefreshTick((t) => t + 1);
    setSelectedVisitId(targetVisitId);

    // Eğer henüz canlı konum açık değilse kullanıcıyı bilgilendir
    if (!liveLocation) {
      setGpsNotice({
        type: 'info',
        text: `"${visit.customerName}" haritaya eklendi. Kendi konumunuzdan rota çizilmesi için "Canlı Konumumu Aç" butonuna dokunun.`,
      });
    } else {
      setGpsNotice(null);
    }
  };

  // Yanlışlıkla başlatılan ziyareti rotadan çıkar (Bekliyor durumuna geri al)
  const handleCancelActiveVisit = async (visit: VisitRecord) => {
    if (!visit.id) return;
    await db.visits.update(visit.id, {
      status: 'pending',
      checkInTime: undefined,
      isWithinGeofence: undefined,
      distanceMeters: undefined,
    });
    if (selectedVisitId === visit.id) {
      setSelectedVisitId(null);
    }
  };

  const handleStartOrder = (visit: VisitRecord) => {
    const cust = customerMap.get(visit.customerId);
    if (cust) {
      selectCustomer(cust);
      setActiveTab('catalog');
    }
  };

  const handleOpenCollection = (visit: VisitRecord) => {
    const cust = customerMap.get(visit.customerId);
    if (cust) {
      openCollectionModal(cust);
    }
  };

  const handleOpenReturn = (visit: VisitRecord) => {
    const cust = customerMap.get(visit.customerId);
    if (cust) {
      openReturnModal(cust);
    }
  };

  const handleFinishVisit = async (visit: VisitRecord) => {
    if (!visit.id) return;
    if (visit.orderCreated || visit.collectionCreated) {
      const nowIso = new Date().toISOString();
      const duration = visit.checkInTime
        ? Math.round((new Date(nowIso).getTime() - new Date(visit.checkInTime).getTime()) / 60000)
        : 10;

      await db.visits.update(visit.id, {
        status: 'completed',
        checkOutTime: nowIso,
        durationMinutes: duration,
      });
    } else {
      setNoOrderModalVisit(visit);
      setSelectedReason('stok_yeterli');
      setReasonNotes('');
    }
  };

  const handleSaveNoOrderVisit = async () => {
    if (!noOrderModalVisit?.id) return;
    const nowIso = new Date().toISOString();
    const duration = noOrderModalVisit.checkInTime
      ? Math.round(
          (new Date(nowIso).getTime() - new Date(noOrderModalVisit.checkInTime).getTime()) / 60000
        )
      : 5;

    await db.visits.update(noOrderModalVisit.id, {
      status: 'skipped',
      checkOutTime: nowIso,
      durationMinutes: duration,
      noOrderReason: selectedReason,
      noOrderNotes: reasonNotes,
    });

    setNoOrderModalVisit(null);
  };

  // SADECE Ziyaret Başlatılmış (in_progress) Carileri Gerçek Canlı Konumunuza Göre Optimize Et!
  const handleOptimizeActiveRoute = async () => {
    if (activeInProgressVisits.length === 0) {
      setGpsNotice({
        type: 'info',
        text: 'Rota oluşturmak için önce listeden gideceğiniz cari veya carilerde "Ziyaret Başlat" butonuna dokunun.',
      });
      return;
    }

    if (!liveLocation) {
      setGpsNotice({
        type: 'info',
        text: 'Gerçek konumunuza göre sıralamak için önce canlı GPS konumunuz alınıyor...',
      });
      handleRequestLiveGps();
      return;
    }

    setIsOptimizing(true);
    try {
      const coordsMap = new Map<string, { latitude: number; longitude: number }>();
      for (const v of activeInProgressVisits) {
        const cust = customerMap.get(v.customerId);
        if (cust) {
          const resolved = await resolveStartedCustomerExactCoords(cust, {
            routeName: activeRoute?.routeName,
            cardCode: v.cardCode,
          });
          if (resolved) {
            coordsMap.set(v.customerId, resolved);
          }
        }
      }

      const { sorted, totalDistanceMeters } = sortActiveVisitsByProximity(
        activeInProgressVisits,
        coordsMap,
        liveLocation.latitude,
        liveLocation.longitude
      );

      await db.transaction('rw', db.visits, async () => {
        for (let i = 0; i < sorted.length; i++) {
          if (sorted[i].id) {
            await db.visits.update(sorted[i].id!, { routeOrder: i + 1 });
          }
        }
      });

      setCoordRefreshTick((t) => t + 1);
      setSelectedVisitId(sorted[0]?.id || null);
      setGpsNotice({
        type: 'info',
        text: `✓ Ziyaret başlattığınız ${sorted.length} cari gerçek canlı konumunuza göre en yakından uzağa sıralandı (${formatDistance(
          totalDistanceMeters
        )}).`,
      });
    } finally {
      setIsOptimizing(false);
    }
  };

  const totalVisits = visits.length;
  const completedVisits = visits.filter(
    (v) => v.status === 'completed' || v.status === 'skipped'
  ).length;
  const inProgressCount = activeInProgressVisits.length;

  return (
    <div className="p-3 md:p-6 pb-36 md:pb-12 space-y-4 max-w-7xl mx-auto text-slate-900 dark:text-slate-100 animate-fadeIn w-full">
      {/* Üst Başlık & Plasiyer Rut Özeti */}
      <div className="bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-950 text-white rounded-3xl p-5 shadow-sm border border-blue-800/60 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap justify-between items-center gap-2 text-xs text-blue-200">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-blue-500/20 text-blue-400 flex items-center justify-center font-bold">
              <Compass className="w-4 h-4" />
            </div>
            <div>
              <span className="font-bold text-white text-sm block">Canlı Konum &amp; Ziyaret Rotası</span>
              <span className="text-[10px] text-blue-300">
                Haritada yalnızca gerçek canlı konumunuz ve ziyaret başlattığınız cariler gösterilir
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={openDailyReportModal}
              className="bg-amber-500 hover:bg-amber-400 text-slate-950 px-2.5 py-1 rounded-xl text-xs font-black flex items-center gap-1 shadow-sm transition active:scale-95"
              title="Günün Kapanış ve Z Raporunu İncele"
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>Z Raporu</span>
            </button>
            <span className="bg-blue-800/80 px-2.5 py-1 rounded-full text-xs font-bold font-mono">
              {salesRep.code} &bull; {salesRep.name}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-blue-800/40 text-xs">
          <div>
            <span className="text-[10px] text-blue-300 block">Aktif Rota Carisi</span>
            <span className="text-lg font-black text-amber-400">{inProgressCount}</span>
          </div>
          <div>
            <span className="text-[10px] text-blue-300 block">Tamamlanan</span>
            <span className="text-lg font-black text-emerald-400">
              {completedVisits} / {totalVisits}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-blue-300 block">Canlı GPS</span>
            <span className="text-xs font-bold text-white flex items-center gap-1.5 mt-1 truncate">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  liveLocation ? 'bg-emerald-400 animate-ping' : 'bg-rose-400'
                }`}
              ></span>
              <span className="truncate">{liveLocation ? 'Açık (Canlı)' : 'Bekleniyor'}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Sadeleştirilmiş Canlı GPS & Aktif Ziyaret Rota Çubuğu */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-xs space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-[220px]">
            <button
              type="button"
              onClick={handleRequestLiveGps}
              disabled={isAcquiringGps}
              className={`px-3 py-2 rounded-xl font-extrabold flex items-center gap-1.5 transition active:scale-95 shadow-xs ${
                liveLocation
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
              }`}
            >
              <LocateFixed className={`w-3.5 h-3.5 shrink-0 ${isAcquiringGps ? 'animate-spin' : ''}`} />
              <span>
                {isAcquiringGps
                  ? 'Canlı Konum Alınıyor...'
                  : liveLocation
                  ? 'Canlı Konum Aktif (Yenile)'
                  : 'Canlı Konumumu Aç'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleOptimizeActiveRoute}
              disabled={isOptimizing}
              className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-extrabold flex items-center gap-1.5 transition active:scale-95 shadow-xs"
              title="Ziyaret başlattığınız carileri gerçek konumunuza en yakından uzağa sıralar"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>
                {isOptimizing
                  ? 'Rota Sıralanıyor...'
                  : inProgressCount > 0
                  ? `Aktif Rotayı Optimize Et (${inProgressCount})`
                  : 'Rotayı Optimize Et'}
              </span>
            </button>
          </div>

          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl shrink-0 border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`p-1.5 px-2 rounded-lg transition flex items-center gap-1 text-[11px] font-bold ${
                viewMode === 'split'
                  ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
            >
              <Compass className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Böl</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('map')}
              className={`p-1.5 px-2 rounded-lg transition flex items-center gap-1 text-[11px] font-bold ${
                viewMode === 'map'
                  ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
            >
              <MapIcon className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Harita</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`p-1.5 px-2 rounded-lg transition flex items-center gap-1 text-[11px] font-bold ${
                viewMode === 'list'
                  ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
            >
              <List className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Liste</span>
            </button>
          </div>
        </div>

        {gpsNotice && (
          <div
            className={`p-2.5 rounded-xl text-[11px] font-semibold flex items-center justify-between gap-2 ${
              gpsNotice.type === 'error'
                ? 'bg-rose-500/10 border border-rose-500/30 text-rose-800 dark:text-rose-300'
                : 'bg-blue-500/10 border border-blue-500/30 text-blue-900 dark:text-blue-200'
            }`}
          >
            <span>{gpsNotice.text}</span>
            <button
              type="button"
              onClick={() => setGpsNotice(null)}
              className="p-0.5 opacity-70 hover:opacity-100 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* ERP12 Tanımlı Rut Seçici */}
      {visibleRoutes.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <RouteIcon className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 truncate">
                {isManagerUser
                  ? `ERP12 Tanımlı Rutlar (${visibleRoutes.length})`
                  : visibleRoutes.length > 1
                  ? `Size Tanımlı ERP12 Rutları (${visibleRoutes.length})`
                  : 'ERP12 Tanımlı Rutunuz'}
              </span>
            </div>

            <button
              type="button"
              onClick={() => loadErpRoutes(true)}
              disabled={isLoadingRoutes}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-[11px] font-bold transition active:scale-95 shrink-0"
            >
              <RefreshCw
                className={`w-3 h-3 ${isLoadingRoutes ? 'animate-spin text-blue-500' : ''}`}
              />
              <span>Rutları Yenile</span>
            </button>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-0.5 no-scrollbar">
            {visibleRoutes.map((r) => {
              const isSelected = activeRoute?.routeId === r.routeId;
              return (
                <button
                  key={r.routeId}
                  type="button"
                  onClick={() => {
                    setSelectedRouteId(r.routeId);
                    setVisibleStopLimit(STOPS_INITIAL_LIMIT);
                    setStopSearchTerm('');
                    setSelectedVisitId(null);
                  }}
                  className={`shrink-0 px-3.5 py-2 rounded-xl text-left transition border flex items-center gap-2 ${
                    isSelected
                      ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-600/25'
                      : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-extrabold tracking-tight">{r.routeName}</span>
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                          isSelected
                            ? 'bg-white/20 text-white'
                            : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {r.stops.length} Cari
                      </span>
                    </div>
                    {r.personelName && (isManagerUser || visibleRoutes.length > 1) && (
                      <div
                        className={`text-[10px] flex items-center gap-1 mt-0.5 ${
                          isSelected ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        <User className="w-2.5 h-2.5 shrink-0" />
                        <span>{r.personelName}</span>
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* HARİTA: Yalnızca Gerçek Canlı Konum + Ziyaret Başlatılan Cariler & Karayolu Rotası */}
      {viewMode !== 'list' && (
        <div className={`transition-all duration-300 ${viewMode === 'map' ? 'h-[65vh]' : 'h-[390px]'}`}>
          <RouteMap
            activeVisits={activeInProgressVisits}
            customerMap={customerMap}
            liveLocation={liveLocation}
            isAcquiringGps={isAcquiringGps}
            onRequestLiveGps={handleRequestLiveGps}
            selectedVisitId={selectedVisitId}
            onSelectVisit={(v) => setSelectedVisitId(v.id || null)}
            onStartOrder={(v) => handleStartOrder(v)}
            onFinishVisit={(v) => handleFinishVisit(v)}
          />
        </div>
      )}

      {/* ERP12 Rut Cari Listesi */}
      {viewMode !== 'map' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 px-1">
            <span className="font-bold uppercase tracking-wider text-[11px]">
              {activeRoute
                ? `${activeRoute.routeName} RUT LİSTESİ${
                    activeRoute.personelName ? ` • ${activeRoute.personelName}` : ''
                  }`
                : 'ERP12 RUT LİSTESİ'}
            </span>
            <span>
              {inProgressCount > 0
                ? `${inProgressCount} Aktif Ziyaret • Toplam ${visits.length} Cari`
                : `${visits.length} Cari (Rota için Ziyaret Başlat'a dokunun)`}
            </span>
          </div>

          {visits.length > 6 && (
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-no-autoscroll="true"
                value={stopSearchTerm}
                onChange={(e) => {
                  setStopSearchTerm(e.target.value);
                  setVisibleStopLimit(STOPS_INITIAL_LIMIT);
                }}
                placeholder="Bu rut içindeki carilerde ara (Ad, Kart kodu, Ek ad veya Adres)..."
                className="w-full min-w-0 max-w-full pl-9 pr-9 py-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-2xs"
              />
              {stopSearchTerm && (
                <button
                  type="button"
                  onClick={() => setStopSearchTerm('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}

          {visits.length === 0 ? (
            <div className="py-12 text-center text-slate-400 bg-white dark:bg-slate-900/50 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-3">
              <RouteIcon className="w-10 h-10 mx-auto opacity-35 text-blue-500" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                {isLoadingRoutes
                  ? 'ERP12 Rut tanımları yükleniyor...'
                  : visibleRoutes.length === 0
                  ? 'ERP12 sisteminde bu personele tanımlı bir Rut bulunamadı.'
                  : 'Seçili rutta henüz tanımlı cari bulunmuyor.'}
              </p>
            </div>
          ) : filteredVisits.length === 0 ? (
            <div className="py-10 text-center text-slate-400 bg-white dark:bg-slate-900/50 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                Aramanızla eşleşen cari bulunamadı.
              </p>
            </div>
          ) : (
            <>
              {filteredVisits.slice(0, visibleStopLimit).map((visit, idx) => {
                const cust = customerMap.get(visit.customerId);
                const isInProgress = visit.status === 'in_progress';
                const isCompleted = visit.status === 'completed';
                const isSkipped = visit.status === 'skipped';
                const isSelected = selectedVisitId !== null && selectedVisitId === visit.id;
                const activeIdx = isInProgress
                  ? activeInProgressVisits.findIndex((a) => a.customerId === visit.customerId) + 1
                  : 0;
                const displayOrder = isInProgress ? activeIdx : visit.routeOrder || idx + 1;
                const displayCode = visit.cardCode || visit.customerCode;

                const geofence =
                  isInProgress && liveLocation && cust?.latitude && cust?.longitude
                    ? checkGeofence(
                        liveLocation.latitude,
                        liveLocation.longitude,
                        cust.latitude,
                        cust.longitude,
                        cust.geofenceRadiusMeters || 150
                      )
                    : null;

                const navHref =
                  isInProgress && cust
                    ? cust.address && cust.address.trim().length >= 8
                      ? `https://www.google.com/maps/dir/?api=1&${
                          liveLocation
                            ? `origin=${liveLocation.latitude},${liveLocation.longitude}&`
                            : ''
                        }destination=${encodeURIComponent(
                          [cust.address, cust.district, cust.city].filter(Boolean).join(', ')
                        )}&travelmode=driving`
                      : cust.latitude && cust.longitude
                      ? getNavigationUrl(cust.latitude, cust.longitude, cust.name, 'google')
                      : undefined
                    : undefined;

                return (
                  <div
                    key={visit.id || visit.erpStopId || `${visit.customerId}-${idx}`}
                    onClick={() => isInProgress && visit.id && setSelectedVisitId(visit.id)}
                    className={`bg-white dark:bg-slate-900 rounded-2xl p-4 border transition-all shadow-xs ${
                      isInProgress
                        ? 'border-amber-500 ring-2 ring-amber-500/20 shadow-md cursor-pointer'
                        : isCompleted
                        ? 'border-emerald-500/40 bg-emerald-50/20 dark:bg-emerald-950/10'
                        : isSkipped
                        ? 'border-slate-300 dark:border-slate-700 opacity-80'
                        : isSelected
                        ? 'border-indigo-500 ring-2 ring-indigo-500/20'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div
                          className={`w-7 h-7 rounded-lg font-bold text-xs flex items-center justify-center shrink-0 ${
                            isInProgress
                              ? 'bg-amber-600 text-white'
                              : isCompleted
                              ? 'bg-emerald-600 text-white'
                              : isSkipped
                              ? 'bg-slate-500 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {isCompleted ? <Check className="w-4 h-4" /> : displayOrder}
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-mono font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                              {displayCode}
                            </span>

                            {visit.extraName && (
                              <span className="text-[10px] font-extrabold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 px-2 py-0.5 rounded-full">
                                {visit.extraName}
                              </span>
                            )}

                            {isInProgress && (
                              <span className="flex items-center gap-1 text-[10px] font-extrabold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 rounded-full">
                                <Clock className="w-3 h-3" /> Haritada &amp; Rotada Aktif
                              </span>
                            )}

                            {geofence && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 border bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300">
                                {geofence.isWithin ? (
                                  <>
                                    <ShieldCheck className="w-3 h-3 text-emerald-600" />
                                    <span>Konumdasınız ({formatDistance(geofence.distanceMeters)})</span>
                                  </>
                                ) : (
                                  <>
                                    <MapPin className="w-3 h-3" />
                                    <span>Mesafe: {formatDistance(geofence.distanceMeters)}</span>
                                  </>
                                )}
                              </span>
                            )}

                            {isCompleted && (
                              <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 rounded-full">
                                <CheckCircle2 className="w-3 h-3" /> Tamamlandı
                              </span>
                            )}
                            {isSkipped && (
                              <span className="flex items-center gap-1 text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 rounded-full">
                                <AlertTriangle className="w-3 h-3" /> Siparişsiz
                              </span>
                            )}
                          </div>

                          <h3 className="font-bold text-sm text-slate-900 dark:text-white mt-1 break-words">
                            {visit.customerName}
                          </h3>

                          {(visit.customerAddress || cust?.address || cust?.district || cust?.city) && (
                            <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                              <MapPin className="w-3 h-3 shrink-0 text-slate-400" />
                              <span className="truncate">
                                {visit.customerAddress ||
                                  cust?.address ||
                                  [cust?.district, cust?.city].filter(Boolean).join(' / ')}
                              </span>
                            </p>
                          )}
                        </div>
                      </div>

                      {cust && (
                        <div className="text-right shrink-0">
                          <div className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500">
                            Bakiye
                          </div>
                          <div
                            className={`text-xs font-black ${
                              cust.balance > 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            {cust.balance.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺
                          </div>
                        </div>
                      )}
                    </div>

                    {isSkipped && visit.noOrderReason && (
                      <div className="mt-2.5 p-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-300">
                        <span className="font-bold">Ziyaret Notu: </span>
                        <span>{REASON_LABELS[visit.noOrderReason] || visit.noOrderReason}</span>
                        {visit.noOrderNotes && (
                          <p className="text-[11px] mt-0.5 text-slate-600 dark:text-slate-400">
                            "{visit.noOrderNotes}"
                          </p>
                        )}
                      </div>
                    )}

                    <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {cust?.phone && (
                          <a
                            href={`tel:${cust.phone}`}
                            onClick={(e) => e.stopPropagation()}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                            title="Telefonla Ara"
                          >
                            <Phone className="w-3.5 h-3.5" />
                          </a>
                        )}

                        {navHref && (
                          <a
                            href={navHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="p-1.5 rounded-lg text-indigo-600 hover:text-indigo-700 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition flex items-center gap-1 text-[11px] font-bold"
                            title="Google Haritalar ile Yol Tarifi Al"
                          >
                            <Navigation className="w-3.5 h-3.5" />
                            <span>Yol Tarifi</span>
                          </a>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (cust) setStatementCustomer(cust);
                          }}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                          title="Cari Ekstre Gör"
                        >
                          <FileText className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenCollection(visit);
                          }}
                          className="p-1.5 rounded-lg text-amber-600 hover:text-amber-700 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 transition"
                          title="Tahsilat Al"
                        >
                          <Banknote className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenReturn(visit);
                          }}
                          className="p-1.5 rounded-lg text-rose-600 hover:text-rose-700 bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition"
                          title="İade / Değişim Al"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap" onClick={(e) => e.stopPropagation()}>
                        {visit.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => handleStartVisit(visit)}
                            className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-xs transition active:scale-95 flex items-center gap-1 text-[11px]"
                          >
                            <Play className="w-3 h-3 fill-white" />
                            <span>Ziyaret Başlat</span>
                          </button>
                        )}

                        {isInProgress && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleStartOrder(visit)}
                              className="px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-xs transition active:scale-95 flex items-center gap-1 text-[11px]"
                            >
                              <ShoppingCart className="w-3 h-3" />
                              <span>Sipariş</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleFinishVisit(visit)}
                              className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-xs transition active:scale-95 flex items-center gap-1 text-[11px]"
                            >
                              <Check className="w-3 h-3.5" />
                              <span>Ziyareti Bitir</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancelActiveVisit(visit)}
                              className="px-2 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 font-bold rounded-xl transition active:scale-95 text-[11px]"
                              title="Rotadan çıkar"
                            >
                              Rotadan Çıkar
                            </button>
                          </>
                        )}

                        {(isCompleted || isSkipped) && (
                          <button
                            type="button"
                            onClick={() => handleStartVisit(visit)}
                            className="px-2 py-1 text-slate-400 hover:text-blue-500 text-[11px] underline"
                          >
                            Tekrar Başlat
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {filteredVisits.length > visibleStopLimit && (
                <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleStopLimit((prev) => prev + 50)}
                    className="px-4 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold shadow-xs transition active:scale-95"
                  >
                    Daha Fazla Cari Göster ({visibleStopLimit} / {filteredVisits.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleStopLimit(filteredVisits.length)}
                    className="px-4 py-2.5 rounded-2xl bg-slate-200/80 hover:bg-slate-300/80 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition active:scale-95"
                  >
                    Tümünü Göster ({filteredVisits.length})
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Siparişsiz Ziyaret Sebebi Modalı */}
      {noOrderModalVisit && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 w-full max-w-md rounded-2xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-500 flex items-center justify-center">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                    Siparişsiz Ziyaret Kapatma
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {noOrderModalVisit.customerName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setNoOrderModalVisit(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                Sipariş Alınmama Sebebi Seçiniz:
              </label>

              <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                {(Object.keys(REASON_LABELS) as NoOrderReason[]).map((reasonKey) => (
                  <label
                    key={reasonKey}
                    onClick={() => setSelectedReason(reasonKey)}
                    className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer transition ${
                      selectedReason === reasonKey
                        ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-500 text-blue-900 dark:text-blue-200 font-bold'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <input
                      type="radio"
                      name="noOrderReason"
                      checked={selectedReason === reasonKey}
                      onChange={() => setSelectedReason(reasonKey)}
                      className="text-blue-600 focus:ring-0"
                    />
                    <span>{REASON_LABELS[reasonKey]}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Ek Saha Notu (İsteğe Bağlı):
              </label>
              <textarea
                rows={2}
                placeholder="Örn: Haftaya Salı günü tekrar uğranacak..."
                value={reasonNotes}
                onChange={(e) => setReasonNotes(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNoOrderModalVisit(null)}
                className="flex-1 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-semibold rounded-xl text-xs transition"
              >
                İptal
              </button>
              <button
                type="button"
                onClick={handleSaveNoOrderVisit}
                className="flex-1 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs shadow-md transition"
              >
                Kaydet ve Kapat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ekstre Modalı */}
      {statementCustomer && (
        <CustomerStatementModal
          customer={statementCustomer}
          serverConfig={serverConfig}
          isOpen={!!statementCustomer}
          onClose={() => setStatementCustomer(null)}
          onOpenCollection={(cust) => openCollectionModal(cust)}
        />
      )}
    </div>
  );
};
