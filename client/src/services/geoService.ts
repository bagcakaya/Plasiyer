import type {
  VisitRecord,
  Customer,
  NavigationApp,
  ErpRouteDefinition,
} from '../types';

const GEOCODE_CACHE_KEY = 'plasiyer_geocode_cache_v1';
const SAVED_GPS_FIX_KEY = 'plasiyer_saved_gps_fix_v1';
const CLOUD_HTTPS_ORIGIN = 'https://plasiyer.vercel.app';

export interface ResolvedCoord {
  latitude: number;
  longitude: number;
  label: string;
  isEstimated: boolean;
}

export interface SavedGpsFix {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
  source: 'gps' | 'bridge' | 'manual' | 'ip';
  label?: string;
}

/**
 * İki GPS koordinatı arasındaki mesafeyi Haversine formülü ile metre cinsinden hesaplar.
 */
export function calculateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371e3; // Dünya yarıçapı (metre)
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

/**
 * Metre cinsinden mesafeyi insan tarafından okunabilir formata dönüştürür (örn. 85 m, 1.4 km).
 */
export function formatDistance(meters?: number | null): string {
  if (meters === undefined || meters === null || isNaN(meters)) {
    return 'Bilinmiyor';
  }
  if (meters < 1000) {
    return `${meters} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

/**
 * Plasiyerin müşterinin Geofence (coğrafi çit) alanı içinde olup olmadığını denetler.
 */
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

/**
 * Harici navigasyon uygulaması bağlantısı oluşturur (Google Maps, Apple Maps, Yandex).
 */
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
 * Türkiye 81 İl + Başlıca İlçeler, Sanayi Siteleri ve Mahalle Koordinat Sözlüğü
 */
const TURKEY_REGION_COORDS: Record<string, [number, number]> = {
  // KARS & İLÇELERİ / MAHALLELERİ
  KARS: [40.6013, 43.0975],
  SARIKAMIS: [40.3381, 42.5731],
  KAGIZMAN: [40.1558, 43.1336],
  ARPACAY: [40.8447, 43.3278],
  DIGOR: [40.3756, 43.4128],
  SELIM: [40.4569, 42.7828],
  SUSUZ: [40.7819, 43.1319],
  AKYAKA: [40.7408, 43.6214],
  DOGUTAS: [40.6095, 43.0885],
  ORTAKAPI: [40.6032, 43.0968],
  YUSUFPASA: [40.6005, 43.0938],
  HALITPASA: [40.6112, 43.0912],
  BULBUL: [40.5964, 43.0865],

  // ERZURUM & İLÇELERİ / MAHALLELERİ
  ERZURUM: [39.9055, 41.2658],
  ERZ: [39.9055, 41.2658],
  YAKUTIYE: [39.9055, 41.2658],
  PALANDOKEN: [39.8828, 41.2722],
  AZIZIYE: [39.9472, 41.1086],
  ILICA: [39.9472, 41.1086],
  OLTU: [40.5404, 41.9963],
  OLT: [40.5404, 41.9963],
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
  LALAPASA: [39.9063, 41.2708],
  SUKRUPASA: [39.9165, 41.2485],
  DADASKENT: [39.9362, 41.1965],
  YILDIZKENT: [39.8785, 41.2545],
  HILALKENT: [39.9235, 41.2392],
  GEZKOY: [39.9312, 41.2185],
  GURCUKAPI: [39.9095, 41.2742],

  // DOĞU ANADOLU & KARADENİZ İL / İLÇELERİ
  ERZINCAN: [39.7500, 39.5000],
  ERZC: [39.7500, 39.5000],
  TERCAN: [39.7783, 40.3869],
  TER: [39.7783, 40.3869],
  CAYIRLI: [39.8053, 40.0369],
  UZUMLU: [39.7081, 39.7011],
  REFAHIYE: [39.9008, 38.7667],
  KEMAH: [39.6028, 39.0358],
  KEMALIYE: [39.2619, 38.4969],
  ILIC: [39.4547, 38.5633],
  ARTVIN: [41.1828, 41.8183],
  HOPA: [41.3906, 41.4375],
  ARHAVI: [41.3522, 41.3056],
  BORCKA: [41.3611, 41.6656],
  SAVSAT: [41.2464, 42.3611],
  YUSUFELI: [40.8203, 41.5450],
  ARDANUC: [41.1272, 42.0608],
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
  BAYBURT: [40.2552, 40.2249],
  GUMUSHANE: [40.4603, 39.4814],
  KELKIT: [40.1283, 39.4369],
  TRABZON: [41.0027, 39.7168],
  AKCAABAT: [41.0206, 39.5708],
  OF: [40.9467, 40.2697],
  RIZE: [41.0201, 40.5234],
  CAYELI: [41.0922, 40.7294],
  ARDESEN: [41.1911, 40.9875],
  PAZAR: [41.1792, 40.8842],
  BINGOL: [38.8854, 40.4966],
  KARLIOVA: [39.2939, 41.0117],
  SOLHAN: [38.9639, 41.0539],
  MUS: [38.7432, 41.5065],
  MALAZGIRT: [39.1467, 42.5353],
  BULANIK: [39.0936, 42.2681],
  VARTO: [39.1708, 41.4556],
  VAN: [38.4942, 43.3800],
  ERCIS: [39.0286, 43.3586],
  IPEKYOLU: [38.4992, 43.3911],
  TUSBA: [38.5322, 43.3564],
  EDREMIT: [38.4239, 43.2575],
  BITLIS: [38.4006, 42.1095],
  TATVAN: [38.5022, 42.2819],
  AHLAT: [38.7533, 42.4947],
  ELAZIG: [38.6810, 39.2264],
  MALATYA: [38.3552, 38.3095],
  TUNCELI: [39.1079, 39.5401],
  SIVAS: [39.7477, 37.0179],

  // DİĞER TÜM TÜRKİYE 81 İL MERKEZLERİ & BÜYÜK İLÇELER
  ADANA: [37.0000, 35.3213],
  ADIYAMAN: [37.7648, 38.2786],
  AFYONKARAHISAR: [38.7507, 30.5567],
  AFYON: [38.7507, 30.5567],
  AKSARAY: [38.3687, 34.0370],
  AMASYA: [40.6499, 35.8353],
  ANKARA: [39.9334, 32.8597],
  CANKAYA: [39.9030, 32.8597],
  YENIMAHALLE: [39.9722, 32.8114],
  OSTIM: [39.9725, 32.7472],
  ANTALYA: [36.8969, 30.7133],
  AYDIN: [37.8560, 27.8416],
  BALIKESIR: [39.6484, 27.8826],
  BARTIN: [41.6344, 32.3375],
  BATMAN: [37.8812, 41.1351],
  BILECIK: [40.1451, 29.9799],
  BOLU: [40.7392, 31.6089],
  BURDUR: [37.7203, 30.2908],
  BURSA: [40.1885, 29.0610],
  NILUFER: [40.2144, 28.9769],
  OSMANGAZI: [40.1975, 29.0608],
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
  YUKSEKOVA: [37.5736, 44.2872],
  HATAY: [36.4018, 36.3498],
  ANTAKYA: [36.2025, 36.1606],
  ISKENDERUN: [36.5872, 36.1733],
  ISPARTA: [37.7648, 30.5566],
  ISTANBUL: [41.0082, 28.9784],
  BAYRAMPASA: [41.0469, 28.9028],
  IKITELLI: [41.0736, 28.7981],
  UMRANIYE: [41.0164, 29.1248],
  KADIKOY: [40.9903, 29.0292],
  IZMIR: [38.4237, 27.1428],
  KONAK: [38.4189, 27.1287],
  BORNOVA: [38.4628, 27.2164],
  KARSIYAKA: [38.4597, 27.1156],
  BUCA: [38.3892, 27.1764],
  CIGLI: [38.4981, 27.0608],
  GAZIEMIR: [38.3239, 27.1319],
  KARABAGLAR: [38.3747, 27.1189],
  BAYRAKLI: [38.4622, 27.1669],
  MENEMEN: [38.6067, 27.0692],
  TORBALI: [38.1558, 27.3622],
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
  IZMIT: [40.7654, 29.9408],
  GEBZE: [40.8028, 29.4307],
  KONYA: [37.8746, 32.4932],
  SELCOKLU: [37.9489, 32.4958],
  KUTAHYA: [39.4167, 29.9833],
  MANISA: [38.6191, 27.4289],
  MARDIN: [37.3212, 40.7245],
  KIZILTEPE: [37.1939, 40.5861],
  MERSIN: [36.8121, 34.6415],
  MUGLA: [37.2153, 28.3636],
  NEVSEHIR: [38.6939, 34.6857],
  NIGDE: [37.9667, 34.6833],
  ORDU: [40.9839, 37.8764],
  OSMANIYE: [37.0742, 36.2478],
  SAKARYA: [40.7569, 30.3783],
  ADAPAZARI: [40.7769, 30.4014],
  SAMSUN: [41.2867, 36.3300],
  SIIRT: [37.9333, 41.9500],
  SINOP: [42.0231, 35.1531],
  SANLIURFA: [37.1591, 38.7969],
  URFA: [37.1591, 38.7969],
  SIRNAK: [37.5164, 42.4611],
  CIZRE: [37.3303, 42.1856],
  SILOPI: [37.2486, 42.4689],
  TEKIRDAG: [40.9833, 27.5167],
  CORLU: [41.1592, 27.8000],
  TOKAT: [40.3167, 36.5500],
  USAK: [38.6823, 29.4082],
  YALOVA: [40.6500, 29.2667],
  YOZGAT: [39.8181, 34.8147],
  ZONGULDAK: [41.4564, 31.7987],
  ZONG: [41.4564, 31.7987],
  CAYCUMA: [41.4267, 32.0756],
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

function hashDeterministic(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Aynı ilçe/mahalle merkezine düşen ve henüz sokak bazlı GPS koordinatı olmayan müşterilerin
 * harita üzerinde üst üste tek noktada binmemesi ve aynı mahalledeki müşterilerin birbirine yakın
 * kümelenmesi için deterministik sokak/mahalle dağılımı üretir.
 */
function applyUrbanMicroSpread(
  baseLat: number,
  baseLon: number,
  address?: string,
  uniqueKey?: string
): { latitude: number; longitude: number } {
  const normAddr = normalizeAsciiUpper(address || '');
  // Mahalle veya cadde kökünü yakala (aynı mahalle/cadde üzerindeki müşteriler yakın kümelensin)
  const neighborhoodToken =
    normAddr
      .split(/[\s,./-]+/)
      .find((t) => t.length >= 4 && !/^(MAHALLESI|MAH|CADDESI|CAD|SOKAK|SOK|NO|SAN|SIT|BLOK)$/.test(t)) || '';

  const clusterHash = hashDeterministic(neighborhoodToken || uniqueKey || 'CENTER');
  const itemHash = hashDeterministic(`${normAddr}::${uniqueKey || ''}`);

  // Küme merkezi (~0 - 950m yarıçap)
  const clusterAngle = ((clusterHash % 360) * Math.PI) / 180;
  const clusterRadiusDeg = neighborhoodToken
    ? 0.002 + ((clusterHash >>> 8) % 65) * 0.0001
    : 0.0008 + ((itemHash >>> 8) % 75) * 0.0001;

  // Küme içi kapı/sokak farkı (~40m - 220m)
  const subAngle = ((itemHash % 360) * Math.PI) / 180;
  const subRadiusDeg = 0.00035 + ((itemHash >>> 16) % 18) * 0.0001;

  const latOffset =
    Math.cos(clusterAngle) * clusterRadiusDeg + Math.cos(subAngle) * subRadiusDeg;
  const lonScale = Math.max(0.55, Math.cos((baseLat * Math.PI) / 180));
  const lonOffset =
    (Math.sin(clusterAngle) * clusterRadiusDeg + Math.sin(subAngle) * subRadiusDeg) / lonScale;

  return {
    latitude: Number((baseLat + latOffset).toFixed(6)),
    longitude: Number((baseLon + lonOffset).toFixed(6)),
  };
}

export function resolveTurkishCoordsFromText(
  ...candidates: Array<string | undefined | null>
): { latitude: number; longitude: number; matchedLabel: string } | null {
  for (const raw of candidates) {
    const norm = normalizeAsciiUpper(raw);
    if (!norm || norm === 'MERKEZ' || norm === 'GENEL') continue;
    if (TURKEY_REGION_COORDS[norm]) {
      const [latitude, longitude] = TURKEY_REGION_COORDS[norm];
      return { latitude, longitude, matchedLabel: String(raw || '').trim() };
    }
    const tokens = norm.split(/[\s\-_/.,():;]+/).filter((t) => t.length >= 2);
    // Önce en spesifik (mahalle/ilçe) eşleşmesini bulmak için tüm anlamlı tokenları tara
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.length >= 3 && TURKEY_REGION_COORDS[tok]) {
        const [latitude, longitude] = TURKEY_REGION_COORDS[tok];
        return { latitude, longitude, matchedLabel: tok };
      }
    }
  }
  return null;
}

type GeocodeCacheMap = Record<
  string,
  { lat: number; lon: number; label?: string; ts: number }
>;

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

function writeGeocodeCacheEntry(key: string, lat: number, lon: number, label?: string): void {
  const cache = readGeocodeCache();
  cache[key] = { lat, lon, label, ts: Date.now() };
  if (typeof window !== 'undefined') {
    try {
      const keys = Object.keys(cache);
      if (keys.length > 2500) {
        for (const oldKey of keys.slice(0, 400)) {
          delete cache[oldKey];
        }
      }
      localStorage.setItem(GEOCODE_CACHE_KEY, JSON.stringify(cache));
    } catch {
      // ignore quota warning
    }
  }
}

export function makeAddressCacheKey(
  address?: string,
  district?: string,
  city?: string,
  routeName?: string
): string {
  return normalizeAsciiUpper(
    [address, district, city, routeName].filter(Boolean).join('|')
  );
}

/**
 * Bir müşteri / rut durağı için en doğru koordinatı çözer:
 * 1. ERP12'de gerçek ENLEM/BOYLAM varsa doğrudan onu kullanır.
 * 2. Daha önce sokak adresinden çözümlenmiş önbellek koordinatı varsa onu kullanır.
 * 3. Adres, İlçe, Kart Kodu (örn. KARS-41), Rut Adı (örn. KARS) ve İl bilgisinden gerçek bölgeyi bulup
 *    mahalle/sokak bazlı deterministik konum üretir (böylece haritada pinler eksiksiz görünür ve optimizasyon çalışır).
 */
export function resolveCustomerCoordinates(
  cust: {
    id?: string;
    code?: string;
    name?: string;
    city?: string;
    district?: string;
    regionCode?: string;
    address?: string;
    latitude?: number;
    longitude?: number;
  },
  context?: {
    routeName?: string;
    cardCode?: string;
    extraName?: string;
  }
): ResolvedCoord {
  if (
    typeof cust.latitude === 'number' &&
    typeof cust.longitude === 'number' &&
    Number.isFinite(cust.latitude) &&
    Number.isFinite(cust.longitude) &&
    Math.abs(cust.latitude) > 1 &&
    Math.abs(cust.longitude) > 1
  ) {
    return {
      latitude: cust.latitude,
      longitude: cust.longitude,
      label: [cust.district, cust.city].filter(Boolean).join(' / ') || cust.name || '',
      isEstimated: false,
    };
  }

  const cache = readGeocodeCache();
  const addrKey = makeAddressCacheKey(
    cust.address,
    cust.district,
    cust.city,
    context?.routeName
  );
  if (addrKey && cache[addrKey]) {
    return {
      latitude: cache[addrKey].lat,
      longitude: cache[addrKey].lon,
      label: cache[addrKey].label || cust.district || context?.routeName || '',
      isEstimated: false,
    };
  }

  // ÖNEMLİ SIRALAMA: Eski önbellekte city='Erzurum' kalmış olsa bile,
  // önce müşterinin gerçek adresi, ilçesi, rut kart kodu (KARS-41) ve seçili Rut Adı (KARS) kontrol edilir!
  const matched = resolveTurkishCoordsFromText(
    cust.address,
    cust.district,
    context?.extraName,
    context?.cardCode,
    cust.regionCode,
    cust.code,
    context?.routeName,
    cust.city
  );

  const baseLat = matched ? matched.latitude : 39.9055;
  const baseLon = matched ? matched.longitude : 41.2658;
  const baseLabel = matched ? matched.matchedLabel : 'Erzurum';

  const spread = applyUrbanMicroSpread(
    baseLat,
    baseLon,
    cust.address || context?.extraName || cust.name,
    cust.code || context?.cardCode || cust.id || cust.name
  );

  return {
    latitude: spread.latitude,
    longitude: spread.longitude,
    label: baseLabel,
    isEstimated: true,
  };
}

/**
 * Açık sokak adresi bulunan duraklar için OpenStreetMap Nominatim üzerinden arka planda
 * gerçek cadde/sokak koordinatlarını çözümler ve önbelleğe yazar.
 */
export async function geocodeStopAddressOnline(params: {
  address?: string;
  district?: string;
  city?: string;
  routeName?: string;
}): Promise<{ latitude: number; longitude: number } | null> {
  const rawAddr = String(params.address || '').trim();
  if (rawAddr.length < 6) return null;

  const key = makeAddressCacheKey(rawAddr, params.district, params.city, params.routeName);
  const cache = readGeocodeCache();
  if (key && cache[key]) {
    return { latitude: cache[key].lat, longitude: cache[key].lon };
  }

  // Rut adı (örn. KARS) il ipucu olarak çok değerlidir
  const routeCityMatch = resolveTurkishCoordsFromText(params.routeName, params.district, params.city);
  const effectiveCity =
    (params.routeName && resolveTurkishCoordsFromText(params.routeName)?.matchedLabel) ||
    params.city ||
    '';

  const cleanAddr = rawAddr
    .replace(/\bNO\s*[:.]?\s*\S+/gi, '')
    .replace(/\bIC\s*KAPI\b.*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const queryParts = [cleanAddr, params.district, effectiveCity, 'Türkiye']
    .map((p) => String(p || '').trim())
    .filter(Boolean);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=tr&limit=1&q=${encodeURIComponent(
      queryParts.join(', ')
    )}`;
    const res = await fetch(url, {
      headers: { 'Accept-Language': 'tr' },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!res.ok) return null;
    const arr = await res.json();
    if (Array.isArray(arr) && arr.length > 0) {
      const lat = Number(arr[0].lat);
      const lon = Number(arr[0].lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        // Yanlış şehre sıçramayı önle: Rut şehri belli ise 180 km'den uzaktaki alakasız eşleşmeyi reddet
        if (routeCityMatch) {
          const distFromRegion = calculateDistanceMeters(
            routeCityMatch.latitude,
            routeCityMatch.longitude,
            lat,
            lon
          );
          if (distFromRegion > 180000) {
            return null;
          }
        }
        writeGeocodeCacheEntry(key, lat, lon, effectiveCity || params.district);
        return { latitude: lat, longitude: lon };
      }
    }
  } catch {
    // çevrimdışı veya zaman aşımı durumunda sessizce geç
  }
  return null;
}

/**
 * Harita üzerinden veya arama kutusundan şehir / ilçe / mahalle / adres araması yapar.
 */
export async function searchLocationByQuery(
  query: string
): Promise<Array<{ name: string; latitude: number; longitude: number }>> {
  const q = String(query || '').trim();
  if (!q) return [];

  const results: Array<{ name: string; latitude: number; longitude: number }> = [];
  const localMatch = resolveTurkishCoordsFromText(q);
  if (localMatch) {
    results.push({
      name: `${localMatch.matchedLabel} Merkez`,
      latitude: localMatch.latitude,
      longitude: localMatch.longitude,
    });
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=tr&limit=5&q=${encodeURIComponent(
      q
    )}`;
    const res = await fetch(url, {
      headers: { 'Accept-Language': 'tr' },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        for (const item of data) {
          const lat = Number(item.lat);
          const lon = Number(item.lon);
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            results.push({
              name: String(item.display_name || q)
                .split(',')
                .slice(0, 3)
                .join(', '),
              latitude: lat,
              longitude: lon,
            });
          }
        }
      }
    }
  } catch {
    // ignore offline error
  }

  return results;
}

/**
 * Günlük rut ziyaretlerini plasiyerin başlangıç konumuna en yakın olandan başlayarak optimize eder
 * (En Yakın Komşu / Greedy TSP) ve toplam tahmini rota mesafesini hesaplar.
 */
export function sortVisitsByProximity(
  visits: VisitRecord[],
  customerMap: Map<string, Customer>,
  currentLat: number,
  currentLon: number,
  routeName?: string
): { sorted: VisitRecord[]; totalDistanceMeters: number } {
  const completed = visits.filter((v) => v.status === 'completed' || v.status === 'skipped');
  const activeAndPending = visits.filter((v) => v.status !== 'completed' && v.status !== 'skipped');

  const resolvedCoordsByVisit = new Map<VisitRecord, { lat: number; lon: number }>();
  for (const v of activeAndPending) {
    const cust = customerMap.get(v.customerId);
    const resolved = resolveCustomerCoordinates(
      cust || {
        id: v.customerId,
        code: v.customerCode,
        name: v.customerName,
        address: v.customerAddress,
      },
      {
        routeName: routeName || v.erpRouteName,
        cardCode: v.cardCode,
        extraName: v.extraName,
      }
    );
    resolvedCoordsByVisit.set(v, { lat: resolved.latitude, lon: resolved.longitude });
  }

  const sortedPending: VisitRecord[] = [];
  const pool = [...activeAndPending];
  let curLat = currentLat;
  let curLon = currentLon;
  let totalDistanceMeters = 0;

  while (pool.length > 0) {
    let bestIndex = 0;
    let minDistance = Infinity;

    for (let i = 0; i < pool.length; i++) {
      const pt = resolvedCoordsByVisit.get(pool[i]);
      if (pt) {
        const d = calculateDistanceMeters(curLat, curLon, pt.lat, pt.lon);
        if (d < minDistance) {
          minDistance = d;
          bestIndex = i;
        }
      }
    }

    const nextVisit = pool.splice(bestIndex, 1)[0];
    sortedPending.push(nextVisit);
    const nextPt = resolvedCoordsByVisit.get(nextVisit);
    if (nextPt) {
      if (Number.isFinite(minDistance)) {
        totalDistanceMeters += minDistance;
      }
      curLat = nextPt.lat;
      curLon = nextPt.lon;
    }
  }

  return {
    sorted: [...sortedPending, ...completed],
    totalDistanceMeters,
  };
}

/**
 * Seçili ERP12 Rutunun gerçek bölgesini/merkezini çözer (Örn: "KARS" rutu seçiliyse Kars Merkez).
 * Böylece HTTP bağlantıda donanım GPS'i kapalı olsa bile yanlışlıkla Erzurum gösterilmez!
 */
export function resolveActiveRouteLocation(
  activeRoute: ErpRouteDefinition | null | undefined,
  customerMap?: Map<string, Customer>,
  issuer?: { city?: string; district?: string; address?: string } | null,
  customers?: Customer[]
): { latitude: number; longitude: number; label: string } {
  if (activeRoute) {
    // 1. Önce rut adından (örn: "KARS", "İZMİR", "OLTU") doğrudan bölge eşleşmesi var mı bak
    const fromRouteName = resolveTurkishCoordsFromText(activeRoute.routeName);

    // 2. Duraklarda gerçek koordinatlı (ENLEM/BOYLAM veya önbellekli) duraklar varsa onların ağırlık merkezini al
    if (activeRoute.stops.length > 0) {
      let realLatSum = 0;
      let realLonSum = 0;
      let realCount = 0;

      for (const st of activeRoute.stops) {
        const cust = customerMap?.get(st.customerId);
        const lat = st.latitude ?? cust?.latitude;
        const lon = st.longitude ?? cust?.longitude;
        if (lat && lon && Math.abs(lat) > 1 && Math.abs(lon) > 1) {
          realLatSum += lat;
          realLonSum += lon;
          realCount++;
        }
      }

      if (realCount > 0) {
        return {
          latitude: Number((realLatSum / realCount).toFixed(6)),
          longitude: Number((realLonSum / realCount).toFixed(6)),
          label: `${activeRoute.routeName} Rut Bölgesi`,
        };
      }

      if (fromRouteName) {
        return {
          latitude: fromRouteName.latitude,
          longitude: fromRouteName.longitude,
          label: `${activeRoute.routeName} Merkez`,
        };
      }

      // Durakların ilçe/kart kodu/adres bilgilerinden en baskın bölgeyi bul
      for (const st of activeRoute.stops.slice(0, 20)) {
        const fromStop = resolveTurkishCoordsFromText(
          st.district,
          st.city,
          st.cardCode,
          st.customerCode,
          st.address
        );
        if (fromStop) {
          return {
            latitude: fromStop.latitude,
            longitude: fromStop.longitude,
            label: `${fromStop.matchedLabel} (${activeRoute.routeName})`,
          };
        }
      }
    } else if (fromRouteName) {
      return {
        latitude: fromRouteName.latitude,
        longitude: fromRouteName.longitude,
        label: `${activeRoute.routeName} Merkez`,
      };
    }
  }

  return resolveFirmDefaultLocation(issuer, customers);
}

export function resolveFirmDefaultLocation(
  issuer?: { city?: string; district?: string; address?: string } | null,
  customers?: Customer[]
): { latitude: number; longitude: number; label: string } {
  const fromIssuer = resolveTurkishCoordsFromText(
    issuer?.district,
    issuer?.city,
    issuer?.address
  );
  if (fromIssuer) {
    const label =
      [issuer?.district, issuer?.city].filter(Boolean).join(' / ') || fromIssuer.matchedLabel;
    return {
      latitude: fromIssuer.latitude,
      longitude: fromIssuer.longitude,
      label,
    };
  }

  if (Array.isArray(customers) && customers.length > 0) {
    for (const c of customers.slice(0, 15)) {
      if (c.latitude && c.longitude) {
        return {
          latitude: c.latitude,
          longitude: c.longitude,
          label: c.district || c.city || c.name,
        };
      }
      const fromCust = resolveTurkishCoordsFromText(c.regionCode, c.district, c.code, c.city);
      if (fromCust) {
        return {
          latitude: fromCust.latitude,
          longitude: fromCust.longitude,
          label: c.district || c.city || 'Saha Bölgesi',
        };
      }
    }
  }

  return {
    latitude: 39.9055,
    longitude: 41.2658,
    label: 'Erzurum Merkez',
  };
}

/**
 * Kaydedilmiş son geçerli GPS / Manuel konumu okur (6 saate kadar geçerli).
 */
export function getSavedGpsFix(maxAgeMs = 6 * 60 * 60 * 1000): SavedGpsFix | null {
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

export function saveGpsFixLocal(fix: SavedGpsFix): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SAVED_GPS_FIX_KEY, JSON.stringify(fix));
  } catch {
    // ignore
  }
}

export function clearSavedGpsFixLocal(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(SAVED_GPS_FIX_KEY);
  } catch {
    // ignore
  }
}

/**
 * HTTP bağlantılarda cihazın yaklaşık ağ/IP konumunu sessizce sorgular.
 */
export async function fetchApproxNetworkLocation(): Promise<{
  latitude: number;
  longitude: number;
  city?: string;
} | null> {
  if (typeof window === 'undefined' || !navigator.onLine) return null;

  // 1. Önce doğrudan tarayıcıdan HTTPS GeoJS / ipwho.is dene (Mobil veri kullanıcısının gerçek baz istasyonu/ISP IP'sini görür)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch('https://get.geojs.io/v1/ip/geo.json', {
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (res.ok) {
      const d = await res.json();
      const lat = Number(d?.latitude);
      const lon = Number(d?.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        return {
          latitude: lat,
          longitude: lon,
          city: String(d.city || d.region || '').trim() || undefined,
        };
      }
    }
  } catch {
    // ignore
  }

  // 2. Yedek: Kendi sunucumuz üzerinden IP çözümleme
  try {
    const res = await fetch('/api/client-geo');
    if (res.ok) {
      const d = await res.json();
      if (d?.success && Number.isFinite(Number(d.latitude)) && Number.isFinite(Number(d.longitude))) {
        return {
          latitude: Number(d.latitude),
          longitude: Number(d.longitude),
          city: d.city || undefined,
        };
      }
    }
  } catch {
    // ignore
  }

  return null;
}

/**
 * HTTP sunucu (örn. http://81.213.219.69:4000) üzerinde çalışan uygulamada
 * güvenli HTTPS köprüsü (https://plasiyer.vercel.app/konum-al.html) üzerinden
 * cihazın gerçek donanım uydu GPS koordinatını tek tıkla alır!
 */
export function requestSatelliteGpsViaHttpsBridge(
  onSuccess: (fix: SavedGpsFix) => void,
  onError?: (msg: string) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const sid = `gps-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const currentOrigin = window.location.origin;
  const returnUrl = window.location.href.split('?')[0];
  const bridgeUrl = `${CLOUD_HTTPS_ORIGIN}/konum-al.html?sid=${encodeURIComponent(
    sid
  )}&origin=${encodeURIComponent(currentOrigin)}&ret=${encodeURIComponent(returnUrl)}`;

  let resolved = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    window.removeEventListener('message', onMessage);
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  };

  const handleResolved = (lat: number, lon: number, acc: number) => {
    if (resolved) return;
    resolved = true;
    cleanup();
    const fix: SavedGpsFix = {
      latitude: lat,
      longitude: lon,
      accuracy: acc || 15,
      timestamp: Date.now(),
      source: 'bridge',
      label: 'Canlı Uydu GPS',
    };
    saveGpsFixLocal(fix);
    onSuccess(fix);
  };

  const onMessage = (ev: MessageEvent) => {
    const data = ev?.data;
    if (!data || data.type !== 'PLASIYER_GPS_FIX') return;
    if (data.sid && data.sid !== sid) return;
    const lat = Number(data.latitude);
    const lon = Number(data.longitude);
    const acc = Number(data.accuracy || 15);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      handleResolved(lat, lon, acc);
    }
  };

  window.addEventListener('message', onMessage);

  const popup = window.open(
    bridgeUrl,
    'PlasiyerGpsBridge',
    'width=420,height=520,menubar=no,toolbar=no,location=no,status=no'
  );

  if (!popup) {
    // Popup engellendiyse veya tam ekran mobil WebView ise doğrudan aynı sekmede açıp geri döndür
    window.location.href = bridgeUrl;
    return cleanup;
  }

  // Yedek Kanal: window.opener izolasyonu olan mobil tarayıcılar için hem yerel sunucudan hem buluttan /api/gps-relay yokla
  pollTimer = setInterval(async () => {
    if (resolved) return;
    const endpoints = [
      `/api/gps-relay?sid=${encodeURIComponent(sid)}`,
      `${CLOUD_HTTPS_ORIGIN}/api/gps-relay?sid=${encodeURIComponent(sid)}`,
    ];
    for (const ep of endpoints) {
      try {
        const r = await fetch(ep, { cache: 'no-store' });
        if (r.ok) {
          const d = await r.json();
          if (d?.found && Number.isFinite(Number(d.latitude)) && Number.isFinite(Number(d.longitude))) {
            try {
              popup.close();
            } catch {
              // ignore
            }
            handleResolved(Number(d.latitude), Number(d.longitude), Number(d.accuracy || 15));
            return;
          }
        }
      } catch {
        // ignore
      }
    }
  }, 1000);

  timeoutTimer = setTimeout(() => {
    if (!resolved) {
      cleanup();
      if (onError) {
        onError('Uydu GPS yanıt süresi doldu. Haritaya dokunarak da konum seçebilirsiniz.');
      }
    }
  }, 45000);

  return cleanup;
}

export const SIMULATED_LOCATIONS = [
  {
    name: 'Kars Merkez (Saha Başlangıç)',
    latitude: 40.6013,
    longitude: 43.0975,
  },
  {
    name: 'Erzurum Yakutiye Merkez',
    latitude: 39.9055,
    longitude: 41.2658,
  },
  {
    name: 'Erzurum Palandöken Bölgesi',
    latitude: 39.8828,
    longitude: 41.2722,
  },
  {
    name: 'Erzurum Aziziye / Ilıca Bölgesi',
    latitude: 39.9472,
    longitude: 41.1086,
  },
  {
    name: 'Erzurum Oltu / Kuzey Rut Bölgesi',
    latitude: 40.5404,
    longitude: 41.9963,
  },
  {
    name: 'İzmir Merkez Bölgesi',
    latitude: 38.4237,
    longitude: 27.1428,
  },
];
