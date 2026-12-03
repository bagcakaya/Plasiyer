import type { VisitRecord, Customer, NavigationApp } from '../types';

const GEOCODE_CACHE_KEY = 'plasiyer_geocode_cache_v2';
const SAVED_GPS_FIX_KEY = 'plasiyer_exact_gps_fix_v3';
const SENSOR_BRIDGE_BASE = 'https://plasiyer.vercel.app';

export interface SavedGpsFix {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
}

export interface DrivingRouteResult {
  coordinates: Array<[number, number]>; // [lat, lon]
  distanceMeters: number;
  durationSeconds: number;
}

/**
 * İki GPS koordinatı arasındaki kuş uçuşu mesafeyi Haversine formülü ile metre cinsinden hesaplar.
 */
export function calculateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371e3;
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
}

export function formatDistance(meters?: number | null): string {
  if (meters === undefined || meters === null || isNaN(meters)) {
    return 'Bilinmiyor';
  }
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDurationMinutes(seconds?: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} dk`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs} sa ${rem} dk` : `${hrs} sa`;
}

export function checkGeofence(
  currentLat: number,
  currentLon: number,
  targetLat?: number,
  targetLon?: number,
  radiusMeters: number = 150
): {
  isWithin: boolean;
  distanceMeters: number;
  status: 'inside' | 'outside' | 'unknown';
} {
  if (!targetLat || !targetLon) {
    return { isWithin: true, distanceMeters: 0, status: 'unknown' };
  }

  const distance = calculateDistanceMeters(currentLat, currentLon, targetLat, targetLon);
  const isWithin = distance <= radiusMeters;

  return {
    isWithin,
    distanceMeters: distance,
    status: isWithin ? 'inside' : 'outside',
  };
}

export function getNavigationUrl(
  lat: number,
  lon: number,
  label: string,
  app: NavigationApp = 'google'
): string {
  const encodedLabel = encodeURIComponent(label);
  switch (app) {
    case 'google':
      return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=driving`;
    case 'apple':
      return `https://maps.apple.com/?daddr=${lat},${lon}&q=${encodedLabel}&dirflg=d`;
    case 'yandex':
      return `https://yandex.com.tr/harita/?rtext=~${lat}%2C${lon}&rtt=auto`;
  }
}

/**
 * Türkiye 81 İl ve İlçe Merkez Koordinatları (Sadece İl ve İlçe alanları için kullanılır;
 * "İstanbul Kapı Cad." gibi sokak isimlerinin yanlış şehre sıçramaması için ham sokak metninde il aranmaz!)
 */
