import type { Product } from '../types';

export type BarcodeInterceptor = (scannedCode: string) => boolean;

const interceptors: BarcodeInterceptor[] = [];
let globalDefaultHandler: ((code: string) => void) | null = null;

export function setGlobalDefaultScanHandler(fn: ((code: string) => void) | null): void {
  globalDefaultHandler = fn;
}

export function triggerGlobalBarcodeScan(rawCode: string): void {
  const code = cleanScannedBarcode(rawCode);
  if (!code) return;
  if (globalDefaultHandler) {
    globalDefaultHandler(code);
  }
}

export function cleanScannedBarcode(raw: string): string {
  return String(raw || '')
    .replace(/[\x00-\x1F\x7F]/g, '')
    .trim();
}

export function findProductByScannedBarcode(
  products: Product[],
  rawCode: string
): Product | undefined {
  const code = cleanScannedBarcode(rawCode);
  if (!code) return undefined;
  const lower = code.toLowerCase();
  const strippedLeadingZero = code.startsWith('0') ? code.slice(1) : `0${code}`;

  return (
    products.find(
      (p) =>
        (p.barcode && p.barcode.trim() === code) ||
        (p.code && p.code.trim().toLowerCase() === lower)
    ) ||
    products.find(
      (p) =>
        p.barcode &&
        /^\d+$/.test(code) &&
        p.barcode.trim() === strippedLeadingZero
    )
  );
}

/**
 * Açık olan özel pencereler (Barkod Modalı, Teklif Modalı, İade Modalı vb.)
 * kendi açık oldukları süre boyunca El Terminali lazer okumalarını yakalayabilir.
 */
export function registerHardwareBarcodeInterceptor(fn: BarcodeInterceptor): () => void {
  interceptors.push(fn);
  return () => {
    const idx = interceptors.lastIndexOf(fn);
    if (idx !== -1) interceptors.splice(idx, 1);
  };
}

export function dispatchHardwareBarcode(rawCode: string): boolean {
  const code = cleanScannedBarcode(rawCode);
  if (code.length < 3) return false;

  // En üstteki açık pencereden başlayarak kontrol et
  for (let i = interceptors.length - 1; i >= 0; i--) {
    try {
      if (interceptors[i](code)) {
        return true;
      }
    } catch {
      // ignore interceptor error
    }
  }
  return false;
}
