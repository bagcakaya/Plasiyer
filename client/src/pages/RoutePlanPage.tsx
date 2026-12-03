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
  ShieldAlert,
  BatteryCharging,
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
  sortVisitsByProximity,
  resolveActiveRouteLocation,
  resolveCustomerCoordinates,
  geocodeStopAddressOnline,
  getSavedGpsFix,
  saveGpsFixLocal,
  clearSavedGpsFixLocal,
  fetchApproxNetworkLocation,
  requestSatelliteGpsViaHttpsBridge,
  SIMULATED_LOCATIONS,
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
  const [geocodeTick, setGeocodeTick] = useState<number>(0);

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

  // Her müşteri ve seçili rut durağı için gerçek veya il/ilçe/mahalle bazlı koordinatları eksiksiz hazırla
  const { customerMap, exactCoordCustomerIds } = useMemo(() => {
    const m = new Map<string, Customer>();
    const exactIds = new Set<string>();

    rawCustomers.forEach((c) => {
      if (c.latitude && c.longitude) exactIds.add(c.id);
      m.set(c.id, c);
    });
    customers.forEach((c) => {
      if (c.latitude && c.longitude) exactIds.add(c.id);
      m.set(c.id, c);
    });

    if (activeRoute) {
      for (const stop of activeRoute.stops) {
        const existing = m.get(stop.customerId);
        const mergedCity =
          stop.city ||
          (existing?.city && existing.city !== 'Erzurum' ? existing.city : undefined) ||
          undefined;
        const mergedDistrict =
          stop.district ||
          (existing?.district && existing.district !== 'Merkez' ? existing.district : undefined) ||
          undefined;
        const mergedAddress = stop.address || existing?.address || '';
        const directLat = stop.latitude ?? existing?.latitude;
        const directLon = stop.longitude ?? existing?.longitude;

        const resolved = resolveCustomerCoordinates(
          {
            id: stop.customerId,
            code: stop.customerCode || stop.cardCode || existing?.code,
            name: stop.customerName || existing?.name,
            city: mergedCity || existing?.city,
            district: mergedDistrict || existing?.district,
            regionCode: existing?.regionCode,
            address: mergedAddress,
            latitude: directLat,
            longitude: directLon,
          },
          {
            routeName: activeRoute.routeName,
            cardCode: stop.cardCode,
            extraName: stop.extraName,
          }
        );

        if (!resolved.isEstimated) {
          exactIds.add(stop.customerId);
        }

        if (existing) {
          m.set(stop.customerId, {
            ...existing,
            city: mergedCity || resolved.label || existing.city,
            district: mergedDistrict || activeRoute.routeName || existing.district,
            address: mergedAddress,
            phone: stop.phone || existing.phone,
            latitude: resolved.latitude,
            longitude: resolved.longitude,
          });
        } else {
          m.set(stop.customerId, {
            id: stop.customerId,
            code: stop.customerCode || stop.cardCode,
            name: stop.customerName,
            city: mergedCity || resolved.label || activeRoute.routeName || 'Merkez',
            district: mergedDistrict || activeRoute.routeName || 'Merkez',
            address: mergedAddress,
            phone: stop.phone || '',
            balance: 0,
            riskLimit: 0,
            salesRepCode: activeRoute.repCode || salesRep.code,
            priceList: 1,
            specialDiscount: 0,
            latitude: resolved.latitude,
            longitude: resolved.longitude,
          });
        }
      }
    }
    return { customerMap: m, exactCoordCustomerIds: exactIds };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawCustomers, customers, activeRoute, salesRep.code, geocodeTick]);

  // Açık sokak adresi olan rut duraklarını arka planda sessizce gerçek cadde/sokak koordinatına çözümle
  useEffect(() => {
    if (!activeRoute || typeof navigator === 'undefined' || !navigator.onLine) return;
    let cancelled = false;

    const candidates = activeRoute.stops
      .filter((s) => !s.latitude && !s.longitude && s.address && s.address.trim().length >= 8)
      .slice(0, 25);

    if (candidates.length === 0) return;

    (async () => {
      let updatedCount = 0;
      for (const st of candidates) {
        if (cancelled) return;
        const found = await geocodeStopAddressOnline({
          address: st.address,
          district: st.district,
          city: st.city,
          routeName: activeRoute.routeName,
        });
        if (found && !cancelled) {
          updatedCount++;
          if (updatedCount % 3 === 0) {
            setGeocodeTick((t) => t + 1);
          }
        }
        await new Promise((r) => setTimeout(r, 650));
      }
      if (!cancelled && updatedCount > 0) {
        setGeocodeTick((t) => t + 1);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeRoute?.routeId]);

  // Seçili Rutun Gerçek Bölge Merkezi (Örn: KARS seçiliyse Kars Merkez, İZMİR seçiliyse İzmir Merkez!)
  const routeBaseLocation = useMemo(
    () => resolveActiveRouteLocation(activeRoute, customerMap, companyIssuer, customers),
    [activeRoute, customerMap, companyIssuer, customers]
  );

  // GPS & Harita State'leri
  const [viewMode, setViewMode] = useState<'split' | 'map' | 'list'>('split');
  const [selectedVisitId, setSelectedVisitId] = useState<number | null>(null);
  const [hasCustomUserFix, setHasCustomUserFix] = useState<boolean>(() => Boolean(getSavedGpsFix()));
  const [locationLabel, setLocationLabel] = useState<string | null>(() => {
    const saved = getSavedGpsFix();
    return saved?.label || null;
  });
  const [currentLocation, setCurrentLocation] = useState<GeoLocationState>(() => {
    const saved = getSavedGpsFix();
    if (saved) {
      return {
        latitude: saved.latitude,
        longitude: saved.longitude,
        accuracy: saved.accuracy,
        timestamp: saved.timestamp,
        isSimulated: false,
      };
    }
    const initial = resolveActiveRouteLocation(null, undefined, companyIssuer, customers);
    return {
      latitude: initial.latitude,
      longitude: initial.longitude,
      accuracy: 25,
      isSimulated: true,
    };
  });
  const [isGpsLive, setIsGpsLive] = useState<boolean>(() => {
    const saved = getSavedGpsFix();
    return Boolean(saved && (saved.source === 'gps' || saved.source === 'bridge'));
  });
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [optimizeNotice, setOptimizeNotice] = useState<string | null>(null);
  const [simulationIndex, setSimulationIndex] = useState<string>('real');
  const [isGpsActive, setIsGpsActive] = useState(true);
  const [isRefreshingLocation, setIsRefreshingLocation] = useState(false);
  const [isBridgeLoading, setIsBridgeLoading] = useState(false);
  const [isPickLocationMode, setIsPickLocationMode] = useState(false);
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [mapFitCounter, setMapFitCounter] = useState(0);

  // konum-al.html tam sayfa yönlendirmesinden dönüldüyse (?gps_lat=...&gps_lon=...) koordinatı yakala ve URL'yi temizle
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const qLat = Number(params.get('gps_lat'));
    const qLon = Number(params.get('gps_lon'));
    const qAcc = Number(params.get('gps_acc') || 15);
    if (params.has('gps_lat') && Number.isFinite(qLat) && Number.isFinite(qLon)) {
      saveGpsFixLocal({
        latitude: qLat,
        longitude: qLon,
        accuracy: qAcc,
        timestamp: Date.now(),
        source: 'bridge',
        label: 'Canlı Uydu GPS',
      });
      setCurrentLocation({
        latitude: qLat,
        longitude: qLon,
        accuracy: qAcc,
        timestamp: Date.now(),
        isSimulated: false,
      });
      setIsGpsLive(true);
      setHasCustomUserFix(true);
      setLocationLabel('Canlı Uydu GPS');
      setGpsError(null);

      params.delete('gps_lat');
      params.delete('gps_lon');
      params.delete('gps_acc');
      const nextQs = params.toString();
      const cleanUrl = `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
    }
  }, []);

  // Canlı GPS veya manuel seçim yoksa seçili rutun gerçek şehrine (örn: KARS) odaklan — yanlışlıkla Erzurum'da kalma!
  useEffect(() => {
    if (!isGpsLive && !hasCustomUserFix && simulationIndex === 'real') {
      setCurrentLocation({
        latitude: routeBaseLocation.latitude,
        longitude: routeBaseLocation.longitude,
        accuracy: 30,
        isSimulated: true,
      });
      setLocationLabel(routeBaseLocation.label);
    }
  }, [
    routeBaseLocation.latitude,
    routeBaseLocation.longitude,
    routeBaseLocation.label,
    isGpsLive,
    hasCustomUserFix,
    simulationIndex,
  ]);

  // HTTP sunucuda hiç rut seçili değilse yaklaşık ağ/IP konumunu yedek olarak kontrol et
  useEffect(() => {
    if (!isHttpInsecureOrigin || activeRoute || hasCustomUserFix || isGpsLive) return;
    let cancelled = false;
    fetchApproxNetworkLocation().then((approx) => {
      if (cancelled || !approx) return;
      setCurrentLocation({
        latitude: approx.latitude,
        longitude: approx.longitude,
        accuracy: 250,
        isSimulated: true,
      });
      if (approx.city) setLocationLabel(`${approx.city} (Ağ Konumu)`);
    });
    return () => {
      cancelled = true;
    };
  }, [isHttpInsecureOrigin, activeRoute, hasCustomUserFix, isGpsLive]);

  const formatGeoErrorTR = (err: GeolocationPositionError, fallbackLabel: string): string => {
    if (err.code === 1) {
      return `Cihaz konum izni kapalı olduğu için harita ${fallbackLabel} bölgesine odaklandı.`;
    }
    if (err.code === 2) {
      return `Anlık GPS sinyali alınamadı; ${fallbackLabel} bölgesi gösteriliyor.`;
    }
    if (err.code === 3) {
      return `GPS yanıt süresi doldu; ${fallbackLabel} bölgesi gösteriliyor.`;
    }
    return `GPS sinyali alınamadı; ${fallbackLabel} bölgesi gösteriliyor.`;
  };

  // Modallar
  const [statementCustomer, setStatementCustomer] = useState<Customer | null>(null);
  const [noOrderModalVisit, setNoOrderModalVisit] = useState<VisitRecord | null>(null);
  const [selectedReason, setSelectedReason] = useState<NoOrderReason>('stok_yeterli');
  const [reasonNotes, setReasonNotes] = useState('');

  const [geofenceWarning, setGeofenceWarning] = useState<{
    visit: VisitRecord;
    distance: number;
    radius: number;
    customerName: string;
  } | null>(null);

  // Gerçek Cihaz GPS Takibi (Yalnızca HTTPS veya localhost güvenli bağlamında doğrudan çalışır; HTTP'de hata basmak yerine HTTPS GPS Köprüsü kullanılır)
  useEffect(() => {
    if (
      isHttpInsecureOrigin ||
      !('geolocation' in navigator) ||
      simulationIndex !== 'real' ||
      !isGpsActive
    ) {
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
          setIsGpsLive(true);
          setHasCustomUserFix(true);
          setLocationLabel('Canlı Cihaz GPS');
          setGpsError(null);
          const fix = {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            timestamp: pos.timestamp,
          };
          setCurrentLocation({
            ...fix,
            isSimulated: false,
          });
          saveGpsFixLocal({
            ...fix,
            source: 'gps',
            label: 'Canlı Cihaz GPS',
          });
        },
        (err) => {
          if (!hasCustomUserFix) {
            setIsGpsLive(false);
            setCurrentLocation({
              latitude: routeBaseLocation.latitude,
              longitude: routeBaseLocation.longitude,
              accuracy: 30,
              isSimulated: true,
            });
            setGpsError(formatGeoErrorTR(err, routeBaseLocation.label));
          }
        },
        {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 30000,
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHttpInsecureOrigin, simulationIndex, isGpsActive, routeBaseLocation.latitude, routeBaseLocation.longitude]);

  // HTTP Sunucuda Tek Tıkla Canlı Uydu GPS Köprüsünü Çalıştır
  const handleAcquireSatelliteBridgeGps = () => {
    setIsBridgeLoading(true);
    setGpsError(null);
    requestSatelliteGpsViaHttpsBridge(
      (fix) => {
        setIsBridgeLoading(false);
        setIsGpsLive(true);
        setHasCustomUserFix(true);
        setSimulationIndex('real');
        setLocationLabel('Canlı Uydu GPS');
        setCurrentLocation({
          latitude: fix.latitude,
          longitude: fix.longitude,
          accuracy: fix.accuracy,
          timestamp: fix.timestamp,
          isSimulated: false,
        });
        setMapFitCounter((c) => c + 1);
      },
      (errMsg) => {
        setIsBridgeLoading(false);
        setGpsError(errMsg);
      }
    );
  };

  // Haritaya dokunarak manuel başlangıç konumu seçme
  const handlePickLocationOnMap = (lat: number, lon: number) => {
    setIsPickLocationMode(false);
    setHasCustomUserFix(true);
    setIsGpsLive(false);
    setSimulationIndex('real');
    setLocationLabel('Haritadan Seçilen Konum');
    setGpsError(null);
    setCurrentLocation({
      latitude: lat,
      longitude: lon,
      accuracy: 10,
      timestamp: Date.now(),
      isSimulated: false,
    });
    saveGpsFixLocal({
      latitude: lat,
      longitude: lon,
      accuracy: 10,
      timestamp: Date.now(),
      source: 'manual',
      label: 'Haritadan Seçilen Konum',
    });
  };

  // Tek seferlik anlık konum yenileme
  const handleRefreshLocation = () => {
    if (isHttpInsecureOrigin) {
      handleAcquireSatelliteBridgeGps();
      return;
    }
    if (!('geolocation' in navigator) || simulationIndex !== 'real') return;
    setIsRefreshingLocation(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsGpsLive(true);
        setHasCustomUserFix(true);
        setLocationLabel('Canlı Cihaz GPS');
        setGpsError(null);
        setCurrentLocation({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: pos.timestamp,
          isSimulated: false,
        });
        saveGpsFixLocal({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: pos.timestamp,
          source: 'gps',
          label: 'Canlı Cihaz GPS',
        });
        setIsRefreshingLocation(false);
      },
      (err) => {
        setGpsError(formatGeoErrorTR(err, routeBaseLocation.label));
        setIsRefreshingLocation(false);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  // Simülasyon / Bölge Konumu Seçimi
  const handleSelectSimulation = (val: string) => {
    setSimulationIndex(val);
    if (val === 'real') {
      clearSavedGpsFixLocal();
      setHasCustomUserFix(false);
      if (!isHttpInsecureOrigin && 'geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            setCurrentLocation({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
              isSimulated: false,
            });
            setIsGpsLive(true);
            setHasCustomUserFix(true);
            setLocationLabel('Canlı Cihaz GPS');
          },
          () => {
            setCurrentLocation({
              latitude: routeBaseLocation.latitude,
              longitude: routeBaseLocation.longitude,
              accuracy: 25,
              isSimulated: true,
            });
            setLocationLabel(routeBaseLocation.label);
          }
        );
      } else {
        setCurrentLocation({
          latitude: routeBaseLocation.latitude,
          longitude: routeBaseLocation.longitude,
          accuracy: 25,
          isSimulated: true,
        });
        setIsGpsLive(false);
        setLocationLabel(routeBaseLocation.label);
      }
    } else if (val === 'route_center') {
      clearSavedGpsFixLocal();
      setHasCustomUserFix(false);
      setIsGpsLive(false);
      setLocationLabel(routeBaseLocation.label);
      setCurrentLocation({
        latitude: routeBaseLocation.latitude,
        longitude: routeBaseLocation.longitude,
        accuracy: 20,
        isSimulated: true,
      });
      setMapFitCounter((c) => c + 1);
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
        setLocationLabel(loc.name);
        setMapFitCounter((c) => c + 1);
      }
    }
  };

  // Canlı veriler (Dexie) - ERP12'de personele tanımlı Rut (CARI_ROOT / CARI_ROOT_CARI) durakları
  const rawTodayVisits =
    useLiveQuery(
      () => db.visits.where('visitDate').equals(todayIso).toArray(),
      [todayIso]
    ) || [];

  // Seçili ERP12 Rutunun duraklarını günün yerel ziyaret tablosuyla eşitle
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

  // Geofence Kontrollü Ziyaret Başlatma (Check-in)
  const handleCheckIn = async (visit: VisitRecord, bypassGeofence = false) => {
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
    const radius = cust?.geofenceRadiusMeters || 150;
    const hasExactCustCoords = exactCoordCustomerIds.has(visit.customerId);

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
      // Yalnızca gerçek GPS açıkken ve müşterinin kesin koordinatı varken konum dışı uyarısı göster
      if (isGpsLive && hasExactCustCoords) {
        isWithin = gf.isWithin;
        status = gf.status;
      }
    }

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

  // En Yakına Göre Rotayı Akıllı Sırala (HTTP & HTTPS her ortamda tek atomik işlemle çalışır!)
  const handleOptimizeRoute = async () => {
    if (!activeRoute || visits.length === 0) return;
    setIsOptimizing(true);
    setOptimizeNotice(null);
    try {
      const syncedRows = await ensureRouteVisitsSynced();
      const targetVisits = syncedRows.length > 0 ? syncedRows : visits;

      const { sorted, totalDistanceMeters } = sortVisitsByProximity(
        targetVisits,
        customerMap,
        currentLocation.latitude,
        currentLocation.longitude,
        activeRoute.routeName
      );

      await db.transaction('rw', db.visits, async () => {
        for (let i = 0; i < sorted.length; i++) {
          if (sorted[i].id) {
            await db.visits.update(sorted[i].id!, { routeOrder: i + 1 });
          }
        }
      });

      setStopSearchTerm('');
      setSelectedVisitId(sorted[0]?.id || null);
      setMapFitCounter((c) => c + 1);
      setOptimizeNotice(
        `✓ ${sorted.length} durak başlangıç konumunuza (${
          locationLabel || routeBaseLocation.label
        }) göre en yakından uzağa sıralandı • Tahmini mesafe: ${formatDistance(
          totalDistanceMeters
        )}`
      );
    } finally {
      setIsOptimizing(false);
    }
  };

  // ERP12'deki orijinal Sıra No dizilimine geri döndür
  const handleResetToErpOrder = async () => {
    if (!activeRoute) return;
    const syncedRows = await ensureRouteVisitsSynced();
    const orderByStopId = new Map<string, number>();
    activeRoute.stops.forEach((st, idx) => {
      orderByStopId.set(st.stopId || st.customerId, idx + 1);
    });

    await db.transaction('rw', db.visits, async () => {
      for (const row of syncedRows) {
        if (row.id) {
          const origOrder = orderByStopId.get(row.erpStopId || row.customerId) || 9999;
          await db.visits.update(row.id, { routeOrder: origOrder });
        }
      }
    });
    setOptimizeNotice(null);
    setSelectedVisitId(null);
    setMapFitCounter((c) => c + 1);
  };

  // Rut İstatistikleri
  const totalVisits = visits.length;
  const completedVisits = visits.filter(
    (v) => v.status === 'completed' || v.status === 'skipped'
  ).length;
  const inProgressVisits = visits.filter((v) => v.status === 'in_progress').length;
  const pendingVisits = visits.filter((v) => v.status === 'pending').length;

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
              <span className="font-bold text-white text-sm block">GPS &amp; Canlı Saha Rotası</span>
              <span className="text-[10px] text-blue-300">
                Başlangıç: {locationLabel || routeBaseLocation.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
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
            <span className="text-lg font-black text-white">
              {completedVisits} / {totalVisits}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-blue-300 block">Kalan Ziyaret</span>
            <span className="text-lg font-black text-amber-400">
              {pendingVisits + inProgressVisits}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-blue-300 block">Tamamlanma Oranı</span>
            <span className="text-lg font-black text-emerald-400">
              %{totalVisits > 0 ? Math.round((completedVisits / totalVisits) * 100) : 0}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-blue-300 block">Konum Kaynağı</span>
            <span className="text-xs font-bold text-white flex items-center gap-1 mt-1 truncate">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isGpsLive
                    ? 'bg-emerald-400 animate-ping'
                    : hasCustomUserFix
                    ? 'bg-sky-400'
                    : 'bg-amber-400'
                }`}
              ></span>
              <span className="truncate">
                {isGpsLive
                  ? 'Canlı Uydu GPS'
                  : hasCustomUserFix
                  ? 'Seçili Konum'
                  : `${activeRoute?.routeName || 'Rut'} Merkezi`}
              </span>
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

      {/* GPS & Rota Optimizasyon Araç Çubuğu */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-xs space-y-2.5 text-xs">
        {/* Satır 1: Konum Seçici & Canlı Uydu GPS / Haritadan Seç */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="flex-1 flex items-center gap-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 rounded-xl px-2.5 py-1.5 min-w-0">
            <MapPin className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <select
              value={simulationIndex}
              onChange={(e) => handleSelectSimulation(e.target.value)}
              className="w-full bg-transparent text-slate-800 dark:text-slate-200 text-xs font-semibold focus:outline-none cursor-pointer truncate"
            >
              <option value="real">
                📡 {isGpsLive ? 'Canlı Uydu GPS Konumum' : `Otomatik Konum (${locationLabel || routeBaseLocation.label})`}
              </option>
              {activeRoute && (
                <option value="route_center">
                  🧭 Seçili Rut Merkezi ({routeBaseLocation.label})
                </option>
              )}
              {SIMULATED_LOCATIONS.map((loc, idx) => (
                <option key={idx} value={idx}>
                  🎯 {loc.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {isHttpInsecureOrigin ? (
              <button
                type="button"
                onClick={handleAcquireSatelliteBridgeGps}
                disabled={isBridgeLoading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-extrabold transition shadow-xs text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white active:scale-95"
                title="Cihazınızın gerçek uydu GPS konumunu güvenli bağlantı üzerinden tek tıkla alır"
              >
                <LocateFixed className={`w-3.5 h-3.5 shrink-0 ${isBridgeLoading ? 'animate-spin' : ''}`} />
                <span>{isBridgeLoading ? 'GPS Alınıyor...' : 'Canlı Uydu GPS Al'}</span>
              </button>
            ) : (
              simulationIndex === 'real' && (
                <>
                  <button
                    type="button"
                    onClick={() => setIsGpsActive(!isGpsActive)}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl font-bold transition shadow-xs text-[11px] cursor-pointer ${
                      isGpsActive
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/25'
                        : 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 hover:bg-amber-500/25'
                    }`}
                  >
                    <BatteryCharging className="w-3.5 h-3.5" />
                    <span>{isGpsActive ? 'Canlı GPS Açık' : 'GPS Duraklatıldı'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRefreshLocation}
                    disabled={isRefreshingLocation}
                    className="p-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl border border-slate-200 dark:border-slate-700 transition shadow-xs active:scale-95 cursor-pointer"
                    title="Konumumu Yenile"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isRefreshingLocation ? 'animate-spin text-blue-500' : ''}`}
                    />
                  </button>
                </>
              )
            )}

            <button
              type="button"
              onClick={() => {
                if (viewMode === 'list') setViewMode('split');
                setIsPickLocationMode((prev) => !prev);
              }}
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-bold transition border text-[11px] active:scale-95 ${
                isPickLocationMode
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
              }`}
              title="Harita üzerine dokunarak başlangıç noktanızı elle belirleyin"
            >
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span>{isPickLocationMode ? 'Haritaya Dokunun...' : 'Haritadan Seç'}</span>
            </button>
          </div>
        </div>

        {/* Satır 2: Optimizasyon Butonu & Görünüm Seçici */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-1 min-w-[200px]">
            <button
              type="button"
              onClick={handleOptimizeRoute}
              disabled={isOptimizing || visits.length === 0}
              className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-extrabold py-2 px-3 rounded-xl transition active:scale-95 flex items-center justify-center gap-1.5 shadow-xs min-w-0"
              title="Başlangıç konumunuza en yakın müşteriden başlayarak tüm rutu sıralar"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {isOptimizing ? 'Rota Sıralanıyor...' : 'Rotayı Optimize Et'}
              </span>
            </button>

            {optimizeNotice && (
              <button
                type="button"
                onClick={handleResetToErpOrder}
                className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-[11px] flex items-center gap-1 shrink-0 border border-slate-200 dark:border-slate-700 transition active:scale-95"
                title="ERP12'deki orijinal sıra numarasına geri dön"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>ERP12 Sırası</span>
              </button>
            )}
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

        {/* Optimizasyon Başarı Bildirimi */}
        {optimizeNotice && (
          <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-300 text-[11px] font-bold flex items-center justify-between gap-2 animate-fadeIn">
            <span>{optimizeNotice}</span>
            <button
              type="button"
              onClick={() => setOptimizeNotice(null)}
              className="text-emerald-700 dark:text-emerald-300 hover:opacity-75 p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* HTTP Sunucu Bilgilendirmesi (Yalnızca henüz canlı GPS alınmamışsa kibar yardımcı çubuk) */}
        {isHttpInsecureOrigin && !isGpsLive && !hasCustomUserFix && (
          <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-blue-900 dark:text-blue-200 text-[11px] flex flex-wrap items-center justify-between gap-2">
            <span>
              Harita seçili rut bölgenize (<strong>{routeBaseLocation.label}</strong>) odaklandı. Bulunduğunuz sokağa göre sıralamak için <strong>Canlı Uydu GPS Al</strong> veya <strong>Haritadan Seç</strong> butonunu kullanabilirsiniz.
            </span>
          </div>
        )}

        {gpsError && (
          <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-[11px] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
            <span>{gpsError}</span>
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
                    setOptimizeNotice(null);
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

      {/* Canlı İnteraktif Harita Alanı */}
      {viewMode !== 'list' && (
        <div className={`transition-all duration-300 ${viewMode === 'map' ? 'h-[65vh]' : 'h-[380px]'}`}>
          <RouteMap
            visits={visits}
            customerMap={customerMap}
            currentLocation={currentLocation}
            selectedVisitId={selectedVisitId}
            routeKey={`${activeRoute?.routeId || 'none'}-${mapFitCounter}`}
            isPickLocationMode={isPickLocationMode}
            onPickLocation={handlePickLocationOnMap}
            onTogglePickLocationMode={() => setIsPickLocationMode((prev) => !prev)}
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

                const geofence = checkGeofence(
                  currentLocation.latitude,
                  currentLocation.longitude,
                  cust?.latitude,
                  cust?.longitude,
                  cust?.geofenceRadiusMeters || 150
                );

                const navHref =
                  cust?.address && cust.address.trim().length >= 8
                    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
                        [cust.address, cust.district, cust.city].filter(Boolean).join(', ')
                      )}&travelmode=driving`
                    : cust?.latitude && cust?.longitude
                    ? getNavigationUrl(cust.latitude, cust.longitude, cust.name, 'google')
                    : undefined;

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
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div
                          className={`w-7 h-7 rounded-lg font-bold text-xs flex items-center justify-center shrink-0 ${
                            isInProgress
                              ? 'bg-blue-600 text-white animate-pulse'
                              : isCompleted
                              ? 'bg-emerald-600 text-white'
                              : isSkipped
                              ? 'bg-amber-600 text-white'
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

                            {cust?.latitude && cust?.longitude && (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 border ${
                                  geofence.isWithin && isGpsLive
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {geofence.isWithin && isGpsLive ? (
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
                                [cust?.district, cust?.city || activeRoute?.routeName]
                                  .filter(Boolean)
                                  .join(' / ')}
                            </span>
                          </p>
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

                    {visit.isWithinGeofence !== undefined && (
                      <div className="mt-2 px-2.5 py-1 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 text-[10px] flex items-center justify-between text-slate-500 dark:text-slate-400">
                        <span>Check-in Denetimi:</span>
                        <span
                          className={`font-bold flex items-center gap-1 ${
                            visit.isWithinGeofence
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {visit.isWithinGeofence
                            ? '✓ Geofence Alanında Başlatıldı'
                            : `⚠️ Konum Dışı (${formatDistance(visit.distanceMeters)})`}
                        </span>
                      </div>
                    )}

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

                      <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        {visit.status === 'pending' && (
                          <button
                            type="button"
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
                              <Check className="w-3.5 h-3.5" />
                              <span>Ziyareti Bitir</span>
                            </button>
                          </>
                        )}

                        {(isCompleted || isSkipped) && (
                          <button
                            type="button"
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

      {/* Geofence İhlal Uyarı Modalı */}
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
                <strong>{geofenceWarning.customerName}</strong> konumundan yaklaşık{' '}
                <strong>{formatDistance(geofenceWarning.distance)}</strong> uzaktasınız. (Belirlenen
                alan: {geofenceWarning.radius}m)
              </p>
            </div>

            <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-left text-xs text-amber-900 dark:text-amber-200 space-y-1">
              <span className="font-bold block">Saha Denetim Kaydı:</span>
              <p className="text-[11px] text-amber-800 dark:text-amber-300">
                Bu ziyareti yine de başlatabilirsiniz; ancak sistem denetim kayıtlarına{' '}
                <em>"Konum Dışı Check-in"</em> ve anlık GPS koordinatlarınız işlenecektir.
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