const TURKEY_CITY_DISTRICT_COORDS: Record<string, [number, number]> = {
  // KARS & İLÇELERİ
  KARS: [40.6013, 43.0975],
  SARIKAMIS: [40.3381, 42.5731],
  KAGIZMAN: [40.1558, 43.1336],
  ARPACAY: [40.8447, 43.3278],
  DIGOR: [40.3756, 43.4128],
  SELIM: [40.4569, 42.7828],
  SUSUZ: [40.7819, 43.1319],
  AKYAKA: [40.7408, 43.6214],

  // ERZURUM & İLÇELERİ
  ERZURUM: [39.9055, 41.2658],
  YAKUTIYE: [39.9055, 41.2658],
  PALANDOKEN: [39.8828, 41.2722],
  AZIZIYE: [39.9472, 41.1086],
  ILICA: [39.9472, 41.1086],
  OLTU: [40.5404, 41.9963],
  OLUR: [40.8217, 42.1306],
  ISPIR: [40.4851, 40.9992],
  UZUNDERE: [40.5339, 41.5472],
  TORTUM: [40.2936, 41.5458],
  NARMAN: [40.3444, 41.8658],
  SENKAYA: [40.5656, 42.3486],
  HORASAN: [40.0408, 42.1728],
  PASINLER: [39.9797, 41.6744],
  KOPRUKOY: [39.9744, 41.8692],
  HINIS: [39.3589, 41.6961],
  TEKMAN: [39.6419, 41.5089],
  KARAYAZI: [39.6992, 42.1489],
  KARACOBAN: [39.3458, 42.0969],
  CAT: [39.6106, 40.9778],
  ASKALE: [39.9208, 40.6950],
  PAZARYOLU: [40.4142, 40.7719],

  // ÇEVRE İLLER & İLÇELER
  ARDAHAN: [41.1105, 42.7022],
  GOLE: [40.7994, 42.6039],
  CILDIR: [41.1264, 43.1369],
  HANAK: [41.2336, 42.8453],
  POSOF: [41.5117, 42.7294],
  DAMAL: [41.3414, 42.8431],
  IGDIR: [39.9237, 44.0450],
  TUZLUCA: [40.0419, 43.6594],
  ARALIK: [39.8731, 44.5183],
  KARAKOYUNLU: [39.9722, 44.1819],
  AGRI: [39.7191, 43.0503],
  DOGUBAYAZIT: [39.5469, 44.0842],
  PATNOS: [39.2189, 42.8556],
  DIYADIN: [39.5406, 43.6714],
  ELESKIRT: [39.7989, 42.6775],
  TUTAK: [39.5397, 42.7717],
  TASLICAY: [39.6350, 43.3792],
  ARTVIN: [41.1828, 41.8183],
  HOPA: [41.3906, 41.4375],
  ARHAVI: [41.3522, 41.3056],
  BORCKA: [41.3611, 41.6656],
  SAVSAT: [41.2464, 42.3611],
  YUSUFELI: [40.8203, 41.5450],
  ERZINCAN: [39.7500, 39.5000],
  TERCAN: [39.7783, 40.3869],
  UZUMLU: [39.7081, 39.7011],
  CAYIRLI: [39.8053, 40.0369],
  REFAHIYE: [39.9008, 38.7667],
  BAYBURT: [40.2552, 40.2249],
  GUMUSHANE: [40.4603, 39.4814],
  TRABZON: [41.0027, 39.7168],
  RIZE: [41.0201, 40.5234],
  BINGOL: [38.8854, 40.4966],
  MUS: [38.7432, 41.5065],
  VAN: [38.4942, 43.3800],
  BITLIS: [38.4006, 42.1095],
  ELAZIG: [38.6810, 39.2264],
  MALATYA: [38.3552, 38.3095],
  TUNCELI: [39.1079, 39.5401],
  SIVAS: [39.7477, 37.0179],

  // DİĞER İLLER
  ADANA: [37.0000, 35.3213],
  ADIYAMAN: [37.7648, 38.2786],
  AFYONKARAHISAR: [38.7507, 30.5567],
  AFYON: [38.7507, 30.5567],
  AKSARAY: [38.3687, 34.0370],
  AMASYA: [40.6499, 35.8353],
  ANKARA: [39.9334, 32.8597],
  ANTALYA: [36.8969, 30.7133],
  AYDIN: [37.8560, 27.8416],
  BALIKESIR: [39.6484, 27.8826],
  BARTIN: [41.6344, 32.3375],
  BATMAN: [37.8812, 41.1351],
  BILECIK: [40.1451, 29.9799],
  BOLU: [40.7392, 31.6089],
  BURDUR: [37.7203, 30.2908],
  BURSA: [40.1885, 29.0610],
  CANAKKALE: [40.1553, 26.4142],
  CANKIRI: [40.6013, 33.6134],
  CORUM: [40.5506, 34.9556],
  DENIZLI: [37.7765, 29.0864],
  DIYARBAKIR: [37.9144, 40.2306],
  DUZCE: [40.8438, 31.1565],
  EDIRNE: [41.6818, 26.5623],
  ESKISEHIR: [39.7767, 30.5206],
  GAZIANTEP: [37.0662, 37.3833],
  GIRESUN: [40.9128, 38.3895],
  HAKKARI: [37.5833, 43.7333],
  HATAY: [36.4018, 36.3498],
  ISPARTA: [37.7648, 30.5566],
  ISTANBUL: [41.0082, 28.9784],
  IZMIR: [38.4237, 27.1428],
  KAHRAMANMARAS: [37.5858, 36.9371],
  KARABUK: [41.2061, 32.6204],
  KARAMAN: [37.1759, 33.2287],
  KASTAMONU: [41.3887, 33.7827],
  KAYSERI: [38.7312, 35.4787],
  KIRIKKALE: [39.8468, 33.5153],
  KIRKLARELI: [41.7333, 27.2167],
  KIRSEHIR: [39.1425, 34.1709],
  KILIS: [36.7184, 37.1212],
  KOCAELI: [40.8533, 29.8815],
  KONYA: [37.8746, 32.4932],
  KUTAHYA: [39.4167, 29.9833],
  MANISA: [38.6191, 27.4289],
  MARDIN: [37.3212, 40.7245],
  MERSIN: [36.8121, 34.6415],
  MUGLA: [37.2153, 28.3636],
  NEVSEHIR: [38.6939, 34.6857],
  NIGDE: [37.9667, 34.6833],
  ORDU: [40.9839, 37.8764],
  OSMANIYE: [37.0742, 36.2478],
  SAKARYA: [40.7569, 30.3783],
  SAMSUN: [41.2867, 36.3300],
  SIIRT: [37.9333, 41.9500],
  SINOP: [42.0231, 35.1531],
  SANLIURFA: [37.1591, 38.7969],
  SIRNAK: [37.5164, 42.4611],
  TEKIRDAG: [40.9833, 27.5167],
  TOKAT: [40.3167, 36.5500],
  USAK: [38.6823, 29.4082],
  YALOVA: [40.6500, 29.2667],
  YOZGAT: [39.8181, 34.8147],
  ZONGULDAK: [41.4564, 31.7987],
};

