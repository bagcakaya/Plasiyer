/**
 * Ürün Görselleri Kataloğu & Akıllı Kategori Görsel Motoru (ERP12 Entegre)
 * 
 * 1. Özel / Plasiyer Çekimi Fotoğraf (IndexedDB & /uploads/products/): En yüksek öncelik
 * 2. ERP12 Sistem Görseli: İkinci öncelik
 * 3. Yüksek Kaliteli Vektör Kategori Rozeti (SVG): Çevrimdışı garantili, sıfır hatalı, profesyonel
 */

import type React from 'react';
import { resolveMediaAssetUrl } from '../services/apiService';

const svgBadgeCache = new Map<string, string>();

function createCategorySvgBadge(
  title: string,
  category: string,
  c1: string,
  c2: string,
  iconSvg: string,
  variant: 'card' | 'hero' = 'card'
): string {
  const safeTitle = (title || 'Ürün').slice(0, 24).replace(/[<>&"']/g, '');
  const safeCategory = (category || 'Genel').slice(0, 22).replace(/[<>&"']/g, '');
  const cacheKey = `${safeTitle}|${safeCategory}|${c1}|${c2}|${variant}`;
  const cached = svgBadgeCache.get(cacheKey);
  if (cached) return cached;

  const svg =
    variant === 'hero'
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 220" width="480" height="220">
    <defs>
      <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="100%" stop-color="${c2}"/>
      </linearGradient>
      <radialGradient id="glow" cx="50%" cy="42%" r="60%">
        <stop offset="0%" stop-color="rgba(255,255,255,0.22)"/>
        <stop offset="100%" stop-color="rgba(0,0,0,0.18)"/>
      </radialGradient>
      <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
      </pattern>
    </defs>
    <rect width="480" height="220" fill="url(#bgGrad)"/>
    <rect width="480" height="220" fill="url(#glow)"/>
    <rect width="480" height="220" fill="url(#grid)"/>
    <circle cx="240" cy="88" r="38" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.35)" stroke-width="2.2"/>
    <g transform="translate(220, 68) scale(1.65)" stroke="#FFFFFF" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      ${iconSvg}
    </g>
    <text x="240" y="154" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-weight="800" font-size="18" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.4">${safeTitle}</text>
  </svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">
    <defs>
      <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="100%" stop-color="${c2}"/>
      </linearGradient>
      <radialGradient id="glow" cx="50%" cy="35%" r="60%">
        <stop offset="0%" stop-color="rgba(255,255,255,0.22)"/>
        <stop offset="100%" stop-color="rgba(0,0,0,0.15)"/>
      </radialGradient>
      <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
      </pattern>
    </defs>
    
    <!-- Arka Plan -->
    <rect width="400" height="300" fill="url(#bgGrad)"/>
    <rect width="400" height="300" fill="url(#glow)"/>
    <rect width="400" height="300" fill="url(#grid)"/>
    
    <!-- İkon Dairesi -->
    <circle cx="200" cy="115" r="48" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.35)" stroke-width="2.5"/>
    <g transform="translate(176, 91) scale(2)" stroke="#FFFFFF" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      ${iconSvg}
    </g>

    <!-- Başlık ve Kategori Metni -->
    <text x="200" y="195" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-weight="800" font-size="20" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.5">${safeTitle}</text>
    <text x="200" y="222" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-weight="600" font-size="12" fill="rgba(255,255,255,0.85)" text-anchor="middle">${safeCategory}</text>

    <!-- Kamera Aksiyon Rozeti -->
    <g transform="translate(115, 244)">
      <rect width="170" height="30" rx="15" fill="rgba(0,0,0,0.35)" stroke="rgba(255,255,255,0.3)" stroke-width="1.2"/>
      <circle cx="22" cy="15" r="4" fill="none" stroke="#FFFFFF" stroke-width="1.5"/>
      <path d="M16 11 L18 9 L26 9 L28 11 L31 11 A 2 2 0 0 1 33 13 L33 19 A 2 2 0 0 1 31 21 L13 21 A 2 2 0 0 1 11 19 L11 13 A 2 2 0 0 1 13 11 Z" fill="none" stroke="#FFFFFF" stroke-width="1.5"/>
      <text x="100" y="19" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-weight="700" font-size="11" fill="#FFFFFF" text-anchor="middle">Fotoğraf Çek / Yükle</text>
    </g>
  </svg>`;

  const encoded = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  if (svgBadgeCache.size > 600) {
    svgBadgeCache.clear();
  }
  svgBadgeCache.set(cacheKey, encoded);
  return encoded;
}

// Standart Paket / Kutu Vektör İkonu (Görsel-3 ile birebir uyumlu evrensel ürün yer tutucusu)
const PACKAGE_ICON_SVG =
  '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>';

/**
 * Ürün görselini döndürür.
 * 1. Eğer ürünün kendi fotoğrafı varsa (IndexedDB data URL, sunucu /uploads/, ERP12 RESIM veya harici URL), onu döner.
 * 2. Yoksa, sektör bağımsız kurumsal koyu-antrasit kutu rozeti (Görsel-3) üzerinde ürünün kendi adını ve stok grubunu üretir.
 */
export function getProductImageUrl(
  productName: string,
  categoryName = '',
  existingImage?: string,
  variant: 'card' | 'hero' = 'card'
): string {
  // 1. Mevcut veya yüklenen gerçek fotoğraf kontrolü (Yerel köprü aktifse doğrudan localhost:4000 üzerinden hızlı sunum + Mobil boyut optimizasyonu)
  if (
    existingImage &&
    (existingImage.startsWith('data:') ||
      existingImage.startsWith('/') ||
      existingImage.startsWith('http'))
  ) {
    let resolved = resolveMediaAssetUrl(existingImage) || existingImage;
    if (resolved.includes('/api/products/erp-image/') && !resolved.includes('w=')) {
      const targetW = variant === 'hero' ? 480 : 240;
      resolved += (resolved.includes('?') ? '&' : '?') + `w=${targetW}`;
    }
    return resolved;
  }

  // 2. Görseli olmayan tüm ürünlerde (Donanım, Yazılım, Gıda, Hırdavat vb.) Görsel-3'teki standart kurumsal görünüm
  const cleanTitle = (productName || 'Ürün').trim();
  const maxTitleLen = variant === 'hero' ? 26 : 20;
  const displayTitle =
    cleanTitle.length > maxTitleLen
      ? cleanTitle.substring(0, maxTitleLen).trimEnd() + '...'
      : cleanTitle;
  const cleanCategory = (categoryName || '').trim() || 'Genel';

  return createCategorySvgBadge(
    displayTitle,
    cleanCategory,
    '#334155',
    '#1e293b',
    PACKAGE_ICON_SVG,
    variant
  );
}

export function handleProductImageError(
  e: React.SyntheticEvent<HTMLImageElement>,
  fallbackUrl: string,
  fallbackClassName?: string
): void {
  const target = e.currentTarget;
  const currentSrc = target.src || '';

  // 1. Yerel köprüden (localhost:4000) yüklenemediyse bulut '/api/' uç noktasına geç
  if (
    (currentSrc.startsWith('http://localhost:') || currentSrc.startsWith('http://127.0.0.1:')) &&
    currentSrc.includes('/api/') &&
    !target.dataset.cloudFallback
  ) {
    target.dataset.cloudFallback = '1';
    const apiIdx = currentSrc.indexOf('/api/');
    if (apiIdx >= 0) {
      target.src = currentSrc.slice(apiIdx);
      return;
    }
  }

  // 2. Bulut veya mobil 4.5G ağ yoğunluğunda kademeli jitter ile 4 kez yeniden dene
  const retryCount = Number(target.dataset.retryCount || '0');
  if (currentSrc.includes('/api/products/erp-image/') && retryCount < 4) {
    const nextRetry = retryCount + 1;
    target.dataset.retryCount = String(nextRetry);
    const baseClean = currentSrc.replace(/([?&])r=\d+/g, '');
    const sep = baseClean.includes('?') ? '&' : '?';
    const retryUrl = `${baseClean}${sep}r=${nextRetry}`;
    const delayMs = nextRetry * 550 + Math.floor(Math.random() * 450);
    setTimeout(() => {
      if (target) {
        target.src = retryUrl;
      }
    }, delayMs);
    return;
  }

  // 3. Yedek kategori vektör rozetine düş
  if (target.src !== fallbackUrl) {
    target.src = fallbackUrl;
    if (fallbackClassName) {
      target.className = fallbackClassName;
    }
  }
}
