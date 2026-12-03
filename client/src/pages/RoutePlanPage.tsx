import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import type {
  VisitRecord,
  Customer,
  NoOrderReason,
  GeoLocationState,
  ErpRouteDefinition,
} from '../types';
import { filterCustomersForPlasiyer } from '../utils/plasiyerScope';
import { apiService } from '../services/apiService';
import { formatFullName, plasiyerAuthService } from '../services/plasiyerAuthService';
import { 
  Navigation, CheckCircle2, Clock, Play, Check, 
  MapPin, Phone, ShoppingCart, Banknote, FileText, AlertTriangle, 
  X, RotateCcw, TrendingUp, Compass, Map as MapIcon, List, 
  Sparkles, ShieldCheck, ShieldAlert, BatteryCharging, RefreshCw,
  Search, Route as RouteIcon, User
} from 'lucide-react';
import { CustomerStatementModal } from '../components/CustomerStatementModal';
import { RouteMap } from '../components/RouteMap';
import { 
  checkGeofence, 
  formatDistance, 
  getNavigationUrl, 
  sortVisitsByProximity, 
  resolveFirmDefaultLocation,
  SIMULATED_LOCATIONS 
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
    companyIssuer,
    salesRep, 
    selectCustomer, 
    setActiveTab, 
    openCollectionModal, 
    openReturnModal,
    openDailyReportModal,
    serverConfig
  } = useApp();

  const isManagerUser = isCompanyManager || userRole === 'admin';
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

  // Eski simüle Pzt-Cmt (erpRouteId olmayan) bekleyen sahte ziyaret kayıtlarını temizle
  useEffect(() => {
    db.visits
      .filter((v) => !v.erpRouteId && v.status === 'pending')
      .delete()
      .catch(() => {});
  }, []);

  // Giriş yapan personele ait ERP12 Rutlarını eşleştir (Yönetici ise tüm personel rutlarını görebilir)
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
        ? normalizePersonText(formatFullName(matchedSelfAccount.firstName, matchedSelfAccount.lastName))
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
      // Yönetici tüm tanımlı ERP12 rutlarını görür; kendi adıyla eşleşen varsa en başa alır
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

  const firmBaseLocation = useMemo(
    () => resolveFirmDefaultLocation(companyIssuer, customers),
    [companyIssuer, customers]
  );
  
  // AŞAMA 9: GPS & Harita State'leri (İstanbul yerine firmanın gerçek il/ilçesinden başlar)
  const [viewMode, setViewMode] = useState<'split' | 'map' | 'list'>('split');
  const [selectedVisitId, setSelectedVisitId] = useState<number | null>(null);
  const [currentLocation, setCurrentLocation] = useState<GeoLocationState>(() => {
    const initial = resolveFirmDefaultLocation(companyIssuer);
    return {
      latitude: initial.latitude,
      longitude: initial.longitude,
      accuracy: 20,
      isSimulated: false,
    };
  });
  const [isGpsLive, setIsGpsLive] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [simulationIndex, setSimulationIndex] = useState<string>('real');
  const [isGpsActive, setIsGpsActive] = useState(true);
  const [isRefreshingLocation, setIsRefreshingLocation] = useState(false);
  const [isOptimizing, setIsOptimizing] = useState(false);

  // Canlı GPS henüz bağlanmadıysa veya HTTP nedeniyle kapalıysa konumu firmanın gerçek şehriyle (örn: Erzurum) eşitle
  useEffect(() => {
    if (!isGpsLive && simulationIndex === 'real') {
      setCurrentLocation({
        latitude: firmBaseLocation.latitude,
        longitude: firmBaseLocation.longitude,
        accuracy: 25,
        isSimulated: false,
      });
    }
  }, [firmBaseLocation.latitude, firmBaseLocation.longitude, isGpsLive, simulationIndex]);

  const formatGeoErrorTR = (err: GeolocationPositionError, fallbackLabel: string): string => {
    const rawMsg = String(err?.message || '');
    if (
      (typeof window !== 'undefined' && !window.isSecureContext) ||
      rawMsg.toLowerCase().includes('only secure origins')
    ) {
      return `HTTP bağlantısında tarayıcı donanım GPS'ine izin vermediği için harita ${fallbackLabel} merkezine odaklandı. Canlı uydu GPS takibi için https://plasiyer.vercel.app adresinden giriş yapabilirsiniz.`;
    }
    if (err.code === 1) {
      return `Cihaz konum izni kapalı olduğu için ${fallbackLabel} merkezi gösteriliyor.`;
    }
    if (err.code === 2) {
      return `Anlık GPS sinyali alınamadı; ${fallbackLabel} merkezi gösteriliyor.`;
    }
    if (err.code === 3) {
      return `GPS yanıt süresi doldu; ${fallbackLabel} merkezi gösteriliyor.`;
    }
    return `GPS sinyali alınamadı; ${fallbackLabel} merkezi gösteriliyor.`;
  };

  // Modallar
  const [statementCustomer, setStatementCustomer] = useState<Customer | null>(null);
  const [noOrderModalVisit, setNoOrderModalVisit] = useState<VisitRecord | null>(null);
  const [selectedReason, setSelectedReason] = useState<NoOrderReason>('stok_yeterli');
  const [reasonNotes, setReasonNotes] = useState('');
  
  // Geofence İhlal Uyarısı Modalı
  const [geofenceWarning, setGeofenceWarning] = useState<{
    visit: VisitRecord;
    distance: number;
    radius: number;
    customerName: string;
  } | null>(null);

  // Gerçek Cihaz GPS Takibi - YALNIZCA UYGULAMA KULLANILIRKEN (Pil Tasarruflu)
  useEffect(() => {
    if (!('geolocation' in navigator) || simulationIndex !== 'real' || !isGpsActive) {
      setIsGpsLive(false);
      return;
    }

    let watchId: number | null = null;

    const startWatching = () => {
      // Ekran kapalıysa veya uygulama arka plandaysa GPS çalıştırma (Pili koru)
      if (document.visibilityState === 'hidden') {
        if (watchId !== null) {
          navigator.geolocation.clearWatch(watchId);
          watchId = null;
          setIsGpsLive(false);
        }
        return;
      }

      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
      }

      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          setIsGpsLive(true);
          setGpsError(null);
          setCurrentLocation({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            timestamp: pos.timestamp,
            isSimulated: false,
          });
        },
        (err) => {
          setIsGpsLive(false);
          setCurrentLocation({
            latitude: firmBaseLocation.latitude,
            longitude: firmBaseLocation.longitude,
            accuracy: 25,
            isSimulated: true,
          });
          setGpsError(formatGeoErrorTR(err, firmBaseLocation.label));
        },
        {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 30000, // 30 saniye önbellek (Aşırı pil tüketimini ve ısınmayı önler)
        }
      );
    };

    const stopWatching = () => {
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
        setIsGpsLive(false);
      }
    };

    startWatching();

    // Kullanıcı ekranı kapattığında veya başka uygulamaya geçtiğinde GPS'i anında kapat
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopWatching();
      } else {
        startWatching();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      stopWatching();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [simulationIndex, isGpsActive]);

  // Tek seferlik anlık konum yenileme (Pil Tasarruflu)
  const handleRefreshLocation = () => {
    if (!('geolocation' in navigator) || simulationIndex !== 'real') return;
    setIsRefreshingLocation(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsGpsLive(true);
        setGpsError(null);
        setCurrentLocation({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: pos.timestamp,
          isSimulated: false,
        });
        setIsRefreshingLocation(false);
      },
      (err) => {
        setGpsError(formatGeoErrorTR(err, firmBaseLocation.label));
        setIsRefreshingLocation(false);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  // Simülasyon Konumu Seçimi
  const handleSelectSimulation = (val: string) => {
    setSimulationIndex(val);
    if (val === 'real') {
      // Cihaz GPS'i
      if ('geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            setCurrentLocation({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
              isSimulated: false,
            });
            setIsGpsLive(true);
          },
          () => {
            setCurrentLocation({
              latitude: firmBaseLocation.latitude,
              longitude: firmBaseLocation.longitude,
              accuracy: 25,
              isSimulated: true,
            });
          }
        );
      }
    } else {
      const idx = parseInt(val, 10);
      const loc = SIMULATED_LOCATIONS[idx];
      if (loc) {
        setCurrentLocation({
          latitude: loc.latitude,
          longitude: loc.longitude,
          accuracy: 5,
          isSimulated: true,
        });
        setIsGpsLive(false);
      }
    }
  };

  // Canlı veriler (Dexie) - ERP12'de personele tanımlı Rut (CARI_ROOT / CARI_ROOT_CARI) durakları
  const rawTodayVisits =
    useLiveQuery(
      () => db.visits.where('visitDate').equals(todayIso).toArray(),
      [todayIso]
    ) || [];

  const customerMap = useMemo(() => {
    const m = new Map<string, Customer>();
    rawCustomers.forEach((c) => m.set(c.id, c));
    customers.forEach((c) => m.set(c.id, c));

    if (activeRoute) {
      for (const stop of activeRoute.stops) {
        const existing = m.get(stop.customerId);
        if (existing) {
          m.set(stop.customerId, {
            ...existing,
            address: stop.address || existing.address,
            phone: stop.phone || existing.phone,
            latitude: stop.latitude ?? existing.latitude,
            longitude: stop.longitude ?? existing.longitude,
          });
        } else {
          m.set(stop.customerId, {
            id: stop.customerId,
            code: stop.customerCode || stop.cardCode,
            name: stop.customerName,
            city: companyIssuer.city || 'Erzurum',
            district: activeRoute.routeName || 'Merkez',
            address: stop.address || '',
            phone: stop.phone || '',
            balance: 0,
            riskLimit: 0,
            salesRepCode: activeRoute.repCode || salesRep.code,
            priceList: 1,
            specialDiscount: 0,
            latitude: stop.latitude,
            longitude: stop.longitude,
          });
        }
      }
    }
    return m;
  }, [rawCustomers, customers, activeRoute, companyIssuer.city, salesRep.code]);

  // Seçili ERP12 Rutunun duraklarını günün yerel ziyaret tablosuyla (Check-in / Check-out korunacak şekilde) eşitle
  useEffect(() => {
    if (!activeRoute) return;
    let cancelled = false;

    const syncRouteStopsToVisits = async () => {
      const existingAll = await db.visits
        .where('visitDate')
        .equals(todayIso)
        .toArray();
      if (cancelled) return;

      const existingForRoute = existingAll.filter(
        (v) => v.erpRouteId === activeRoute.routeId
      );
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

      // ERP12 Rut ekranından silinmiş durakların bekleyen (henüz ziyaret edilmemiş) kayıtlarını temizle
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
    };

    syncRouteStopsToVisits().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeRoute, todayIso, todayDayNum, salesRep.code]);

  const visits = useMemo<VisitRecord[]>(() => {
    if (!activeRoute) return [];
    const persisted = rawTodayVisits
      .filter((v) => v.erpRouteId === activeRoute.routeId)
      .sort((a, b) => (a.routeOrder ?? 999999) - (b.routeOrder ?? 999999));

    if (persisted.length > 0) return persisted;

    // Dexie yazımı tamamlanana kadar ilk milisaniyede boş ekran yanıp sönmesini önle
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

  const filteredVisits = useMemo(() => {
    const q = stopSearchTerm.trim().toLocaleLowerCase('tr-TR');
    if (!q) return visits;
    return visits.filter(
      (v) =>
        v.customerName.toLocaleLowerCase('tr-TR').includes(q) ||
        v.customerCode.toLocaleLowerCase('tr-TR').includes(q) ||
        (v.cardCode || '').toLocaleLowerCase('tr-TR').includes(q) ||
        (v.extraName || '').toLocaleLowerCase('tr-TR').includes(q) ||
        (v.customerAddress || '').toLocaleLowerCase('tr-TR').includes(q)
    );
  }, [visits, stopSearchTerm]);

  // AŞAMA 9: Geofence Kontrollü Ziyaret Başlatma (Check-in)
  const handleCheckIn = async (visit: VisitRecord, bypassGeofence = false) => {
    let targetVisitId = visit.id;
    if (!targetVisitId && visit.erpRouteId) {
      const found = await db.visits
        .where('visitDate')
        .equals(todayIso)
        .filter(
          (v) =>
            v.erpRouteId === visit.erpRouteId &&
            (visit.erpStopId
              ? v.erpStopId === visit.erpStopId
              : v.customerId === visit.customerId)
        )
        .first();
      targetVisitId = found?.id;
    }
    if (!targetVisitId) return;
    const cust = customerMap.get(visit.customerId);
    const radius = cust?.geofenceRadiusMeters || 150;

    let distance = 0;
    let isWithin = true;
    let status: 'inside' | 'outside' | 'unknown' = 'unknown';

    if (cust && cust.latitude && cust.longitude) {
      const gf = checkGeofence(
        currentLocation.latitude,
        currentLocation.longitude,
        cust.latitude,
        cust.longitude,
        radius
      );
      distance = gf.distanceMeters;
      isWithin = gf.isWithin;
      status = gf.status;
    }

    // Eğer müşteri alanının dışındaysa ve henüz onaylanmamışsa uyarı modalı çıkar
    if (!isWithin && !bypassGeofence) {
      setGeofenceWarning({
        visit,
        distance,
        radius,
        customerName: cust?.name || visit.customerName,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    await db.visits.update(targetVisitId, {
      status: 'in_progress',
      checkInTime: nowIso,
      checkInLatitude: currentLocation.latitude,
      checkInLongitude: currentLocation.longitude,
      distanceMeters: distance,
      isWithinGeofence: isWithin,
      geofenceStatus: status,
    });

    setGeofenceWarning(null);
    setSelectedVisitId(targetVisitId);
  };

  // Sipariş Yazma Sayfasına Yönlendir
  const handleStartOrder = (visit: VisitRecord) => {
    const cust = customerMap.get(visit.customerId);
    if (cust) {
      selectCustomer(cust);
      setActiveTab('catalog');
    }
  };

  // Tahsilat Al Modalını Aç
  const handleOpenCollection = (visit: VisitRecord) => {
    const cust = customerMap.get(visit.customerId);
    if (cust) {
      openCollectionModal(cust);
    }
  };

  // İade Al Modalını Aç
  const handleOpenReturn = (visit: VisitRecord) => {
    const cust = customerMap.get(visit.customerId);
    if (cust) {
      openReturnModal(cust);
    }
  };

  // Ziyareti Bitir (Check-out)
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

  // Siparişsiz Ziyareti Kaydet
  const handleSaveNoOrderVisit = async () => {
    if (!noOrderModalVisit?.id) return;
    const nowIso = new Date().toISOString();
    const duration = noOrderModalVisit.checkInTime 
      ? Math.round((new Date(nowIso).getTime() - new Date(noOrderModalVisit.checkInTime).getTime()) / 60000)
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

  // AŞAMA 9: En Yakına Göre Rotayı Akıllı Sırala
  const handleOptimizeRoute = async () => {
    if (visits.length === 0) return;
    setIsOptimizing(true);
    try {
      const sorted = sortVisitsByProximity(
        visits,
        customerMap,
        currentLocation.latitude,
        currentLocation.longitude
      );

      // Veritabanında sıralamayı güncelle
      for (let i = 0; i < sorted.length; i++) {
        if (sorted[i].id) {
          await db.visits.update(sorted[i].id!, { routeOrder: i + 1 });
        }
      }
    } finally {
      setIsOptimizing(false);
    }
  };

  // Rut İstatistikleri
  const totalVisits = visits.length;
  const completedVisits = visits.filter(v => v.status === 'completed' || v.status === 'skipped').length;
  const inProgressVisits = visits.filter(v => v.status === 'in_progress').length;
  const pendingVisits = visits.filter(v => v.status === 'pending').length;

  return (
    <div className="p-3 md:p-6 pb-36 md:pb-12 space-y-4 max-w-7xl mx-auto text-slate-900 dark:text-slate-100 animate-fadeIn w-full">
      {/* Üst Başlık & Plasiyer Rut Özeti */}
      <div className="bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-950 text-white rounded-3xl p-5 shadow-sm border border-blue-800/60 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap justify-between items-center gap-2 text-xs text-blue-200">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-blue-500/20 text-blue-400 flex items-center justify-center font-bold">
              <Compass className="w-4 h-4 animate-spin-slow" />
            </div>
            <div>
              <span className="font-bold text-white text-sm block">GPS & Canlı Saha Rotası</span>
              <span className="text-[10px] text-blue-300">Geofence Konum Doğrulama & Rota İlerlemesi</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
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

        {/* İlerleme ve İstatistikler */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-blue-800/40 text-xs">
          <div>
            <span className="text-[10px] text-blue-300 block">Tamamlanan</span>
            <span className="text-lg font-black text-white">{completedVisits} / {totalVisits}</span>
          </div>
          <div>
            <span className="text-[10px] text-blue-300 block">Kalan Ziyaret</span>
            <span className="text-lg font-black text-amber-400">{pendingVisits + inProgressVisits}</span>
          </div>
          <div>
            <span className="text-[10px] text-blue-300 block">Tamamlanma Oranı</span>
            <span className="text-lg font-black text-emerald-400">
              %{totalVisits > 0 ? Math.round((completedVisits / totalVisits) * 100) : 0}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-blue-300 block">GPS Durumu</span>
            <span className="text-xs font-bold text-white flex items-center gap-1 mt-1">
              <span className={`w-2 h-2 rounded-full ${isGpsLive ? 'bg-emerald-400 animate-ping' : 'bg-amber-400'}`}></span>
              <span>{isGpsLive ? 'Canlı GPS' : 'Simüle Konum'}</span>
            </span>
          </div>
        </div>

        {/* İlerleme Çubuğu */}
        <div className="w-full bg-blue-950/80 rounded-full h-2 overflow-hidden border border-blue-800/40">
          <div 
            className="bg-gradient-to-r from-emerald-400 to-teal-300 h-full rounded-full transition-all duration-500 shadow-sm"
            style={{ width: `${totalVisits > 0 ? (completedVisits / totalVisits) * 100 : 0}%` }}
          />
        </div>
      </div>

      {/* AŞAMA 9: GPS Araç Çubuğu (Simülasyon, Rota Optimizasyonu & Görünüm Seçici) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-xs space-y-2.5 text-xs">
        {/* Satır 1: Konum / Simülasyon Seçici & Pil Tasarrufu */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="flex-1 flex items-center gap-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 rounded-xl px-2.5 py-1.5 min-w-0">
            <MapPin className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <select
              value={simulationIndex}
              onChange={(e) => handleSelectSimulation(e.target.value)}
              className="w-full bg-transparent text-slate-800 dark:text-slate-200 text-xs font-semibold focus:outline-none cursor-pointer truncate"
            >
              <option value="real">📡 Gerçek Cihaz GPS Konumu (Canlı)</option>
              {SIMULATED_LOCATIONS.map((loc, idx) => (
                <option key={idx} value={idx}>
                  🎯 {loc.name}
                </option>
              ))}
            </select>
          </div>

          {/* Pil Koruma Kontrolleri: Yalnızca Uygulamadayken Çalışır */}
          {simulationIndex === 'real' && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setIsGpsActive(!isGpsActive)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl font-bold transition shadow-xs text-[11px] cursor-pointer ${
                  isGpsActive
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/25'
                    : 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 hover:bg-amber-500/25'
                }`}
                title={isGpsActive ? "GPS Canlı Takip Açık (Ekran kapandığında pil korumak için otomatik durur)" : "GPS Duraklatıldı (Açmak için tıklayın)"}
              >
                <BatteryCharging className="w-3.5 h-3.5" />
                <span>{isGpsActive ? 'Canlı GPS (Pil Korumalı)' : 'GPS Duraklatıldı'}</span>
              </button>

              <button
                type="button"
                onClick={handleRefreshLocation}
                disabled={isRefreshingLocation}
                className="p-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl border border-slate-200 dark:border-slate-700 transition shadow-xs active:scale-95 cursor-pointer"
                title="Konumumu Yenile (Tek Seferlik)"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingLocation ? 'animate-spin text-blue-500' : ''}`} />
              </button>
            </div>
          )}
        </div>

        {/* Satır 2: Optimizasyon Butonu & Görünüm Segment Kontrolü */}
        <div className="flex items-center justify-between gap-2">
          {/* Rotayı Optimize Et */}
          <button
            onClick={handleOptimizeRoute}
            disabled={isOptimizing || visits.length === 0}
            className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold py-2 px-3 rounded-xl transition active:scale-95 flex items-center justify-center gap-1.5 shadow-xs truncate"
            title="Mevcut konumunuza en yakın müşteriden başlayarak sıralar"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{isOptimizing ? 'Sıralanıyor...' : 'Rotayı Optimize Et'}</span>
          </button>

          {/* Görünüm Düğmeleri (Bölünmüş / Harita / Liste) */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl shrink-0 border border-slate-200 dark:border-slate-700">
            <button
              onClick={() => setViewMode('split')}
              className={`p-1.5 px-2 rounded-lg transition flex items-center gap-1 text-[11px] font-bold ${
                viewMode === 'split' 
                  ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-white shadow-xs' 
                  : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
              title="Bölünmüş (Harita + Liste)"
            >
              <Compass className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Böl</span>
            </button>
            <button
              onClick={() => setViewMode('map')}
              className={`p-1.5 px-2 rounded-lg transition flex items-center gap-1 text-[11px] font-bold ${
                viewMode === 'map' 
                  ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-white shadow-xs' 
                  : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
              title="Yalnızca Harita"
            >
              <MapIcon className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Harita</span>
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={`p-1.5 px-2 rounded-lg transition flex items-center gap-1 text-[11px] font-bold ${
                viewMode === 'list' 
                  ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-white shadow-xs' 
                  : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
              title="Yalnızca Liste"
            >
              <List className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Liste</span>
            </button>
          </div>
        </div>

        {gpsError && (
          <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-[11px] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
            <span>{gpsError}</span>
          </div>
        )}
      </div>

      {/* ERP12 Tanımlı Rut Seçici (Günler Çubuğu Kaldırıldı -> Doğrudan ERP12 Personel Rutları) */}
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
              title="ERP12 Rut tanımlarını yeniden çek"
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
                  }}
                  className={`shrink-0 px-3.5 py-2 rounded-xl text-left transition border flex items-center gap-2 ${
                    isSelected
                      ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-600/25'
                      : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-extrabold tracking-tight">
                        {r.routeName}
                      </span>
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
                          isSelected
                            ? 'text-blue-100'
                            : 'text-slate-500 dark:text-slate-400'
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

      {/* AŞAMA 9: Canlı İnteraktif Harita Alanı */}
      {viewMode !== 'list' && (
        <div className={`transition-all duration-300 ${viewMode === 'map' ? 'h-[65vh]' : 'h-[360px]'}`}>
          <RouteMap
            visits={visits}
            customerMap={customerMap}
            currentLocation={currentLocation}
            selectedVisitId={selectedVisitId}
            onSelectVisit={(v) => setSelectedVisitId(v.id || null)}
            onCheckIn={(v) => handleCheckIn(v)}
            onStartOrder={(v) => handleStartOrder(v)}
          />
        </div>
      )}

      {/* ERP12 Rut Ziyaret Listesi */}
      {viewMode !== 'map' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 px-1">
            <span className="font-bold uppercase tracking-wider text-[11px]">
              {activeRoute
                ? `${activeRoute.routeName} RUT SIRALAMASI${
                    activeRoute.personelName ? ` • ${activeRoute.personelName}` : ''
                  }`
                : 'ERP12 RUT SIRALAMASI'}
            </span>
            <span>{visits.length} Ziyaret Noktası</span>
          </div>

          {/* Rut İçi Hızlı Cari / Kod / Ek Ad Arama Kutusu */}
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
              <div className="space-y-1">
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                  {isLoadingRoutes
                    ? 'ERP12 Rut tanımları yükleniyor...'
                    : visibleRoutes.length === 0
                    ? 'ERP12 sisteminde bu personele tanımlı bir Rut bulunamadı.'
                    : 'Seçili rutta henüz tanımlı cari bulunmuyor.'}
                </p>
                <p className="text-xs text-slate-400">
                  ERP12 masaüstü uygulamasında <strong>Ayarlar → Araçta Satış → Rut</strong> ekranından personele rut ve cari tanımlandığında burada otomatik görünür.
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadErpRoutes(true)}
                disabled={isLoadingRoutes}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingRoutes ? 'animate-spin' : ''}`} />
                <span>ERP12'den Tekrar Kontrol Et</span>
              </button>
            </div>
          ) : filteredVisits.length === 0 ? (
            <div className="py-10 text-center text-slate-400 bg-white dark:bg-slate-900/50 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                Aramanızla eşleşen rut durağı bulunamadı.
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
              const displayOrder = visit.routeOrder || idx + 1;
              const displayCode = visit.cardCode || visit.customerCode;

              // Geofence ve Mesafe Denetimi
              const geofence = checkGeofence(
                currentLocation.latitude,
                currentLocation.longitude,
                cust?.latitude,
                cust?.longitude,
                cust?.geofenceRadiusMeters || 150
              );

              return (
                <div
                  key={visit.id || visit.erpStopId || `${visit.customerId}-${idx}`}
                  onClick={() => visit.id && setSelectedVisitId(visit.id)}
                  className={`bg-white dark:bg-slate-900 rounded-2xl p-4 border transition-all shadow-xs cursor-pointer ${
                    isInProgress
                      ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-md shadow-blue-500/10'
                      : isCompleted
                        ? 'border-emerald-500/40 bg-emerald-50/20 dark:bg-emerald-950/10'
                        : isSkipped
                          ? 'border-amber-500/40 bg-amber-50/20 dark:bg-amber-950/10'
                          : isSelected
                            ? 'border-indigo-500 ring-2 ring-indigo-500/20'
                            : 'border-slate-200 dark:border-slate-800 hover:border-slate-300'
                  }`}
                >
                  {/* Kart Üst Bilgisi */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {/* Sıra Numarası */}
                      <div className={`w-7 h-7 rounded-lg font-bold text-xs flex items-center justify-center shrink-0 ${
                        isInProgress
                          ? 'bg-blue-600 text-white animate-pulse'
                          : isCompleted
                            ? 'bg-emerald-600 text-white'
                            : isSkipped
                              ? 'bg-amber-600 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                      }`}>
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

                          {/* AŞAMA 9: Canlı Geofence ve Mesafe Rozeti */}
                          {cust?.latitude && cust?.longitude && (
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 border ${
                              geofence.isWithin
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                            }`}>
                              {geofence.isWithin ? (
                                <>
                                  <ShieldCheck className="w-3 h-3 text-emerald-600" />
                                  <span>Konumdasınız ({formatDistance(geofence.distanceMeters)})</span>
                                </>
                              ) : (
                                <>
                                  <MapPin className="w-3 h-3 text-slate-400" />
                                  <span>{formatDistance(geofence.distanceMeters)}</span>
                                </>
                              )}
                            </span>
                          )}

                          {/* Durum Rozeti */}
                          {isInProgress && (
                            <span className="flex items-center gap-1 text-[10px] font-bold text-blue-600 dark:text-blue-400 bg-blue-100 dark:bg-blue-950/70 px-2 py-0.5 rounded-full animate-pulse">
                              <Clock className="w-3 h-3" /> Ziyarette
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

                        <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                          <MapPin className="w-3 h-3 shrink-0 text-slate-400" />
                          <span className="truncate">
                            {visit.customerAddress ||
                              cust?.address ||
                              `${cust?.district || activeRoute?.routeName || 'Merkez'}, ${
                                companyIssuer.city || 'Erzurum'
                              }`}
                          </span>
                        </p>
                      </div>
                    </div>

                    {/* Bakiye Rozeti */}
                    {cust && (
                      <div className="text-right shrink-0">
                        <div className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500">Bakiye</div>
                        <div className={`text-xs font-black ${
                          cust.balance > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'
                        }`}>
                          {cust.balance.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Geofence Denetim Bilgisi (Ziyaret Edilmişse) */}
                  {visit.isWithinGeofence !== undefined && (
                    <div className="mt-2 px-2.5 py-1 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 text-[10px] flex items-center justify-between text-slate-500 dark:text-slate-400">
                      <span>Check-in Denetimi:</span>
                      <span className={`font-bold flex items-center gap-1 ${visit.isWithinGeofence ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                        {visit.isWithinGeofence ? '✓ Geofence Alanında Başlatıldı' : `⚠️ Konum Dışı (${formatDistance(visit.distanceMeters)})`}
                      </span>
                    </div>
                  )}

                  {/* Siparişsiz Sebep Açıklaması Varsa Göster */}
                  {isSkipped && visit.noOrderReason && (
                    <div className="mt-2.5 p-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-300">
                      <span className="font-bold">Ziyaret Notu: </span>
                      <span>{REASON_LABELS[visit.noOrderReason] || visit.noOrderReason}</span>
                      {visit.noOrderNotes && <p className="text-[11px] mt-0.5 text-slate-600 dark:text-slate-400">"{visit.noOrderNotes}"</p>}
                    </div>
                  )}

                  {/* Aksiyon Butonları */}
                  <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                    {/* Sol Hızlı Araçlar */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {cust?.phone && (
                        <a
                          href={`tel:${cust.phone}`}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                          title="Telefonla Ara"
                        >
                          <Phone className="w-3.5 h-3.5" />
                        </a>
                      )}
                      
                      {/* Navigasyon Yol Tarifi Aç */}
                      {cust?.latitude && cust?.longitude && (
                        <a
                          href={getNavigationUrl(cust.latitude, cust.longitude, cust.name, 'google')}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-1.5 rounded-lg text-indigo-600 hover:text-indigo-700 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition flex items-center gap-1 text-[11px] font-bold"
                          title="Google Haritalar ile Yol Tarifi Al"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          <span>Yol Tarifi</span>
                        </a>
                      )}

                      <button
                        onClick={() => cust && setStatementCustomer(cust)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                        title="Cari Ekstre Gör"
                      >
                        <FileText className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleOpenCollection(visit)}
                        className="p-1.5 rounded-lg text-amber-600 hover:text-amber-700 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 transition"
                        title="Tahsilat Al"
                      >
                        <Banknote className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleOpenReturn(visit)}
                        className="p-1.5 rounded-lg text-rose-600 hover:text-rose-700 bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition"
                        title="İade / Değişim Al"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Sağ Durum / Ziyaret Butonları */}
                    <div className="flex items-center gap-1.5">
                      {visit.status === 'pending' && (
                        <button
                          onClick={() => handleCheckIn(visit)}
                          className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-xs transition active:scale-95 flex items-center gap-1 text-[11px]"
                        >
                          <Play className="w-3 h-3 fill-white" />
                          <span>Ziyaret Başlat</span>
                        </button>
                      )}

                      {isInProgress && (
                        <>
                          <button
                            onClick={() => handleStartOrder(visit)}
                            className="px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-xs transition active:scale-95 flex items-center gap-1 text-[11px]"
                          >
                            <ShoppingCart className="w-3 h-3" />
                            <span>Sipariş</span>
                          </button>
                          <button
                            onClick={() => handleFinishVisit(visit)}
                            className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-xs transition active:scale-95 flex items-center gap-1 text-[11px]"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Ziyareti Bitir</span>
                          </button>
                        </>
                      )}

                      {(isCompleted || isSkipped) && (
                        <button
                          onClick={() => handleCheckIn(visit)}
                          className="px-2 py-1 text-slate-400 hover:text-blue-500 text-[11px] underline"
                        >
                          Tekrar Aç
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
                  Daha Fazla Ziyaret Noktası Göster ({visibleStopLimit} / {filteredVisits.length})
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

      {/* AŞAMA 9: Geofence İhlal Uyarı Modalı */}
      {geofenceWarning && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 w-full max-w-sm rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4 text-center">
            <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-8 h-8" />
            </div>

            <div>
              <h3 className="font-extrabold text-base text-slate-900 dark:text-white">
                Konum Dışı Ziyaret Uyarısı!
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                <strong>{geofenceWarning.customerName}</strong> konumundan yaklaşık <strong>{formatDistance(geofenceWarning.distance)}</strong> uzaktasınız. (Belirlenen alan: {geofenceWarning.radius}m)
              </p>
            </div>

            <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-left text-xs text-amber-900 dark:text-amber-200 space-y-1">
              <span className="font-bold block">Saha Denetim Kaydı:</span>
              <p className="text-[11px] text-amber-800 dark:text-amber-300">
                Bu ziyareti yine de başlatabilirsiniz; ancak sistem denetim kayıtlarına <em>"Konum Dışı Check-in"</em> ve anlık GPS koordinatlarınız işlenecektir.
              </p>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setGeofenceWarning(null)}
                className="flex-1 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold rounded-xl text-xs transition"
              >
                Vazgeç
              </button>
              <button
                type="button"
                onClick={() => handleCheckIn(geofenceWarning.visit, true)}
                className="flex-1 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl text-xs shadow-md transition"
              >
                Yine de Başlat
              </button>
            </div>
          </div>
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
                onClick={() => setNoOrderModalVisit(null)}
                className="flex-1 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-semibold rounded-xl text-xs transition"
              >
                İptal
              </button>
              <button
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