function normalizeAsciiUpper(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLocaleUpperCase('tr-TR')
    .replace(/Ğ/g, 'G')
    .replace(/Ü/g, 'U')
    .replace(/Ş/g, 'S')
    .replace(/İ/g, 'I')
    .replace(/Ö/g, 'O')
    .replace(/Ç/g, 'C');
}

/**
 * Yalnızca İl, İlçe, Rut Adı veya Kart Kodu alanlarından bölge merkezini bulur
 * (Cadde/Sokak metinlerini taramadığı için "İstanbul Kapı Cad." gibi adresler asla başka ile sıçramaz).
 */
export function resolveRegionAnchor(
  ...regionFields: Array<string | undefined | null>
): { latitude: number; longitude: number; matchedName: string } | null {
  for (const raw of regionFields) {
    const norm = normalizeAsciiUpper(raw);
    if (!norm || norm === 'MERKEZ' || norm === 'GENEL') continue;
    if (TURKEY_CITY_DISTRICT_COORDS[norm]) {
      const [latitude, longitude] = TURKEY_CITY_DISTRICT_COORDS[norm];
      return { latitude, longitude, matchedName: norm };
    }
    const parts = norm.split(/[\s\-_/.,()]+/).filter((t) => t.length >= 3 && !/^\d+$/.test(t));
    for (const tok of parts) {
      if (tok === 'MERKEZ' || tok === 'RUT' || tok === 'TUM') continue;
      if (TURKEY_CITY_DISTRICT_COORDS[tok]) {
        const [latitude, longitude] = TURKEY_CITY_DISTRICT_COORDS[tok];
        return { latitude, longitude, matchedName: tok };
      }
    }
  }
  return null;
}

