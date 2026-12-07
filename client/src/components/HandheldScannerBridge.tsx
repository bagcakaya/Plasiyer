import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { X, AlertCircle, CheckCircle2, ShoppingCart } from 'lucide-react';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import { filterProductsForPlasiyer } from '../utils/plasiyerScope';
import { soundNotification } from '../utils/soundNotification';
import { ScannedProductInfoCard } from './ScannedProductInfoCard';
import {
  cleanScannedBarcode,
  dispatchHardwareBarcode,
  findProductByScannedBarcode,
  setGlobalDefaultScanHandler,
} from '../utils/hardwareScannerBus';
import type { Product } from '../types';

export const HandheldScannerBridge: React.FC = () => {
  const {
    isAuthenticated,
    currentUser,
    isCompanyManager,
    canSellOutOfStock,
    userRole,
    cart,
    addToCart,
    setActiveTab,
  } = useApp();

  const rawProducts = useLiveQuery(() => db.products.toArray(), []) || [];
  const products = useMemo(
    () =>
      userRole === 'plasiyer'
        ? filterProductsForPlasiyer(rawProducts, currentUser, isCompanyManager)
        : rawProducts,
    [rawProducts, userRole, currentUser, isCompanyManager, canSellOutOfStock]
  );
  const productsRef = useRef<Product[]>(products);
  productsRef.current = products;

  // Okutulan ama henüz sepete EKLENMEMİŞ ürün (Fiyat + Lokasyon Stok bilgi formu)
  const [scannedProduct, setScannedProduct] = useState<Product | null>(null);
  const [notFoundCode, setNotFoundCode] = useState<string | null>(null);
  const [addedMessage, setAddedMessage] = useState<string | null>(null);

  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEmitRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const scheduleAutoHide = (ms = 4500) => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      setNotFoundCode(null);
      setAddedMessage(null);
    }, ms);
  };

  const handleGlobalScan = (rawCode: string) => {
    const code = cleanScannedBarcode(rawCode);
    if (code.length < 3) return;

    const now = Date.now();
    // Aynı tetik basımında hem keydown hem input olayından çift tetiklenmeyi önle (220ms koruma)
    if (lastEmitRef.current.code === code && now - lastEmitRef.current.at < 220) {
      return;
    }
    lastEmitRef.current = { code, at: now };

    // Önce açık özel bir modal (Barkod Modalı / Teklif / İade) varsa ona ilet
    if (dispatchHardwareBarcode(code)) {
      return;
    }

    if (!isAuthenticated || userRole === 'admin') return;

    const matched = findProductByScannedBarcode(productsRef.current, code);
    if (matched) {
      // Sepete OTOMATİK EKLEMEZ: Fiyat ve lokasyon stok bilgisini gösterir, kullanıcı "Sepete Ekle" derse eklenir
      soundNotification.playBarcodeBeep();
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      setNotFoundCode(null);
      setAddedMessage(null);
      setScannedProduct(matched);
    } else {
      soundNotification.playBarcodeErrorBeep();
      setScannedProduct(null);
      setAddedMessage(null);
      setNotFoundCode(code);
      scheduleAutoHide(4500);
    }
  };

  const handleGlobalScanRef = useRef(handleGlobalScan);
  handleGlobalScanRef.current = handleGlobalScan;

  useEffect(() => {
    setGlobalDefaultScanHandler((code) => handleGlobalScanRef.current(code));
    return () => setGlobalDefaultScanHandler(null);
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;

    let buffer = '';
    let firstKeyAt = 0;
    let lastKeyAt = 0;
    let resetTimer: ReturnType<typeof setTimeout> | null = null;

    const clearBuffer = () => {
      buffer = '';
      firstKeyAt = 0;
      lastKeyAt = 0;
      if (resetTimer) {
        clearTimeout(resetTimer);
        resetTimer = null;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName || '';
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);
      const isDedicatedCapture = target?.getAttribute('data-scanner-capture') === 'true';

      // Özel yakalama inputu kendi onKeyDown/onChange akışını yönetir
      if (isDedicatedCapture) return;

      const now = Date.now();
      const gap = lastKeyAt > 0 ? now - lastKeyAt : 0;

      if (e.key === 'Enter' || e.key === 'Tab' || e.keyCode === 13) {
        const candidate = cleanScannedBarcode(buffer);
        const totalDuration = firstKeyAt > 0 ? now - firstKeyAt : 9999;
        const avgGap = candidate.length > 1 ? totalDuration / candidate.length : 9999;

        // 1) Hiçbir input odaklı değilken gelen barkod + Enter
        // 2) VEYA bir arama/yazı kutusu odaklı olsa bile El Terminali lazer hızında (< 45ms/karakter, >= 6 hane) gelen barkod patlaması
        if (
          (!isEditable && candidate.length >= 4 && totalDuration < 1500) ||
          (isEditable && candidate.length >= 6 && avgGap < 45)
        ) {
          e.preventDefault();
          e.stopPropagation();

          // Eğer odaklı kutuya lazer karakterleri yazıldıysa kutuyu temizle
          if (isEditable && target instanceof HTMLInputElement && target.type === 'text') {
            const curVal = target.value;
            if (curVal.endsWith(candidate) || curVal === candidate) {
              const cleanedVal = curVal.slice(0, Math.max(0, curVal.length - candidate.length));
              const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
                window.HTMLInputElement.prototype,
                'value'
              )?.set;
              if (nativeInputValueSetter) {
                nativeInputValueSetter.call(target, cleanedVal);
                target.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }
          }

          clearBuffer();
          handleGlobalScanRef.current(candidate);
          return;
        }

        clearBuffer();
        return;
      }

      if (e.key && e.key.length === 1) {
        // Önceki tuştan bu yana 95ms'den fazla geçtiyse yeni okuma başlat
        if (lastKeyAt > 0 && gap > 95) {
          buffer = '';
          firstKeyAt = now;
        }
        if (!buffer) {
          firstKeyAt = now;
        }
        buffer += e.key;
        lastKeyAt = now;

        if (resetTimer) clearTimeout(resetTimer);
        resetTimer = setTimeout(clearBuffer, 250);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      clearBuffer();
    };
  }, [isAuthenticated]);


  const handleAddScanned = (quantity: number) => {
    if (!scannedProduct) return;
    addToCart(scannedProduct, quantity);
    const qtyText = quantity.toLocaleString('tr-TR', { maximumFractionDigits: 3 });
    setAddedMessage(`"${scannedProduct.name}" sepete eklendi (${qtyText} ${scannedProduct.unit || 'Adet'})`);
    setScannedProduct(null);
    scheduleAutoHide(3500);
  };

  if (!scannedProduct && !notFoundCode && !addedMessage) return null;

  // Okutulan ürün bilgi formu (Fiyat + Lokasyon Stok) — ekranın üst kısmında açılır, sepete yalnızca kullanıcı onaylarsa eklenir
  if (scannedProduct) {
    return (
      <div
        onClick={() => setScannedProduct(null)}
        className="fixed inset-0 z-[140] bg-slate-950/70 backdrop-blur-sm flex items-start justify-center p-3 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] animate-fadeIn overflow-y-auto"
      >
        <ScannedProductInfoCard
          product={scannedProduct}
          onAdd={handleAddScanned}
          onClose={() => setScannedProduct(null)}
          className="max-w-md"
        />
      </div>
    );
  }

  return (
    <div className="fixed left-3 right-3 bottom-[calc(env(safe-area-inset-bottom,0px)+4.75rem)] md:bottom-5 md:left-auto md:right-6 md:w-[430px] z-[75] animate-fadeIn">
      {notFoundCode ? (
        <div className="bg-rose-600 text-white rounded-2xl p-3.5 shadow-2xl border border-rose-400/50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-extrabold">Barkod Bulunamadı</div>
              <div className="text-[11px] font-mono opacity-90 truncate">{notFoundCode}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setNotFoundCode(null)}
            className="p-1.5 rounded-xl bg-white/15 hover:bg-white/25 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : addedMessage ? (
        <div className="bg-emerald-600 text-white rounded-2xl p-3.5 shadow-2xl border border-emerald-400/50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <div className="text-xs font-extrabold truncate">{addedMessage}</div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {cart.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAddedMessage(null);
                  setActiveTab('cart');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/20 hover:bg-white/30 text-[11px] font-bold transition"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>Sepete Git</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setAddedMessage(null)}
              className="p-1.5 rounded-xl bg-white/15 hover:bg-white/25 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
};