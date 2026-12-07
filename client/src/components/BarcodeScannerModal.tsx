import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  ScanBarcode,
  Package,
} from 'lucide-react';
import { soundNotification } from '../utils/soundNotification';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import type { Product } from '../types';
import { useApp } from '../context/AppContext';
import { apiService, resolveMediaAssetUrl } from '../services/apiService';
import { filterProductsForPlasiyer } from '../utils/plasiyerScope';
import { ColoredBarcode } from './ColoredBarcode';
import { ScannedProductInfoCard, type ScannedCardMode } from './ScannedProductInfoCard';
import {
  cleanScannedBarcode,
  findProductByScannedBarcode,
  registerHardwareBarcodeInterceptor,
} from '../utils/hardwareScannerBus';

const LIVE_BARCODE_BRIDGE_BASE = 'https://plasiyer.vercel.app';

const SUPPORTED_BARCODE_FORMATS = [
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.ITF,
  Html5QrcodeSupportedFormats.QR_CODE,
];

export function isIndustrialHandheldDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /Zebra|TC21|TC26|TC52|MC33|Urovo|DT40|DT50|Honeywell|EDA5|CT40|CT60|Newland|NLS-|MT65|MT90|Sunmi|L2s|L2K|CipherLab|Chainway|M3Mobile|PointMobile|Handheld/i.test(
      ua
    ) ||
    (/;\s*wv\)/i.test(ua) && /Android\s*(7|8|9|10|11)/i.test(ua))
  );
}

export function isMobileCameraPhone(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (isIndustrialHandheldDevice()) return false;
  const ua = navigator.userAgent || '';
  return (
    /iPhone|iPad|iPod|Android/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)
  );
}