export function resolveFirmDefaultLocation(
  issuer?: { city?: string; district?: string; address?: string } | null,
  customers?: Customer[]
): { latitude: number; longitude: number; label: string } {
  const fromIssuer = resolveRegionAnchor(issuer?.district, issuer?.city);
  if (fromIssuer) {
    return {
      latitude: fromIssuer.latitude,
      longitude: fromIssuer.longitude,
      label: [issuer?.district, issuer?.city].filter(Boolean).join(' / ') || fromIssuer.matchedName,
    };
  }
  if (Array.isArray(customers)) {
    for (const c of customers.slice(0, 10)) {
      if (c.latitude && c.longitude) {
        return { latitude: c.latitude, longitude: c.longitude, label: c.city || c.name };
      }
      const m = resolveRegionAnchor(c.district, c.city, c.regionCode);
      if (m) {
        return { latitude: m.latitude, longitude: m.longitude, label: m.matchedName };
      }
    }
  }
  return { latitude: 39.9055, longitude: 41.2658, label: 'Merkez' };
}

type GeocodeCacheMap = Record<string, { lat: number; lon: number; ts: number }>;
let memGeocodeCache: GeocodeCacheMap | null = null;

function readGeocodeCache(): GeocodeCacheMap {
  if (memGeocodeCache) return memGeocodeCache;
  if (typeof window === 'undefined') {
    memGeocodeCache = {};
    return memGeocodeCache;
  }
  try {
    const raw = localStorage.getItem(GEOCODE_CACHE_KEY);
    memGeocodeCache = raw ? JSON.parse(raw) : {};
  } catch {
    memGeocodeCache = {};
  }
  return memGeocodeCache || {};
}

function writeGeocodeCache(key: string, lat: number, lon: number): void {
  const cache = readGeocodeCache();
  cache[key] = { lat, lon, ts: Date.now() };
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(GEOCODE_CACHE_KEY, JSON.stringify(cache));
    } catch {
      // ignore
    }
  }
}

function makeCustCacheKey(
  customerId: string,
  address?: string,
  district?: string,
  city?: string,
  routeName?: string
): string {
  return normalizeAsciiUpper(
    [customerId, address, district, city, routeName].filter(Boolean).join('|')
  );
}

/**
 * Ziyaret başlatılan bir carinin senkron (anlık) koordinatını döndürür:
 * 1. ERP12'de gerçek ENLEM/BOYLAM varsa onu verir.
 * 2. Daha önce sokak adresinden çözümlenmiş önbellek koordinatı varsa onu verir.
 * 3. Henüz sokak sorgusu tamamlanmadıysa carinin bağlı olduğu gerçek İlçe/İl/Rut merkezini verir.
 */
export function getStartedCustomerSyncCoords(
  cust: {
    id: string;
    code?: string;
    name?: string;
    city?: string;
    district?: string;
    regionCode?: string;
    address?: string;
    latitude?: number;
    longitude?: number;
  },
  context?: { routeName?: string; cardCode?: string }
): { latitude: number; longitude: number; isExact: boolean } | null {
  if (
    typeof cust.latitude === 'number' &&
    typeof cust.longitude === 'number' &&
    Number.isFinite(cust.latitude) &&
    Number.isFinite(cust.longitude) &&
    Math.abs(cust.latitude) > 1 &&
    Math.abs(cust.longitude) > 1
  ) {
    return { latitude: cust.latitude, longitude: cust.longitude, isExact: true };
  }

  const cache = readGeocodeCache();
  const key = makeCustCacheKey(
    cust.id,
    cust.address,
    cust.district,
    cust.city,
    context?.routeName
  );
  if (key && cache[key]) {
    return { latitude: cache[key].lat, longitude: cache[key].lon, isExact: true };
  }

  // Sadece gerçek bölge alanlarına bak (district, cardCode, routeName, city)
  const anchor = resolveRegionAnchor(
    cust.district,
    context?.cardCode,
    cust.regionCode,
    context?.routeName,
    cust.city
  );
  if (anchor) {
    return { latitude: anchor.latitude, longitude: anchor.longitude, isExact: false };
  }

  return null;
}

/**
 * Ziyaret başlatıldığında (veya aktif ziyarette) ilgili carinin açık adresini kendi ili/ilçesi içinde
 * OpenStreetMap Nominatim ile nokta atışı çözümler ve önbelleğe kaydeder.
 */
