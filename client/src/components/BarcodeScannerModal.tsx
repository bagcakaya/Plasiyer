import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  X,
  Camera,
  Flashlight,
  AlertCircle,
  RefreshCw,
  Keyboard,
  CheckCircle2,
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  Repeat,
  Sparkles,
  ScanBarcode,
  Package,
} from 'lucide-react';
import { soundNotification } from '../utils/soundNotification';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import type { Product } from '../types';
import { useApp } from '../context/AppContext';
import { resolveMediaAssetUrl } from '../services/apiService';
import { filterProductsForPlasiyer } from '../utils/plasiyerScope';
import {
  cleanScannedBarcode,
  findProductByScannedBarcode,
  registerHardwareBarcodeInterceptor,
} from '../utils/hardwareScannerBus';

interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScan?: (scannedCode: string, matchedProduct?: Product) => void;
  selectOnly?: boolean;
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  isOpen,
  onClose,
  onScan,
  selectOnly = false,
}) => {
  const {
    cart,
    addToCart,
    updateCartItemQuantity,
    removeFromCart,
    calculateCustomerPrice,
    selectedCustomer,
    currentCustomerUser,
    currentUser,
    isCompanyManager,
    canSellOutOfStock,
    isQuoteSelectMode,
    userRole,
    setActiveTab,
  } = useApp();

  const [scanMode, setScanMode] = useState<'camera' | 'handheld'>('camera');
  const [hasCameraDevice, setHasCameraDevice] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(true);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [hasTorch, setHasTorch] = useState<boolean>(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');

  // Seri (Sürekli) Okuma Modu vs Tekli Okuma Modu
  const [continuousMode, setContinuousMode] = useState<boolean>(true);

  // Son okunan ürün ve miktar taslağı
  const [lastScannedProduct, setLastScannedProduct] = useState<Product | null>(null);
  const [scanStatusMessage, setScanStatusMessage] = useState<string | null>(null);
  const [showManualInput, setShowManualInput] = useState<boolean>(false);
  const [manualCode, setManualCode] = useState<string>('');
  const [qtyDraft, setQtyDraft] = useState<string | null>(null);
  const [isEditingQty, setIsEditingQty] = useState<boolean>(false);

  // El Terminali donanım okuyucu yakalama kutusu (inputMode="none" -> sanal klavye açılmaz!)
  const [wedgeBuffer, setWedgeBuffer] = useState<string>('');
  const wedgeInputRef = useRef<HTMLInputElement | null>(null);
  const wedgeAutoSubmitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScanTimestampRef = useRef<number>(0);
  const lastScannedCodeRef = useRef<string>('');
  const readerElementId = 'barcode-camera-reader';

  const rawProducts = useLiveQuery(() => db.products.toArray(), []) || [];
  const products = useMemo(
    () =>
      !selectOnly && userRole === 'plasiyer'
        ? filterProductsForPlasiyer(rawProducts, currentUser, isCompanyManager)
        : rawProducts,
    [rawProducts, selectOnly, userRole, currentUser, isCompanyManager, canSellOutOfStock]
  );
  const productsRef = useRef<Product[]>(products);
  productsRef.current = products;

  const activeCustomer = userRole === 'customer' ? currentCustomerUser : selectedCustomer;

  const stopScanner = async () => {
    if (scannerRef.current) {
      try {
        if (scannerRef.current.isScanning) {
          await scannerRef.current.stop();
        }
        await scannerRef.current.clear();
      } catch (err) {
        console.warn('Scanner stop error:', err);
      } finally {
        scannerRef.current = null;
      }
    }
  };

  // Barkod Çözümlendiğinde (Hem Kamera hem El Terminali Lazer Okuyucu ortak kullanır)
  const handleDecodedBarcode = (rawCode: string, fromHardware = false) => {
    const code = cleanScannedBarcode(rawCode);
    if (!code) return;

    const now = Date.now();
    // Kamera aynı kareyi üst üste okumasın diye 1.2s koruma; El Terminali fiziksel tetikte ise her basışta okusun (180ms)
    const minInterval = fromHardware ? 180 : 1200;
    if (code === lastScannedCodeRef.current && now - lastScanTimestampRef.current < minInterval) {
      return;
    }

    lastScanTimestampRef.current = now;
    lastScannedCodeRef.current = code;

    const matched = findProductByScannedBarcode(productsRef.current, code);

    if (matched) {
      if (
        !selectOnly &&
        (matched.stockQuantity ?? 0) <= 0 &&
        !isQuoteSelectMode &&
        !canSellOutOfStock
      ) {
        soundNotification.playBarcodeErrorBeep();
        setLastScannedProduct(null);
        setScanStatusMessage(`"${matched.name}" stokta bulunmuyor (Stoksuz satış yetkisi kapalı)!`);
        return;
      }

      soundNotification.playBarcodeBeep();
      setLastScannedProduct(matched);
      setQtyDraft(null);
      setScanStatusMessage(`"${matched.name}" eklendi!`);

      if (!selectOnly) {
        addToCart(matched, 1);
      }

      if (onScan) {
        onScan(code, matched);
      }

      if (selectOnly || !continuousMode) {
        stopScanner().finally(onClose);
      }
    } else {
      soundNotification.playBarcodeErrorBeep();
      setLastScannedProduct(null);
      setScanStatusMessage(`Barkod Bulunamadı: ${code}`);
    }
  };

  const handleDecodedRef = useRef(handleDecodedBarcode);
  handleDecodedRef.current = handleDecodedBarcode;

  const startScanner = async () => {
    setIsInitializing(true);
    setErrorMessage(null);

    try {
      await stopScanner();

      // Önce cihazda kamera var mı kontrol et; kamera yoksa hata vermek yerine doğrudan El Terminali Moduna geç!
      let camerasAvailable = false;
      if (
        typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function'
      ) {
        try {
          const cams = await Html5Qrcode.getCameras();
          camerasAvailable = Array.isArray(cams) && cams.length > 0;
        } catch {
          camerasAvailable = false;
        }
      }

      if (!camerasAvailable) {
        setHasCameraDevice(false);
        setScanMode('handheld');
        setIsInitializing(false);
        return;
      }

      setHasCameraDevice(true);

      const html5QrCode = new Html5Qrcode(readerElementId, {
        formatsToSupport: [
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.QR_CODE,
        ],
        verbose: false,
      });

      scannerRef.current = html5QrCode;

      await html5QrCode.start(
        { facingMode },
        {
          fps: 20,
          qrbox: { width: 280, height: 180 },
          aspectRatio: 1.0,
        },
        (decodedText) => {
          handleDecodedRef.current(decodedText, false);
        },
        () => {}
      );

      try {
        const capabilities = html5QrCode.getRunningTrackCapabilities();
        if ((capabilities as any)?.torch) {
          setHasTorch(true);
        }
      } catch {
        setHasTorch(false);
      }

      setIsInitializing(false);
    } catch {
      // Kamera açılamazsa (El Terminali veya HTTP ortamı) hata göstermek yerine doğrudan El Terminali Okuyucu Modunu aç!
      setHasCameraDevice(false);
      setScanMode('handheld');
      setIsInitializing(false);
      setErrorMessage(null);
    }
  };

  // El Terminali modundayken sanal klavye açmayan yakalama inputunu odakta tut
  useEffect(() => {
    if (!isOpen || scanMode !== 'handheld' || showManualInput || isEditingQty) return;
    const focusCapture = () => {
      wedgeInputRef.current?.focus({ preventScroll: true });
    };
    focusCapture();
    const id = setInterval(() => {
      if (
        document.activeElement !== wedgeInputRef.current &&
        !showManualInput &&
        !isEditingQty
      ) {
        focusCapture();
      }
    }, 600);
    return () => clearInterval(id);
  }, [isOpen, scanMode, showManualInput, isEditingQty]);

  // Global donanım barkod okuyucu yakalayıcısına kaydol
  useEffect(() => {
    if (!isOpen) return;
    return registerHardwareBarcodeInterceptor((code) => {
      handleDecodedRef.current(code, true);
      return true;
    });
  }, [isOpen]);

  const toggleTorch = async () => {
    if (!scannerRef.current || !hasTorch) return;
    try {
      const nextTorch = !torchOn;
      await scannerRef.current.applyVideoConstraints({
        advanced: [{ torch: nextTorch } as any],
      });
      setTorchOn(nextTorch);
    } catch (err) {
      console.warn('Torch error:', err);
    }
  };

  const toggleCameraFacing = async () => {
    const newFacing = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(newFacing);
    setIsInitializing(true);
    await stopScanner();
    setTimeout(() => {
      startScanner();
    }, 200);
  };

  const switchMode = async (nextMode: 'camera' | 'handheld') => {
    if (nextMode === scanMode) return;
    setErrorMessage(null);
    if (nextMode === 'handheld') {
      await stopScanner();
      setIsInitializing(false);
      setScanMode('handheld');
    } else {
      setScanMode('camera');
      startScanner();
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    handleDecodedBarcode(manualCode.trim(), true);
    setManualCode('');
    setShowManualInput(false);
  };

  useEffect(() => {
    if (isOpen) {
      setScanMode('camera');
      startScanner();
    } else {
      stopScanner();
      setLastScannedProduct(null);
      setScanStatusMessage(null);
      setQtyDraft(null);
      setWedgeBuffer('');
    }

    return () => {
      stopScanner();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  const inCartQty = lastScannedProduct
    ? cart.find((i) => i.productId === lastScannedProduct.id && !i.isGift)?.quantity || 0
    : 0;

  const priceInfo = lastScannedProduct
    ? calculateCustomerPrice(lastScannedProduct, activeCustomer)
    : null;

  const scannedImg = lastScannedProduct?.image
    ? lastScannedProduct.image.startsWith('data:')
      ? lastScannedProduct.image
      : resolveMediaAssetUrl(lastScannedProduct.image) || lastScannedProduct.image
    : undefined;

  return (
    <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col justify-between p-3 sm:p-5 select-none">
      {/* Üst Bar & Kontroller */}
      <div className="flex items-center justify-between text-white z-20 gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-emerald-600 flex items-center justify-center shadow-lg shadow-emerald-600/30">
            {scanMode === 'handheld' ? (
              <ScanBarcode className="w-4 h-4 text-white" />
            ) : (
              <Camera className="w-4 h-4 text-white" />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-sm">
                {scanMode === 'handheld' ? 'El Terminali Okuyucu' : 'Barkod Okuyucu'}
              </span>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  continuousMode
                    ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    : 'bg-blue-500/20 text-blue-400'
                }`}
              >
                {continuousMode ? 'Seri Okuma' : 'Tekli Okuma'}
              </span>
            </div>
          </div>
        </div>

        {/* Sağ Kontroller */}
        <div className="flex items-center gap-1.5">
          {/* Kamera / El Terminali Geçişi */}
          {hasCameraDevice && (
            <button
              type="button"
              onClick={() => switchMode(scanMode === 'handheld' ? 'camera' : 'handheld')}
              className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 flex items-center gap-1 transition"
            >
              {scanMode === 'handheld' ? (
                <>
                  <Camera className="w-3.5 h-3.5 text-sky-400" />
                  <span>Kamera</span>
                </>
              ) : (
                <>
                  <ScanBarcode className="w-3.5 h-3.5 text-emerald-400" />
                  <span>El Terminali</span>
                </>
              )}
            </button>
          )}

          {/* Sürekli Okuma Modu */}
          <button
            type="button"
            onClick={() => setContinuousMode(!continuousMode)}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1 border ${
              continuousMode
                ? 'bg-emerald-600 text-white border-emerald-500 shadow-md shadow-emerald-600/30'
                : 'bg-slate-800 text-slate-300 border-slate-700'
            }`}
            title="Seri Tarama Modunu Aç/Kapat"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Seri Mod</span>
          </button>

          {scanMode === 'camera' && (
            <button
              type="button"
              onClick={toggleCameraFacing}
              className="p-2 rounded-xl bg-slate-800/90 text-slate-300 hover:text-white border border-slate-700/80 transition"
              title="Kamera Değiştir"
            >
              <Repeat className="w-4 h-4" />
            </button>
          )}

          {scanMode === 'camera' && hasTorch && (
            <button
              type="button"
              onClick={toggleTorch}
              className={`p-2 rounded-xl border transition ${
                torchOn
                  ? 'bg-amber-400 text-slate-900 border-amber-300 shadow-md shadow-amber-400/40'
                  : 'bg-slate-800/90 text-white border-slate-700/80'
              }`}
              title="Flaş Aç / Kapat"
            >
              <Flashlight className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => stopScanner().finally(onClose)}
            className="p-2 rounded-xl bg-slate-800/90 text-slate-300 hover:text-rose-400 border border-slate-700/80 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Orta Alan: Kamera Vizörü VEYA Kamerasız El Terminali Lazer Dinleme Ekranı */}
      <div className="relative flex-1 flex items-center justify-center overflow-hidden my-3 rounded-3xl bg-slate-950 border border-slate-800 shadow-2xl">
        <div
          id={readerElementId}
          className={`w-full max-w-sm rounded-3xl overflow-hidden ${
            scanMode === 'handheld' ? 'hidden' : ''
          }`}
        />

        {scanMode === 'handheld' ? (
          <div
            onClick={() => wedgeInputRef.current?.focus({ preventScroll: true })}
            className="flex flex-col items-center justify-center text-center p-6 max-w-sm mx-auto space-y-4 cursor-pointer"
          >
            {/* Sanal klavye açmayan (inputMode="none") donanım okuyucu yakalama alanı */}
            <input
              ref={wedgeInputRef}
              type="text"
              inputMode="none"
              data-scanner-capture="true"
              value={wedgeBuffer}
              onChange={(e) => {
                const val = e.target.value;
                setWedgeBuffer(val);
                if (wedgeAutoSubmitTimerRef.current) {
                  clearTimeout(wedgeAutoSubmitTimerRef.current);
                }
                // Enter göndermeyen (sadece metin basan) el terminali okuyucuları için 140ms otomatik yakalama
                if (val.trim().length >= 4) {
                  wedgeAutoSubmitTimerRef.current = setTimeout(() => {
                    const code = val.trim();
                    setWedgeBuffer('');
                    if (code) handleDecodedRef.current(code, true);
                  }, 140);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Tab' || e.keyCode === 13) {
                  e.preventDefault();
                  if (wedgeAutoSubmitTimerRef.current) {
                    clearTimeout(wedgeAutoSubmitTimerRef.current);
                  }
                  const code = wedgeBuffer.trim();
                  setWedgeBuffer('');
                  if (code) handleDecodedRef.current(code, true);
                }
              }}
              className="opacity-0 absolute w-1 h-1 pointer-events-none"
              aria-label="El Terminali Barkod Yakalayıcı"
            />

            <div className="w-24 h-24 rounded-3xl bg-emerald-500/15 border-2 border-emerald-500/40 flex flex-col items-center justify-center relative">
              <ScanBarcode className="w-11 h-11 text-emerald-400" />
              <div className="w-16 h-0.5 bg-rose-500 shadow-[0_0_10px_#f43f5e] animate-pulse mt-1" />
            </div>

            <div className="space-y-1.5">
              <h3 className="text-base font-extrabold text-white">
                El Terminali Okuyucu Hazır
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                El terminalinizin yanındaki/üstündeki <strong className="text-emerald-400">okuma tuşuna</strong> basarak ürün barkodunu okutun. Okutulan ürün anında <strong className="text-white">1 adet</strong> eklenir; alttan miktarını değiştirebilirsiniz.
              </p>
            </div>
          </div>
        ) : (
          <>
            {!errorMessage && !isInitializing && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-68 h-48 border-2 border-blue-400/70 rounded-2xl relative shadow-[0_0_0_9999px_rgba(0,0,0,0.52)]">
                  <div className="absolute -top-1 -left-1 w-5 h-5 border-t-4 border-l-4 border-blue-400 rounded-tl-lg" />
                  <div className="absolute -top-1 -right-1 w-5 h-5 border-t-4 border-r-4 border-blue-400 rounded-tr-lg" />
                  <div className="absolute -bottom-1 -left-1 w-5 h-5 border-b-4 border-l-4 border-blue-400 rounded-bl-lg" />
                  <div className="absolute -bottom-1 -right-1 w-5 h-5 border-b-4 border-r-4 border-blue-400 rounded-br-lg" />
                  <div className="absolute left-2 right-2 h-0.5 bg-rose-500 shadow-[0_0_12px_#f43f5e] animate-pulse top-1/2 -translate-y-1/2" />
                </div>
              </div>
            )}

            {isInitializing && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/90 text-white gap-3 p-4 text-center">
                <RefreshCw className="w-8 h-8 text-blue-400 animate-spin" />
                <span className="text-xs font-semibold">Barkod Sensörü Hazırlanıyor...</span>
              </div>
            )}

            {errorMessage && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/95 text-white gap-3 p-6 text-center">
                <AlertCircle className="w-10 h-10 text-rose-400" />
                <p className="text-xs text-rose-200">{errorMessage}</p>
                <button
                  type="button"
                  onClick={() => switchMode('handheld')}
                  className="mt-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2 rounded-xl flex items-center gap-1.5 transition"
                >
                  <ScanBarcode className="w-3.5 h-3.5" />
                  <span>El Terminali Moduna Geç</span>
                </button>
              </div>
            )}
          </>
        )}

        {/* Canlı Tarama Durum Bildirimi */}
        {scanStatusMessage && (
          <div
            className={`absolute top-4 left-4 right-4 z-30 p-2.5 rounded-2xl text-xs font-bold flex items-center justify-center gap-2 shadow-lg ${
              lastScannedProduct
                ? 'bg-emerald-500/95 text-white border border-emerald-400'
                : 'bg-rose-500/95 text-white border border-rose-400'
            }`}
          >
            {lastScannedProduct ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span className="truncate">{scanStatusMessage}</span>
          </div>
        )}
      </div>

      {/* Alt Alan: Son Okunan Ürün Kartı (+ / - ve Elle Yazılabilir Miktar) */}
      <div className="space-y-2 z-20 max-w-md mx-auto w-full">
        {lastScannedProduct && priceInfo && !selectOnly ? (
          <div className="bg-slate-900 border border-emerald-500/40 rounded-2xl p-3 text-white shadow-2xl flex items-center justify-between gap-3">
            <div className="w-12 h-12 rounded-xl bg-white border border-slate-700 flex items-center justify-center overflow-hidden shrink-0">
              {scannedImg ? (
                <img
                  src={scannedImg}
                  alt={lastScannedProduct.name}
                  className="w-full h-full object-contain p-0.5"
                />
              ) : (
                <Package className="w-5 h-5 text-slate-400" />
              )}
            </div>

            <div className="flex-1 min-w-0">
              <h4 className="font-bold text-xs truncate leading-tight">
                {lastScannedProduct.name}
              </h4>
              <div className="flex items-center gap-2 mt-0.5">
                <span className="font-extrabold text-sm text-emerald-400">
                  {priceInfo.customerPrice.toLocaleString('tr-TR', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}{' '}
                  ₺
                </span>
                <span className="text-[10px] text-slate-400 font-mono truncate">
                  {lastScannedProduct.barcode || lastScannedProduct.code}
                </span>
              </div>
            </div>

            {/* + / - ve Elle Yazılabilir Miktar Kutusu */}
            <div className="inline-flex items-center rounded-xl border-2 border-emerald-500 bg-slate-800 overflow-hidden shrink-0">
              <button
                type="button"
                onClick={() => {
                  setQtyDraft(null);
                  if (inCartQty <= 1) {
                    removeFromCart(lastScannedProduct.id);
                    setLastScannedProduct(null);
                  } else {
                    updateCartItemQuantity(
                      lastScannedProduct.id,
                      Number((inCartQty - 1).toFixed(4))
                    );
                  }
                }}
                className="w-8 h-9 flex items-center justify-center bg-slate-800 hover:bg-slate-700 text-white transition active:scale-95"
              >
                {inCartQty <= 1 ? (
                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                ) : (
                  <Minus className="w-3.5 h-3.5" />
                )}
              </button>

              <input
                type="text"
                inputMode="decimal"
                value={qtyDraft !== null ? qtyDraft : String(inCartQty)}
                onFocus={(e) => {
                  setIsEditingQty(true);
                  e.currentTarget.select();
                }}
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^0-9.,]/g, '');
                  setQtyDraft(raw);
                  const parsed = parseFloat(raw.replace(',', '.'));
                  if (Number.isFinite(parsed) && parsed > 0) {
                    if (inCartQty === 0) {
                      addToCart(lastScannedProduct, Number(parsed.toFixed(4)));
                    } else {
                      updateCartItemQuantity(lastScannedProduct.id, Number(parsed.toFixed(4)));
                    }
                  }
                }}
                onBlur={() => {
                  setIsEditingQty(false);
                  if (qtyDraft !== null) {
                    const parsed = parseFloat(qtyDraft.replace(',', '.'));
                    if (qtyDraft.trim() === '0' || (Number.isFinite(parsed) && parsed <= 0)) {
                      removeFromCart(lastScannedProduct.id);
                      setLastScannedProduct(null);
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
                  if (inCartQty === 0) {
                    addToCart(lastScannedProduct, 1);
                  } else {
                    updateCartItemQuantity(
                      lastScannedProduct.id,
                      Number((inCartQty + 1).toFixed(4))
                    );
                  }
                }}
                className="w-8 h-9 flex items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white transition active:scale-95"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : null}

        {showManualInput ? (
          <form onSubmit={handleManualSubmit} className="flex gap-2">
            <input
              type="text"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="Barkod veya Stok Kodu Yazın..."
              autoFocus
              className="flex-1 bg-slate-800 border border-slate-700 rounded-2xl px-3.5 py-2.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-emerald-500 font-mono"
            />
            <button
              type="submit"
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2.5 rounded-2xl shadow-md"
            >
              Bul & Ekle
            </button>
          </form>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowManualInput(true)}
              className="flex-1 bg-slate-800/80 hover:bg-slate-800 text-slate-300 text-xs font-semibold py-2.5 rounded-2xl border border-slate-700/80 flex items-center justify-center gap-1.5 transition"
            >
              <Keyboard className="w-4 h-4 text-slate-400" />
              <span>Elle Barkod Gir</span>
            </button>

            {cart.length > 0 && !selectOnly && (
              <button
                type="button"
                onClick={() => {
                  stopScanner().finally(() => {
                    onClose();
                    setActiveTab('cart');
                  });
                }}
                className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold py-2.5 rounded-2xl shadow-lg shadow-emerald-600/30 flex items-center justify-center gap-1.5 transition"
              >
                <ShoppingCart className="w-4 h-4" />
                <span>Sepete Git ({cart.length})</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
