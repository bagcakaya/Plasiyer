import type { VisitRecord, Customer, NavigationApp } from '../types';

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
      // Mobil cihazda Yandex Navigasyon uygulaması varsa direkt açılır, yoksa web harita
      return `https://yandex.com.tr/harita/?rtext=~${lat}%2C${lon}&rtt=auto`;
  }
}

/**
 * Günlük rut ziyaretlerini plasiyerin anlık konumuna en yakın olandan başlayarak optimize eder (En Yakın Komşu / Greedy Route).
 */
export function sortVisitsByProximity(
  visits: VisitRecord[],
  customerMap: Map<string, Customer>,
  currentLat: number,
  currentLon: number
): VisitRecord[] {
  // Tamamlanmış veya iptal edilmişleri mevcut sıralarında koru
  const completed = visits.filter(v => v.status === 'completed' || v.status === 'skipped');
  const activeAndPending = visits.filter(v => v.status !== 'completed' && v.status !== 'skipped');

  // Bekleyenleri açgözlü (greedy nearest neighbor) yöntemi ile sırala
  const sortedPending: VisitRecord[] = [];
  const pool = [...activeAndPending];
  let curLat = currentLat;
  let curLon = currentLon;

  while (pool.length > 0) {
    let bestIndex = 0;
    let minDistance = Infinity;

    for (let i = 0; i < pool.length; i++) {
      const cust = customerMap.get(pool[i].customerId);
      if (cust && cust.latitude && cust.longitude) {
        const d = calculateDistanceMeters(curLat, curLon, cust.latitude, cust.longitude);
        if (d < minDistance) {
          minDistance = d;
          bestIndex = i;
        }
      }
    }

    const nextVisit = pool.splice(bestIndex, 1)[0];
    sortedPending.push(nextVisit);
    const nextCust = customerMap.get(nextVisit.customerId);
    if (nextCust && nextCust.latitude && nextCust.longitude) {
      curLat = nextCust.latitude;
      curLon = nextCust.longitude;
    }
  }

  // Önce aktif/bekleyen sıralı liste, ardından tamamlananlar
  return [...sortedPending, ...completed];
}

/**
 * Türkiye İl, İlçe ve ERP12 Rut Bölge Kodu Koordinat Çözücüsü
 * (HTTP bağlantıda veya GPS sinyali yokken İstanbul yerine firmanın / rutun gerçek şehrini gösterir)
 */
const TURKEY_REGION_COORDS: Record<string, [number, number]> = {
  // Doğu Anadolu & Karadeniz Öncelikli İl/İlçe ve ERP12 Rut Kısaltmaları
  ERZURUM: [39.9055, 41.2658],
  ERZ: [39.9055, 41.2658],
  YAKUTIYE: [39.9055, 41.2658],
  PALANDOKEN: [39.8828, 41.2722],
  AZIZIYE: [39.9472, 41.1086],
  ILICA: [39.9472, 41.1086],
  OLTU: [40.5404, 41.9963],
  OLT: [40.5404, 41.9963],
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
  ERZINCAN: [39.7500, 39.5000],
  ERZC: [39.7500, 39.5000],
  TERCAN: [39.7783, 40.3869],
  TER: [39.7783, 40.3869],
  CAYIRLI: [39.8053, 40.0369],
  UZUMLU: [39.7081, 39.7011],
  KARS: [40.6013, 43.0975],
  SARIKAMIS: [40.3381, 42.5731],
  KAGIZMAN: [40.1558, 43.1336],
  ARTVIN: [41.1828, 41.8183],
  YUSUFELI: [40.8203, 41.5450],
  ARDAHAN: [41.1105, 42.7022],
  IGDIR: [39.9237, 44.0450],
  AGRI: [39.7191, 43.0503],
  DOGUBAYAZIT: [39.5469, 44.0842],
  PATNOS: [39.2189, 42.8556],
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
  DIYARBAKIR: [37.9144, 40.2306],
  GAZIANTEP: [37.0662, 37.3833],
  SANLIURFA: [37.1591, 38.7969],
  MARDIN: [37.3212, 40.7245],
  BATMAN: [37.8812, 41.1351],
  SIIRT: [37.9333, 41.9500],
  SIRNAK: [37.5164, 42.4611],
  HAKKARI: [37.5833, 43.7333],
  ADANA: [37.0000, 35.3213],
  ANKARA: [39.9334, 32.8597],
  ANTALYA: [36.8969, 30.7133],
  AYDIN: [37.8560, 27.8416],
  BALIKESIR: [39.6484, 27.8826],
  BURSA: [40.1885, 29.0610],
  CANAKKALE: [40.1553, 26.4142],
  DENIZLI: [37.7765, 29.0864],
  EDIRNE: [41.6818, 26.5623],
  ESKISEHIR: [39.7767, 30.5206],
  GIRESUN: [40.9128, 38.3895],
  HATAY: [36.4018, 36.3498],
  ISPARTA: [37.7648, 30.5566],
  MERSIN: [36.8121, 34.6415],
  ISTANBUL: [41.0082, 28.9784],
  IZMIR: [38.4237, 27.1428],
  KAHRAMANMARAS: [37.5858, 36.9371],
  KAYSERI: [38.7312, 35.4787],
  KOCAELI: [40.8533, 29.8815],
  KONYA: [37.8746, 32.4932],
  KUTAHYA: [39.4167, 29.9833],
  MANISA: [38.6191, 27.4289],
  MUGLA: [37.2153, 28.3636],
  ORDU: [40.9839, 37.8764],
  SAKARYA: [40.7569, 30.3783],
  SAMSUN: [41.2867, 36.3300],
  SINOP: [42.0231, 35.1531],
  TEKIRDAG: [40.9833, 27.5167],
  TOKAT: [40.3167, 36.5500],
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

export function resolveTurkishCoordsFromText(
  ...candidates: Array<string | undefined | null>
): { latitude: number; longitude: number; matchedLabel: string } | null {
  for (const raw of candidates) {
    const norm = normalizeAsciiUpper(raw);
    if (!norm) continue;
    if (TURKEY_REGION_COORDS[norm]) {
      const [latitude, longitude] = TURKEY_REGION_COORDS[norm];
      return { latitude, longitude, matchedLabel: String(raw || '').trim() };
    }
    const tokens = norm.split(/[\s\-_/.,()]+/).filter((t) => t.length >= 3);
    // Önce en spesifik (ilçe) eşleşmesini bulmak için sondan başa veya tam token kontrol et
    for (let i = tokens.length - 1; i >= 0; i--) {
      const tok = tokens[i];
      if (TURKEY_REGION_COORDS[tok]) {
        const [latitude, longitude] = TURKEY_REGION_COORDS[tok];
        return { latitude, longitude, matchedLabel: String(raw || '').trim() };
      }
    }
  }
  return null;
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
    const label = [issuer?.district, issuer?.city].filter(Boolean).join(' / ') || fromIssuer.matchedLabel;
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

  // Varsayılan Merkez: Erzurum
  return {
    latitude: 39.9055,
    longitude: 41.2658,
    label: 'Erzurum Merkez',
  };
}

export const SIMULATED_LOCATIONS = [
  {
    name: 'Erzurum Yakutiye Merkez (Saha Başlangıç)',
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
];