export async function resolveStartedCustomerExactCoords(
  cust: {
    id: string;
    code?: string;
    name?: string;
    city?: string;
    district?: string;
    regionCode?: string;
    address?: string;
    latitude?: number;
    longitude?: number;
  },
  context?: { routeName?: string; cardCode?: string }
): Promise<{ latitude: number; longitude: number } | null> {
  if (
    typeof cust.latitude === 'number' &&
    typeof cust.longitude === 'number' &&
    Math.abs(cust.latitude) > 1 &&
    Math.abs(cust.longitude) > 1
  ) {
    return { latitude: cust.latitude, longitude: cust.longitude };
  }

  const key = makeCustCacheKey(
    cust.id,
    cust.address,
    cust.district,
    cust.city,
    context?.routeName
  );
  const cache = readGeocodeCache();
  if (key && cache[key]) {
    return { latitude: cache[key].lat, longitude: cache[key].lon };
  }

  const anchor = resolveRegionAnchor(
    cust.district,
    context?.cardCode,
    cust.regionCode,
    context?.routeName,
    cust.city
  );

  const cityAnchor = resolveRegionAnchor(context?.routeName, context?.cardCode, cust.city);
  const effectiveCity = cityAnchor?.matchedName || cust.city || '';
  const effectiveDistrict =
    cust.district && normalizeAsciiUpper(cust.district) !== 'MERKEZ' ? cust.district : '';

  const rawAddr = String(cust.address || '').trim();
  if (rawAddr.length >= 5 && (typeof navigator === 'undefined' || navigator.onLine)) {
    const cleanAddr = rawAddr
      .replace(/\bIC\s*KAPI\b.*$/gi, '')
      .replace(/\bNO\s*[:.]?\s*\S+/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    const queriesToTry = [
      [cleanAddr, effectiveDistrict, effectiveCity, 'Türkiye'].filter(Boolean).join(', '),
      [cust.name, effectiveDistrict, effectiveCity, 'Türkiye'].filter(Boolean).join(', '),
    ];

    for (const q of queriesToTry) {
      if (!q) continue;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        // Eğer bölge çapası belliyse viewbox ile o ilin çevresine (~65 km) kilitle!
        const viewboxParam = anchor
          ? `&viewbox=${(anchor.longitude - 0.65).toFixed(4)},${(
              anchor.latitude + 0.55
            ).toFixed(4)},${(anchor.longitude + 0.65).toFixed(4)},${(
              anchor.latitude - 0.55
            ).toFixed(4)}&bounded=1`
          : '';
        const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=tr&limit=1&q=${encodeURIComponent(
          q
        )}${viewboxParam}`;
        const res = await fetch(url, {
          headers: { 'Accept-Language': 'tr' },
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));

        if (res.ok) {
          const arr = await res.json();
          if (Array.isArray(arr) && arr.length > 0) {
            const lat = Number(arr[0].lat);
            const lon = Number(arr[0].lon);
            if (Number.isFinite(lat) && Number.isFinite(lon)) {
              if (!anchor || calculateDistanceMeters(anchor.latitude, anchor.longitude, lat, lon) <= 85000) {
                writeGeocodeCache(key, lat, lon);
                return { latitude: lat, longitude: lon };
              }
            }
          }
        }
      } catch {
        // ignore network timeout
      }
    }
  }

  if (anchor) {
    return { latitude: anchor.latitude, longitude: anchor.longitude };
  }
  return null;
}

/**
 * Plasiyerin gerçek canlı konumundan başlayarak YALNIZCA ziyaret başlatılan (aktif) cariler arasında
 * gerçek karayolu sürüş rotasını (OSRM) çeker. Çevrimdışıysa noktaları sırayla bağlar.
 */
export async function fetchRealDrivingRoute(
  points: Array<[number, number]>
): Promise<DrivingRouteResult | null> {
  if (points.length < 2) return null;

  let straightMeters = 0;
  for (let i = 1; i < points.length; i++) {
    straightMeters += calculateDistanceMeters(
      points[i - 1][0],
      points[i - 1][1],
      points[i][0],
      points[i][1]
    );
  }

  if (typeof navigator !== 'undefined' && navigator.onLine) {
    try {
      const coordStr = points
        .slice(0, 20)
        .map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)}`)
        .join(';');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const res = await fetch(
        `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson`,
        { signal: controller.signal }
      ).finally(() => clearTimeout(timer));

      if (res.ok) {
        const data = await res.json();
        const route = data?.routes?.[0];
        const geoCoords = route?.geometry?.coordinates;
        if (Array.isArray(geoCoords) && geoCoords.length >= 2) {
          return {
            coordinates: geoCoords.map((c: [number, number]) => [c[1], c[0]]),
            distanceMeters: Math.round(Number(route.distance || straightMeters)),
            durationSeconds: Math.round(Number(route.duration || straightMeters / 11)),
          };
        }
      }
    } catch {
      // Çevrimdışıysa kuş uçuşu çizgiye düş
    }
  }

  return {
    coordinates: points,
    distanceMeters: straightMeters,
    durationSeconds: Math.round(straightMeters / 11),
  };
}