export function canUseLiveWebRtcCamera(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return Boolean(
    window.isSecureContext &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

/**
 * HTTP (örn. http://81.213.219.69:4000) üzerinde çalışan cihazlarda işletim sisteminin düz fotoğraf kamerasını
 * (FOTOĞRAF) açmak yerine %100 Canlı Video Akışı + Kırmızı Barkod Okuma Çizgisi içeren izole HTTPS okuyucuyu açar.
 * iOS Safari / PWA açılır pencere engeline takılmaması için doğrudan buton tıklaması (onClick) içinde çağrılmalıdır.
 */
export function openLiveBarcodeBridgePopup(_options?: { selectOnly?: boolean }): string | null {
  if (typeof window === 'undefined') return null;
  const rand = Math.random().toString(36).slice(2, 10);
  const sid = `scan-${Date.now()}-${rand}`;
  const currentOrigin = window.location.origin;
  const singleFlag = '&single=1';
  const bridgeUrl = `${LIVE_BARCODE_BRIDGE_BASE}/api/barcode-bridge?sid=${encodeURIComponent(
    sid
  )}&origin=${encodeURIComponent(currentOrigin)}${singleFlag}`;

  if (isMobileCameraPhone()) {
    window.open(bridgeUrl, '_blank');
  } else {
    window.open(
      bridgeUrl,
      'PlasiyerLiveBarcodeScanner',
      'width=440,height=650,left=160,top=80,menubar=no,toolbar=no,location=no,status=no'
    );
  }
  return sid;
}

interface RelayedBarcodeItem {
  seq: number;
  code: string;
  qty: number;
  ts?: number;
}

interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScan?: (scannedCode: string, matchedProduct?: Product) => void;
  onLabelSent?: (product: Product, insertedCount: number) => void;
  selectOnly?: boolean;
  scannerPurpose?: ScannedCardMode;
  bridgeSessionId?: string | null;
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  isOpen,
  onClose,
  onScan,
  onLabelSent,
  selectOnly = false,
  scannerPurpose = 'cart',
  bridgeSessionId = null,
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
    userRole,
    setActiveTab,
    serverConfig,
  } = useApp();

  const [scanMode, setScanMode] = useState<'camera' | 'bridge_camera' | 'handheld'>('camera');
  const [hasCameraDevice, setHasCameraDevice] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(true);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [hasTorch, setHasTorch] = useState<boolean>(false);
  const [maxZoom, setMaxZoom] = useState<number>(1);
  const [zoomHigh, setZoomHigh] = useState<boolean>(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [scanFlash, setScanFlash] = useState<boolean>(false);
  const [activeBridgeSid, setActiveBridgeSid] = useState<string | null>(bridgeSessionId);

  // Okutulan ama henüz sepete EKLENMEMİŞ ürün (Fiyat + Lokasyon Stok bilgi formu)
  const [pendingProduct, setPendingProduct] = useState<Product | null>(null);
  const [pendingCode, setPendingCode] = useState<string>('');
  const [isSendingLabel, setIsSendingLabel] = useState<boolean>(false);
  const [labelSendError, setLabelSendError] = useState<string | null>(null);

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
  const scanLockedRef = useRef<boolean>(false);
  const lastScanTimestampRef = useRef<number>(0);
  const lastScannedCodeRef = useRef<string>('');
  const processedBridgeSeqRef = useRef<number>(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readerElementId = 'barcode-camera-reader';

  const rawProducts = useLiveQuery(() => db.products.toArray(), []) || [];
  const rawProductsRef = useRef<Product[]>(rawProducts);
  rawProductsRef.current = rawProducts;

  const products = useMemo(
    () =>
      !selectOnly && userRole === 'plasiyer'
        ? filterProductsForPlasiyer(rawProducts, currentUser, isCompanyManager)
        : rawProducts,
    [rawProducts, selectOnly, userRole, currentUser, isCompanyManager, canSellOutOfStock]
  );
  const productsRef = useRef<Product[]>(products);
  productsRef.current = products;

  const cartRef = useRef(cart);
  cartRef.current = cart;

  const activeCustomer = userRole === 'customer' ? currentCustomerUser : selectedCustomer;

  const triggerScanFlash = () => {
    setScanFlash(true);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => {
      setScanFlash(false);
    }, 320);
  };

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

  // Barkod Çözümlendiğinde: Yalnızca TEK SEFER okur, kamerayı anında kilitler/kapatır ve sepetteki ürün adedini katlamaz
  const handleDecodedBarcode = (
    rawCode: string,
    fromHardware = false,
    deltaQty = 1,
    bypassCooldown = false
  ) => {
    if (scanLockedRef.current) return;
    const code = cleanScannedBarcode(rawCode);
    if (!code) return;

    const now = Date.now();
    if (!bypassCooldown) {
      const minInterval = fromHardware ? 180 : 1200;
      if (code === lastScannedCodeRef.current && now - lastScanTimestampRef.current < minInterval) {
        return;
      }
      lastScanTimestampRef.current = now;
      lastScannedCodeRef.current = code;
    }

    if (deltaQty < 0) return;

    const matched =
      findProductByScannedBarcode(productsRef.current, code) ||
      (scannerPurpose !== 'cart'
        ? findProductByScannedBarcode(rawProductsRef.current, code)
        : undefined);

    if (matched) {
      // İlk geçerli okumada anında kilitle — ikinci kez asla okumasın!
      scanLockedRef.current = true;
      triggerScanFlash();
      soundNotification.playBarcodeBeep();

      // İade vb. "yalnızca seç" ekranları: ürünü seçip kapanır
      if (selectOnly) {
        setScanStatusMessage(`"${matched.name}" seçildi!`);
        if (onScan) onScan(code, matched);
        stopScanner().finally(() => {
          setTimeout(() => onClose(), 260);
        });
        return;
      }

      // Sepete OTOMATİK EKLEMEZ: Fiyat ve lokasyon stok durumlarını gösteren formu açar,
      // kullanıcı "Sepete Ekle" derse eklenir.
      setLastScannedProduct(null);
      setScanStatusMessage(null);
      setLabelSendError(null);
      setPendingCode(code);
      setPendingProduct(matched);
      stopScanner();
    } else {
      soundNotification.playBarcodeErrorBeep();
      setLastScannedProduct(null);
      setScanStatusMessage(`Barkod Bulunamadı: ${code}`);
    }
  };

  const handleDecodedRef = useRef(handleDecodedBarcode);
  handleDecodedRef.current = handleDecodedBarcode;

  const startScanner = async (overrideFacing?: 'environment' | 'user') => {
    const activeFacing = overrideFacing || facingMode;
    setIsInitializing(true);
    setErrorMessage(null);
    setHasTorch(false);
    setTorchOn(false);
    setMaxZoom(1);
    setZoomHigh(false);

    try {
      await stopScanner();

      if (!canUseLiveWebRtcCamera()) {
        if (isIndustrialHandheldDevice()) {
          setHasCameraDevice(false);
          setScanMode('handheld');
          setIsInitializing(false);
          return;
        }
        setHasCameraDevice(true);
        setScanMode('bridge_camera');
        setIsInitializing(false);
        return;
      }

      // DOM yerleşiminin tamamlanması için kısa bekleme (iPhone Safari'de 0px genişlik hatasını önler)
      await new Promise((resolve) => setTimeout(resolve, 90));
      const hostEl = document.getElementById(readerElementId);
      if (!hostEl) {
        setIsInitializing(false);
        return;
      }

      setHasCameraDevice(true);

      const html5QrCode = new Html5Qrcode(readerElementId, {
        formatsToSupport: SUPPORTED_BARCODE_FORMATS,
        useBarCodeDetectorIfSupported: true,
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false,
      });

      scannerRef.current = html5QrCode;

      const qrboxFn = (viewfinderWidth: number, viewfinderHeight: number) => {
        const safeW = Math.max(190, Math.min(340, Math.floor((viewfinderWidth || 300) * 0.86)));
        const safeH = Math.max(130, Math.min(220, Math.floor((viewfinderHeight || 240) * 0.56)));
        return { width: safeW, height: safeH };
      };

      const onSuccess = (decodedText: string) => {
        handleDecodedRef.current(decodedText, false);
      };
      const onIgnoreFrame = () => {};

      let started = false;
      const startAttempts: Array<{
        cam: MediaTrackConstraints | string;
        cfg: {
          fps: number;
          qrbox: typeof qrboxFn;
          videoConstraints?: MediaTrackConstraints;
        };
      }> = [
        {
          cam: { facingMode: { ideal: activeFacing } },
          cfg: {
            fps: 20,
            qrbox: qrboxFn,
            videoConstraints: {
              facingMode: { ideal: activeFacing },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
          },
        },
        {
          cam: { facingMode: activeFacing },
          cfg: { fps: 20, qrbox: qrboxFn },
        },
      ];

      for (const attempt of startAttempts) {
        try {
          await html5QrCode.start(attempt.cam, attempt.cfg, onSuccess, onIgnoreFrame);
          started = true;
          break;
        } catch {
          // bir sonraki kamera kısıtını dene
        }
      }

      if (!started) {
        const cams = await Html5Qrcode.getCameras().catch(() => []);
        if (Array.isArray(cams) && cams.length > 0) {
          const preferred =
            cams.find((c) => /back|rear|arka|environment/i.test(c.label || '')) ||
            cams[cams.length - 1];
          await html5QrCode.start(
            preferred.id,
            { fps: 20, qrbox: qrboxFn },
            onSuccess,
            onIgnoreFrame
          );
          started = true;
        }
      }

      if (!started) {
        throw new Error('CAMERA_START_FAILED');
      }

      // iPhone Safari'de video'nun tam ekrana fırlamaması ve siyah kalmaması için playsinline zorunlu
      try {
        const videoEl = hostEl.querySelector('video');
        if (videoEl) {
          videoEl.playsInline = true;
          videoEl.muted = true;
          videoEl.autoplay = true;
          videoEl.setAttribute('playsinline', 'true');
          videoEl.setAttribute('webkit-playsinline', 'true');
        }
      } catch {
        // ignore
      }

      try {
        const capabilities = html5QrCode.getRunningTrackCapabilities() as any;
        if (capabilities?.torch) {
          setHasTorch(true);
        }
        if (capabilities?.zoom && typeof capabilities.zoom.max === 'number' && capabilities.zoom.max >= 1.6) {
          setMaxZoom(Math.min(2.2, capabilities.zoom.max));
        }
        if (Array.isArray(capabilities?.focusMode) && capabilities.focusMode.includes('continuous')) {
          html5QrCode.applyVideoConstraints({ advanced: [{ focusMode: 'continuous' } as any] }).catch(() => {});
        }
      } catch {
        setHasTorch(false);
      }

      setIsInitializing(false);
    } catch {
      await stopScanner();
      if (isIndustrialHandheldDevice()) {
        setHasCameraDevice(false);
        setScanMode('handheld');
        setIsInitializing(false);
        setErrorMessage(null);
      } else {
        setIsInitializing(false);
        setErrorMessage(
          'Canlı kamera erişimi açılamadı. Lütfen tarayıcı kamera iznini onaylayın veya aşağıdaki canlı okuyucuyu açın.'
        );
      }
    }
  };

  // HTTP sunucuda çalışan cihazlar için izole HTTPS canlı barkod kamerası (postMessage + anlık relay senkronu)
  useEffect(() => {
    if (!isOpen || !activeBridgeSid) return;

    const applyItems = (items: RelayedBarcodeItem[]) => {
      if (!Array.isArray(items) || items.length === 0) return;
      const sorted = [...items].sort((a, b) => Number(a.seq) - Number(b.seq));
      for (const item of sorted) {
        const seq = Number(item?.seq);
        if (!Number.isInteger(seq) || seq <= processedBridgeSeqRef.current) continue;
        processedBridgeSeqRef.current = seq;
        const qty = Number(item?.qty) || 1;
        handleDecodedRef.current(String(item.code || ''), true, qty, true);
      }
    };

    const onWindowMessage = (ev: MessageEvent) => {
      const d = ev?.data;
      if (!d || d.type !== 'PLASIYER_BARCODE_SCAN') return;
      if (d.sid && d.sid !== activeBridgeSid) return;
      if (Array.isArray(d.items)) {
        applyItems(d.items);
      } else if (d.item) {
        applyItems([d.item]);
      }
    };

    let disposed = false;
    let tickCount = 0;

    const pollRelay = async (forceCloudBlob = false) => {
      if (disposed || !activeBridgeSid) return;
      const after = processedBridgeSeqRef.current;
      const urls: string[] = [`/api/barcode-relay?sid=${encodeURIComponent(activeBridgeSid)}&after=${after}`];
      if (forceCloudBlob || tickCount % 2 === 0) {
        urls.push(
          `${LIVE_BARCODE_BRIDGE_BASE}/api/barcode-relay?sid=${encodeURIComponent(
            activeBridgeSid
          )}&after=${after}&blob=1`
        );
      }
      tickCount += 1;

      for (const url of urls) {
        try {
          const resp = await fetch(url, { cache: 'no-store' });
          if (!resp.ok) continue;
          const data = await resp.json();
          if (data?.found && Array.isArray(data.items) && data.items.length > 0) {
            applyItems(data.items);
          }
        } catch {
          // ignore transient network error
        }
      }
    };

    const onWakeUp = () => {
      if (document.visibilityState === 'visible') {
        pollRelay(true);
      }
    };

    window.addEventListener('message', onWindowMessage);
    window.addEventListener('focus', onWakeUp);
    window.addEventListener('pageshow', onWakeUp);
    document.addEventListener('visibilitychange', onWakeUp);

    pollRelay(true);
    const timerId = setInterval(() => {
      pollRelay(false);
    }, 550);

    return () => {
      disposed = true;
      clearInterval(timerId);
      window.removeEventListener('message', onWindowMessage);
      window.removeEventListener('focus', onWakeUp);
      window.removeEventListener('pageshow', onWakeUp);
      document.removeEventListener('visibilitychange', onWakeUp);
    };
  }, [isOpen, activeBridgeSid]);

  useEffect(() => {
    if (bridgeSessionId) {
      processedBridgeSeqRef.current = 0;
      setActiveBridgeSid(bridgeSessionId);
    }
  }, [bridgeSessionId]);

  // El Terminali modundayken sanal klavye açmayan yakalama inputunu odakta tut
  useEffect(() => {
    if (!isOpen || scanMode !== 'handheld' || showManualInput || isEditingQty || pendingProduct) return;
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
  }, [isOpen, scanMode, showManualInput, isEditingQty, pendingProduct]);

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

  const toggleZoom = async () => {
    if (!scannerRef.current || maxZoom < 1.6) return;
    try {
      const nextHigh = !zoomHigh;
      await scannerRef.current.applyVideoConstraints({
        advanced: [{ zoom: nextHigh ? maxZoom : 1 } as any],
      });
      setZoomHigh(nextHigh);
    } catch (err) {
      console.warn('Zoom error:', err);
    }
  };

  const toggleCameraFacing = async () => {
    const newFacing = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(newFacing);
    setIsInitializing(true);
    await stopScanner();
    setTimeout(() => {
      startScanner(newFacing);
    }, 150);
  };

  const switchMode = async (nextMode: 'camera' | 'bridge_camera' | 'handheld') => {
    if (nextMode === scanMode) return;
    setErrorMessage(null);
    if (nextMode === 'handheld') {
      await stopScanner();
      setIsInitializing(false);
      setScanMode('handheld');
    } else if (nextMode === 'bridge_camera') {
      await stopScanner();
      setIsInitializing(false);
      setScanMode('bridge_camera');
    } else {
      setScanMode('camera');
      startScanner();
    }
  };

  const handleOpenLiveBridgeManually = () => {
    const sid = openLiveBarcodeBridgePopup({ selectOnly });
    if (sid) {
      processedBridgeSeqRef.current = 0;
      setActiveBridgeSid(sid);
    }
  };

  const handlePendingAdd = async (quantity: number) => {
    const product = pendingProduct;
    if (!product) return;

    if (scannerPurpose === 'label') {
      const safeQty = Math.min(500, Math.max(1, Math.round(quantity || 1)));
      setIsSendingLabel(true);
      setLabelSendError(null);
      try {
        const resolvedPrice = calculateCustomerPrice(product, null).standardPrice || product.price1 || 0;
        const result = await apiService.sendProductLabels(serverConfig, {
          productId: product.id,
          productCode: product.code,
          barcode: pendingCode || product.barcode || product.code,
          productName: product.name,
          category: product.category,
          unit: product.unit || 'Adet',
          unitPrice: resolvedPrice,
          vatRate: product.vatRate ?? 20,
          stockQuantity: product.stockQuantity ?? 0,
          quantity: safeQty,
          locationName: currentUser?.locationName || '',
        });

        if (!result.success) {
          setLabelSendError(result.message || 'Etiket SQL tablosuna gönderilemedi.');
          setIsSendingLabel(false);
          return;
        }

        if (onLabelSent) {
          onLabelSent(product, result.insertedCount || safeQty);
        }
        setPendingProduct(null);
        setPendingCode('');
        setIsSendingLabel(false);
        stopScanner().finally(onClose);
      } catch (err: any) {
        setLabelSendError(err?.message || 'Etiket gönderilirken hata oluştu.');
        setIsSendingLabel(false);
      }
      return;
    }

    addToCart(product, quantity);
    if (onScan) onScan(pendingCode || product.barcode || product.code, product);
    setPendingProduct(null);
    setPendingCode('');
    stopScanner().finally(onClose);
  };

  const handlePendingClose = () => {
    if (isSendingLabel) return;
    setPendingProduct(null);
    setPendingCode('');
    setLabelSendError(null);
    stopScanner().finally(onClose);
  };

  const handlePendingRescan = () => {
    if (isSendingLabel) return;
    setPendingProduct(null);
    setPendingCode('');
    setLabelSendError(null);
    setScanStatusMessage(null);
    scanLockedRef.current = false;
    lastScannedCodeRef.current = '';
    lastScanTimestampRef.current = 0;
    if (scanMode === 'camera') {
      startScanner();
    } else if (scanMode === 'bridge_camera') {
      handleOpenLiveBridgeManually();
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
      scanLockedRef.current = false;
      lastScannedCodeRef.current = '';
      lastScanTimestampRef.current = 0;
      setPendingProduct(null);
      setPendingCode('');
      setIsSendingLabel(false);
      setLabelSendError(null);
      if (typeof document !== 'undefined') {
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
      if (!canUseLiveWebRtcCamera()) {
        if (isIndustrialHandheldDevice()) {
          setHasCameraDevice(false);
          setScanMode('handheld');
          setIsInitializing(false);
        } else {
          setHasCameraDevice(true);
          setScanMode('bridge_camera');
          setIsInitializing(false);
        }
      } else {
        setScanMode('camera');
        startScanner();
      }
    } else {
      stopScanner();
      scanLockedRef.current = false;
      setPendingProduct(null);
      setPendingCode('');
      setIsSendingLabel(false);
      setLabelSendError(null);
      setLastScannedProduct(null);
      setScanStatusMessage(null);
      setQtyDraft(null);
      setWedgeBuffer('');
      setActiveBridgeSid(null);
      processedBridgeSeqRef.current = 0;
    }

    return () => {
      stopScanner();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const htmlEl = document.documentElement;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = htmlEl.style.overflow;
    htmlEl.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      htmlEl.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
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

  const modalBody = (
    <div className="fixed inset-0 z-[150] h-[100dvh] max-h-[100dvh] bg-black/95 backdrop-blur-md flex flex-col justify-between p-3 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] sm:p-5 select-none overscroll-none">
      {/* Okutulan Ürün Bilgi Formu — Ekranın ÜST kısmında açılır */}
      {pendingProduct && (
        <div
          onClick={handlePendingClose}
          className="absolute inset-0 z-[60] bg-slate-950/80 backdrop-blur-sm flex items-start justify-center p-3 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] select-text overflow-y-auto"
        >
          <ScannedProductInfoCard
            product={pendingProduct}
            onAdd={handlePendingAdd}
            onClose={handlePendingClose}
            onRescan={scanMode === 'handheld' ? undefined : handlePendingRescan}
            mode={scannerPurpose}
            isSubmitting={isSendingLabel}
            submitError={labelSendError}
            className="max-w-md"
          />
        </div>
      )}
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
                {scannerPurpose === 'price_check'
                  ? 'Fiyat Gör'
                  : scannerPurpose === 'label'
                  ? 'Etiket Gönder'
                  : scanMode === 'handheld'
                  ? 'El Terminali Okuyucu'
                  : 'Barkod Okuyucu'}
              </span>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  scannerPurpose === 'label'
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                    : scannerPurpose === 'price_check'
                    ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
                    : 'bg-blue-500/20 text-blue-400 border-blue-500/30'
                }`}
              >
                {scannerPurpose === 'label'
                  ? 'SQL Etiket'
                  : scannerPurpose === 'price_check'
                  ? 'Fiyat Sorgu'
                  : 'Tek Okuma'}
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
              onClick={() =>
                switchMode(
                  scanMode === 'handheld'
                    ? canUseLiveWebRtcCamera()
                      ? 'camera'
                      : 'bridge_camera'
                    : 'handheld'
                )
              }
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

          {scanMode === 'camera' && maxZoom >= 1.6 && (
            <button
              type="button"
              onClick={toggleZoom}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-extrabold border transition ${
                zoomHigh
                  ? 'bg-emerald-600 text-white border-emerald-400'
                  : 'bg-slate-800/90 text-slate-200 border-slate-700/80'
              }`}
              title="Yakınlaştır (1x / 2x)"
            >
              {zoomHigh ? '2x' : '1x'}
            </button>
          )}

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

      {/* Orta Alan: Canlı Kamera Vizörü, HTTPS Canlı Kamera Köprüsü VEYA El Terminali Lazer Dinleme Ekranı */}
      <div className="relative flex-1 flex items-center justify-center overflow-hidden my-3 rounded-3xl bg-slate-950 border border-slate-800 shadow-2xl">
        <div
          id={readerElementId}
          className={scanMode !== 'camera' ? 'hidden' : ''}
        />

        {scanMode === 'bridge_camera' ? (
          <div className="flex flex-col items-center justify-center text-center p-6 max-w-sm mx-auto space-y-4 z-20">
            <div className="w-28 h-24 rounded-3xl bg-slate-900 border-2 border-sky-400/70 flex flex-col items-center justify-center relative overflow-hidden shadow-lg shadow-sky-500/20">
              <ScanBarcode className="w-11 h-11 text-sky-400" />
              <div className="barcode-laser-sweep" />
            </div>

            <div className="space-y-1.5">
              <h3 className="text-base font-extrabold text-white">
                Canlı Barkod Kamerası Aktif
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                Açılan <strong className="text-sky-400">Canlı Barkod Okuyucu</strong> penceresindeki{' '}
                <strong className="text-rose-400">kırmızı barkod okuma çizgisine</strong> barkodu tutun; okutulan her ürün anında sepetinize aktarılır.
              </p>
            </div>

            <button
              type="button"
              onClick={handleOpenLiveBridgeManually}
              className="w-full py-3.5 px-5 rounded-2xl bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-extrabold text-sm shadow-xl shadow-blue-600/30 flex items-center justify-center gap-2 transition"
            >
              <Camera className="w-5 h-5" />
              <span>Canlı Barkod Kamerasını Aç</span>
            </button>
          </div>
        ) : scanMode === 'handheld' ? (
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

            <div className="w-24 h-24 rounded-3xl bg-emerald-500/15 border-2 border-emerald-500/40 flex flex-col items-center justify-center relative overflow-hidden">
              <ScanBarcode className="w-11 h-11 text-emerald-400" />
              <div className="barcode-laser-sweep" />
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
              <div
                style={{ WebkitTransform: 'translateZ(0)', transform: 'translateZ(0)' }}
                className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center"
              >
                <div className="mb-3 px-3.5 py-1 rounded-full bg-slate-950/80 border border-sky-400/40 text-sky-100 text-[11px] font-bold shadow-md z-30">
                  Barkodu Kırmızı Çizgiye Hizalayın
                </div>

                <div
                  style={{ width: '288px', maxWidth: '84%', height: '188px' }}
                  className={`rounded-2xl relative shadow-[0_0_0_9999px_rgba(2,6,23,0.56)] transition-colors duration-150 ${
                    scanFlash ? 'border-2 border-emerald-400' : 'border-2 border-sky-400/80'
                  }`}
                >
                  <div
                    className={`absolute -top-0.5 -left-0.5 w-6 h-6 border-t-4 border-l-4 rounded-tl-xl ${
                      scanFlash ? 'border-emerald-400' : 'border-sky-400'
                    }`}
                  />
                  <div
                    className={`absolute -top-0.5 -right-0.5 w-6 h-6 border-t-4 border-r-4 rounded-tr-xl ${
                      scanFlash ? 'border-emerald-400' : 'border-sky-400'
                    }`}
                  />
                  <div
                    className={`absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-4 border-l-4 rounded-bl-xl ${
                      scanFlash ? 'border-emerald-400' : 'border-sky-400'
                    }`}
                  />
                  <div
                    className={`absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-4 border-r-4 rounded-br-xl ${
                      scanFlash ? 'border-emerald-400' : 'border-sky-400'
                    }`}
                  />

                  {/* Sabit Merkez Kırmızı Referans Çizgisi */}
                  <div className="absolute left-2.5 right-2.5 top-1/2 -translate-y-1/2 h-px bg-rose-500/50" />

                  {/* Hareketli Parlak Kırmızı Barkod Okuma Çizgisi */}
                  <div
                    className={`barcode-laser-sweep ${
                      scanFlash ? 'barcode-laser-sweep-flash' : ''
                    }`}
                  />
                </div>
              </div>
            )}

            {isInitializing && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-slate-900/90 text-white gap-3 p-4 text-center">
                <RefreshCw className="w-8 h-8 text-blue-400 animate-spin" />
                <span className="text-xs font-semibold">Canlı Barkod Kamerası Açılıyor...</span>
              </div>
            )}

            {errorMessage && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-slate-900/95 text-white gap-3 p-6 text-center">
                <AlertCircle className="w-10 h-10 text-rose-400" />
                <p className="text-xs text-rose-200">{errorMessage}</p>
                <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      handleOpenLiveBridgeManually();
                      setErrorMessage(null);
                      setScanMode('bridge_camera');
                    }}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-4 py-2 rounded-xl flex items-center gap-1.5 transition"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Canlı Barkod Kamerasını Aç</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('handheld')}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2 rounded-xl flex items-center gap-1.5 transition"
                  >
                    <ScanBarcode className="w-3.5 h-3.5" />
                    <span>El Terminali Modu</span>
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {/* Canlı Tarama Durum Bildirimi */}
        {scanStatusMessage && (
          <div
            className={`absolute top-4 left-4 right-4 z-40 p-2.5 rounded-2xl text-xs font-bold flex items-center justify-center gap-2 shadow-lg ${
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
                {lastScannedProduct.barcode ? (
                  <ColoredBarcode
                    value={lastScannedProduct.barcode}
                    darkSurface
                    className="text-[11px] truncate"
                  />
                ) : (
                  <span className="text-[10px] text-slate-400 font-mono truncate">
                    {lastScannedProduct.code}
                  </span>
                )}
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
              {scannerPurpose === 'cart' ? 'Bul & Ekle' : 'Bul'}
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

            {cart.length > 0 && !selectOnly && scannerPurpose === 'cart' && (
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

  return typeof document !== 'undefined' ? createPortal(modalBody, document.body) : modalBody;
};
