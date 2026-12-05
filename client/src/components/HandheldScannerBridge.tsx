import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ScanBarcode,
  Plus,
  Minus,
  Trash2,
  ShoppingCart,
  X,
  AlertCircle,
  Package,
} from 'lucide-react';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import { resolveMediaAssetUrl } from '../services/apiService';
import { filterProductsForPlasiyer } from '../utils/plasiyerScope';
import { soundNotification } from '../utils/soundNotification';
import { ColoredBarcode } from './ColoredBarcode';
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
    isQuoteSelectMode,
    userRole,
    cart,
    addToCart,
    updateCartItemQuantity,
    removeFromCart,
    calculateCustomerPrice,
    selectedCustomer,
    currentCustomerUser,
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

  const [scannedProduct, setScannedProduct] = useState<Product | null>(null);
  const [notFoundCode, setNotFoundCode] = useState<string | null>(null);
  const [outOfStockMessage, setOutOfStockMessage] = useState<string | null>(null);
  const [qtyDraft, setQtyDraft] = useState<string | null>(null);
  const [isEditingQty, setIsEditingQty] = useState<boolean>(false);

  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEmitRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const scheduleAutoHide = (ms = 8500) => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      setScannedProduct(null);
      setNotFoundCode(null);
      setOutOfStockMessage(null);
      setQtyDraft(null);
    }, ms);
  };

  useEffect(() => {
    if (isEditingQty && hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
    } else if (!isEditingQty && (scannedProduct || notFoundCode || outOfStockMessage)) {
      scheduleAutoHide(7500);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditingQty]);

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
      if (
        (matched.stockQuantity ?? 0) <= 0 &&
        !isQuoteSelectMode &&
        !canSellOutOfStock
      ) {
        soundNotification.playBarcodeErrorBeep();
        setScannedProduct(null);
        setNotFoundCode(null);
        setOutOfStockMessage(`"${matched.name}" stokta bulunmuyor (Stoksuz satış yetkisi kapalı)`);
        scheduleAutoHide(4500);
        return;
      }

      soundNotification.playBarcodeBeep();
      const existingInCart =
        cart.find((i) => i.productId === matched.id && !i.isGift)?.quantity || 0;
      if (existingInCart <= 0) {
        addToCart(matched, 1);
      }
      setNotFoundCode(null);
      setOutOfStockMessage(null);
      setQtyDraft(null);
      setScannedProduct(matched);
      scheduleAutoHide(8500);
    } else {
      soundNotification.playBarcodeErrorBeep();
      setScannedProduct(null);
      setOutOfStockMessage(null);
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

  if (!scannedProduct && !notFoundCode && !outOfStockMessage) return null;

  const activeCustomer = userRole === 'customer' ? currentCustomerUser : selectedCustomer;
  const inCartItem = scannedProduct
    ? cart.find((c) => c.productId === scannedProduct.id && !c.isGift)
    : undefined;
  const currentQty = inCartItem?.quantity || 0;
  const priceInfo = scannedProduct
    ? calculateCustomerPrice(scannedProduct, activeCustomer)
    : null;
  const imgUrl = scannedProduct?.image
    ? scannedProduct.image.startsWith('data:')
      ? scannedProduct.image
      : resolveMediaAssetUrl(scannedProduct.image) || scannedProduct.image
    : undefined;

  return (
    <div className="fixed left-3 right-3 bottom-[calc(env(safe-area-inset-bottom,0px)+4.75rem)] md:bottom-5 md:left-auto md:right-6 md:w-[430px] z-[75] animate-fadeIn">
      {outOfStockMessage ? (
        <div className="bg-amber-600 text-white rounded-2xl p-3.5 shadow-2xl border border-amber-400/50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-extrabold">Stokta Bulunmuyor • Satışa Kapalı</div>
              <div className="text-[11px] opacity-95 truncate">{outOfStockMessage}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOutOfStockMessage(null)}
            className="p-1.5 rounded-xl bg-white/15 hover:bg-white/25 transition shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : notFoundCode ? (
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
      ) : scannedProduct && priceInfo ? (
        <div className="bg-slate-900 text-white rounded-2xl p-3.5 shadow-2xl border border-emerald-500/50 space-y-2.5">
          {/* Üst Bilgi Başlığı */}
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-extrabold text-emerald-400">
              <ScanBarcode className="w-3.5 h-3.5" />
              <span>Barkod Okundu • Sepete Eklendi</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setScannedProduct(null);
                setQtyDraft(null);
              }}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
              title="Kapat"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Ürün Bilgisi + Miktar (+ / - ve Elle Giriş) */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-12 h-12 rounded-xl bg-white border border-slate-700 flex items-center justify-center overflow-hidden shrink-0">
                {imgUrl ? (
                  <img
                    src={imgUrl}
                    alt={scannedProduct.name}
                    className="w-full h-full object-contain p-0.5"
                  />
                ) : (
                  <Package className="w-5 h-5 text-slate-400" />
                )}
              </div>

              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-extrabold text-white truncate">
                  {scannedProduct.name}
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-xs font-extrabold text-emerald-400">
                    {priceInfo.customerPrice.toLocaleString('tr-TR', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}{' '}
                    ₺
                  </span>
                  {scannedProduct.barcode ? (
                    <ColoredBarcode
                      value={scannedProduct.barcode}
                      darkSurface
                      className="text-[11px] truncate"
                    />
                  ) : (
                    <span className="text-[10px] font-mono text-slate-400 truncate">
                      {scannedProduct.code}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* + / - ve Elle Yazılabilir Miktar Kutusu */}
            <div className="inline-flex items-center rounded-xl border-2 border-emerald-500 bg-slate-800 overflow-hidden shrink-0">
              <button
                type="button"
                onClick={() => {
                  setQtyDraft(null);
                  if (currentQty <= 1) {
                    removeFromCart(scannedProduct.id);
                    setScannedProduct(null);
                  } else {
                    updateCartItemQuantity(
                      scannedProduct.id,
                      Number((currentQty - 1).toFixed(4))
                    );
                    scheduleAutoHide(8500);
                  }
                }}
                className="w-8 h-9 flex items-center justify-center bg-slate-800 hover:bg-slate-700 text-white transition active:scale-95"
                title={currentQty <= 1 ? 'Sepetten Çıkar' : 'Azalt (-)'}
              >
                {currentQty <= 1 ? (
                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                ) : (
                  <Minus className="w-3.5 h-3.5" />
                )}
              </button>

              <input
                type="text"
                inputMode="decimal"
                value={qtyDraft !== null ? qtyDraft : String(currentQty)}
                onFocus={(e) => {
                  setIsEditingQty(true);
                  e.currentTarget.select();
                }}
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^0-9.,]/g, '');
                  setQtyDraft(raw);
                  const parsed = parseFloat(raw.replace(',', '.'));
                  if (Number.isFinite(parsed) && parsed > 0) {
                    if (currentQty === 0) {
                      addToCart(scannedProduct, Number(parsed.toFixed(4)));
                    } else {
                      updateCartItemQuantity(scannedProduct.id, Number(parsed.toFixed(4)));
                    }
                  }
                }}
                onBlur={() => {
                  setIsEditingQty(false);
                  if (qtyDraft !== null) {
                    const parsed = parseFloat(qtyDraft.replace(',', '.'));
                    if (qtyDraft.trim() === '0' || (Number.isFinite(parsed) && parsed <= 0)) {
                      removeFromCart(scannedProduct.id);
                      setScannedProduct(null);
                    }
                    setQtyDraft(null);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                className="w-12 h-9 text-center text-xs sm:text-sm font-extrabold text-emerald-300 bg-slate-900/70 focus:outline-none focus:bg-slate-900"
                aria-label="Miktar"
              />

              <button
                type="button"
                onClick={() => {
                  setQtyDraft(null);
                  if (currentQty === 0) {
                    addToCart(scannedProduct, 1);
                  } else {
                    updateCartItemQuantity(
                      scannedProduct.id,
                      Number((currentQty + 1).toFixed(4))
                    );
                  }
                  scheduleAutoHide(8500);
                }}
                className="w-8 h-9 flex items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white transition active:scale-95"
                title="Artır (+)"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Alt Kısayol: Sepete Git */}
          {cart.length > 0 && (
            <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-[11px]">
              <span className="text-slate-400">
                Sepette toplam <strong className="text-white">{cart.length} çeşit</strong> ürün var
              </span>
              <button
                type="button"
                onClick={() => {
                  setScannedProduct(null);
                  setActiveTab('cart');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition active:scale-95"
              >
                <ShoppingCart className="w-3 h-3" />
                <span>Sepete Git</span>
              </button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