/**
 * Ziyaret başlatılmış (in_progress) carileri plasiyerin gerçek canlı konumuna en yakından uzağa sıralar.
 */
export function sortActiveVisitsByProximity(
  inProgressVisits: VisitRecord[],
  coordsByCustomerId: Map<string, { latitude: number; longitude: number }>,
  currentLat: number,
  currentLon: number
): { sorted: VisitRecord[]; totalDistanceMeters: number } {
  const sorted: VisitRecord[] = [];
  const pool = [...inProgressVisits];
  let curLat = currentLat;
  let curLon = currentLon;
  let totalDistanceMeters = 0;

  while (pool.length > 0) {
    let bestIndex = 0;
    let minDistance = Infinity;

    for (let i = 0; i < pool.length; i++) {
      const pt = coordsByCustomerId.get(pool[i].customerId);
      if (pt) {
        const d = calculateDistanceMeters(curLat, curLon, pt.latitude, pt.longitude);
        if (d < minDistance) {
          minDistance = d;
          bestIndex = i;
        }
      }
    }

    const nextVisit = pool.splice(bestIndex, 1)[0];
    sorted.push(nextVisit);
    const nextPt = coordsByCustomerId.get(nextVisit.customerId);
    if (nextPt) {
      if (Number.isFinite(minDistance)) {
        totalDistanceMeters += minDistance;
      }
      curLat = nextPt.latitude;
      curLon = nextPt.longitude;
    }
  }

  return { sorted, totalDistanceMeters };
}

/**
 * Son alınan gerçek canlı GPS konumunu (maks 30 dk taze) okur / kaydeder.
 */
export function getSavedLiveGpsFix(maxAgeMs = 30 * 60 * 1000): SavedGpsFix | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SAVED_GPS_FIX_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedGpsFix;
    if (
      parsed &&
      Number.isFinite(parsed.latitude) &&
      Number.isFinite(parsed.longitude) &&
      Date.now() - Number(parsed.timestamp || 0) <= maxAgeMs
    ) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveLiveGpsFix(fix: SavedGpsFix): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SAVED_GPS_FIX_KEY, JSON.stringify(fix));
  } catch {
    // ignore
  }
}

/**
 * Yöneticidekiyle (%100 aynı donanım/Wi-Fi sokak hassasiyetinde) gerçek canlı GPS konumunu alır:
 * - HTTPS / localhost üzerinde doğrudan tarayıcı içinden okur.
 * - HTTP sunucu (81.213.219.69:4000) üzerinde /api/gps-bridge izole sensör uç noktasını kullanır
 *   (/api/* yolu Service Worker'dan tamamen muaftır; hiçbir uygulama ekranı, localStorage veya Yönetici oturumu içermez,
 *   sadece koordinatı okuyup 0.15 saniyede kendi kendine kapanır ve ana sayfayı asla başka adrese yönlendirmez).
 */
export async function acquireInAppLiveLocation(allowSensorPopup = false): Promise<SavedGpsFix | null> {
  if (typeof window === 'undefined') return null;

  // 1. Güvenli bağlamda doğrudan tarayıcı donanım/Wi-Fi GPS'i
  if ('geolocation' in navigator && window.isSecureContext) {
    const gpsFix = await new Promise<SavedGpsFix | null>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy || 15,
            timestamp: pos.timestamp || Date.now(),
          });
        },
        () => {
          navigator.geolocation.getCurrentPosition(
            (pos2) => {
              resolve({
                latitude: pos2.coords.latitude,
                longitude: pos2.coords.longitude,
                accuracy: pos2.coords.accuracy || 25,
                timestamp: pos2.timestamp || Date.now(),
              });
            },
            () => resolve(null),
            { enableHighAccuracy: false, timeout: 8000, maximumAge: 30000 }
          );
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 10000 }
      );
    });
    if (gpsFix) {
      saveLiveGpsFix(gpsFix);
      return gpsFix;
    }
  }

  if (!allowSensorPopup) {
    return getSavedLiveGpsFix();
  }

  // 2. HTTP sunucuda kullanıcı butona tıkladığında izole /api/gps-bridge sensöründen birebir sokak GPS'i al
  return new Promise<SavedGpsFix | null>((resolve) => {
    const sid = `gps-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const currentOrigin = window.location.origin;
    const sensorUrl = `${SENSOR_BRIDGE_BASE}/api/gps-bridge?sid=${encodeURIComponent(
      sid
    )}&origin=${encodeURIComponent(currentOrigin)}`;

    let finished = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
    };

    const done = (fix: SavedGpsFix | null) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (fix) saveLiveGpsFix(fix);
      resolve(fix);
    };

    const onMsg = (ev: MessageEvent) => {
      const d = ev?.data;
      if (!d || d.type !== 'PLASIYER_GPS_SENSOR_FIX') return;
      if (d.sid && d.sid !== sid) return;
      const lat = Number(d.latitude);
      const lon = Number(d.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        done({
          latitude: lat,
          longitude: lon,
          accuracy: Number(d.accuracy || 15),
          timestamp: Number(d.timestamp) || Date.now(),
        });
      }
    };

    window.addEventListener('message', onMsg);

    const popup = window.open(
      sensorUrl,
      'PlasiyerIsolatedGpsSensor',
      'width=330,height=250,left=120,top=120,menubar=no,toolbar=no,location=no,status=no'
    );

    if (!popup) {
      // Asla ana pencereyi başka adrese yönlendirme!
      done(null);
      return;
    }

    pollTimer = setInterval(async () => {
      if (finished) return;
      if (popup.closed) {
        // Son kez relay kontrol et ve bitir
        setTimeout(() => {
          if (!finished) done(null);
        }, 600);
      }
      const urls = [
        `/api/gps-relay?sid=${encodeURIComponent(sid)}`,
        `${SENSOR_BRIDGE_BASE}/api/gps-relay?sid=${encodeURIComponent(sid)}`,
      ];
      for (const u of urls) {
        try {
          const r = await fetch(u, { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json();
            if (j?.found && Number.isFinite(Number(j.latitude)) && Number.isFinite(Number(j.longitude))) {
              try {
                popup.close();
              } catch {
                // ignore
              }
              done({
                latitude: Number(j.latitude),
                longitude: Number(j.longitude),
                accuracy: Number(j.accuracy || 15),
                timestamp: Number(j.timestamp) || Date.now(),
              });
              return;
            }
          }
        } catch {
          // ignore
        }
      }
    }, 700);

    timeoutTimer = setTimeout(() => {
      try {
        popup.close();
      } catch {
        // ignore
      }
      done(null);
    }, 30000);
  });
}
