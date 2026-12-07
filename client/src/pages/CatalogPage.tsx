import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import type { Product } from '../types';
import { 
  Search, 
  Plus, 
  Minus, 
  ShoppingBag, 
  Package, 
  X, 
  ArrowRight, 
  ScanBarcode, 
  CheckCircle2,
  Sparkles,
  Check,
  TrendingDown,
  LayoutGrid,
  List,
  Eye,
  Truck,
  Flame,
  Camera,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  FileSignature,
  FolderOpen,
  Pencil,
  RotateCcw,
  Tag,
} from 'lucide-react';
import {
  BarcodeScannerModal,
  canUseLiveWebRtcCamera,
  isIndustrialHandheldDevice,
  openLiveBarcodeBridgePopup,
} from '../components/BarcodeScannerModal';
import type { ScannedCardMode } from '../components/ScannedProductInfoCard';
import { ProductDetailModal } from '../components/ProductDetailModal';
import { ProductPhotoModal } from '../components/ProductPhotoModal';
import { ProductBarcodeModal } from '../components/ProductBarcodeModal';
import { CategoryStoriesBar } from '../components/CategoryStoriesBar';
import { ColoredBarcode } from '../components/ColoredBarcode';
import { getProductImageUrl, handleProductImageError } from '../utils/productImages';
import { filterProductsForPlasiyer } from '../utils/plasiyerScope';
import { resolveProductCategory } from '../utils/categoryHierarchy';
import {
  findProductByScannedBarcode,
  triggerGlobalBarcodeScan,
} from '../utils/hardwareScannerBus';

const PAGE_SIZE_OPTIONS = [20, 30, 50, 100] as const;
const PAGE_SIZE_STORAGE_KEY = 'plasiyer_catalog_page_size';

export const CatalogPage: React.FC = () => {
  const { 
    userRole,
    currentUser,
    isCompanyManager,
    currentCustomerUser,
    selectedCustomer, 
    openCustomerSelectModal,
    calculateCustomerPrice,
    cart, 
    addToCart, 
    updateCartItemQuantity, 
    cartSummary, 
    setActiveTab,
    saleMode,
    vanPlate,
    getVanStockByCode,
    triggerSync,
    isSyncing,
    serverConfig,
    selectedCategory,
    setSelectedCategory,
    selectedSubCategory,
    setSelectedSubCategory,
    canSellOutOfStock,
    isQuoteSelectMode,
    quoteTargetCustomer,
    quoteCustomPrices,
    setQuoteProductCustomPrice,
    clearQuoteProductCustomPrice,
    cancelQuoteProductSelection,
    openQuoteCompletionModal,
    openSavedQuotesModal,
  } = useApp();

  const [searchTerm, setSearchTerm] = useState('');
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [scannerPurpose, setScannerPurpose] = useState<ScannedCardMode>('cart');
  const [bridgeScannerSid, setBridgeScannerSid] = useState<string | null>(null);
  const [scanToast, setScanToast] = useState<{ message: string; success: boolean } | null>(null);

  const openScannerWithPurpose = (purpose: ScannedCardMode) => {
    if (typeof document !== 'undefined') {
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
    setScannerPurpose(purpose);
    if (!canUseLiveWebRtcCamera() && !isIndustrialHandheldDevice()) {
      const sid = openLiveBarcodeBridgePopup({ selectOnly: false });
      setBridgeScannerSid(sid);
    } else {
      setBridgeScannerSid(null);
    }
    setIsScannerOpen(true);
  };
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    const saved = localStorage.getItem('plasiyer_catalog_view_mode');
    return saved === 'list' || saved === 'grid' ? saved : 'grid';
  });

  const handleToggleViewMode = () => {
    setViewMode((prev) => {
      const next = prev === 'grid' ? 'list' : 'grid';
      localStorage.setItem('plasiyer_catalog_view_mode', next);
      return next;
    });
  };
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [photoProduct, setPhotoProduct] = useState<Product | null>(null);
  const [barcodeModalProduct, setBarcodeModalProduct] = useState<Product | null>(null);
  const [pageSize, setPageSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    return PAGE_SIZE_OPTIONS.includes(saved as (typeof PAGE_SIZE_OPTIONS)[number]) ? saved : 20;
  });
  const [currentPage, setCurrentPage] = useState<number>(1);
  const allowOutOfStockSale = isQuoteSelectMode || canSellOutOfStock;
  const [onlyInStock, setOnlyInStock] = useState<boolean>(() => !canSellOutOfStock);
  const prevOnlyInStockRef = useRef<boolean>(!canSellOutOfStock);

  // Teklif Moduna Özel Hızlı Satır İçi Fiyat / İskonto Düzenleme Durumu
  const [editingPriceProductId, setEditingPriceProductId] = useState<string | null>(null);
  const [quotePriceDraft, setQuotePriceDraft] = useState<string>('');
  const [quoteDiscountDraft, setQuoteDiscountDraft] = useState<string>('');

  // Stoksuz satış yetkisi açık olan Yönetici / Plasiyer için tükenen ürünleri otomatik görünür yap
  useEffect(() => {
    if (canSellOutOfStock) {
      prevOnlyInStockRef.current = false;
      setOnlyInStock(false);
    } else if (!isQuoteSelectMode) {
      prevOnlyInStockRef.current = true;
      setOnlyInStock(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canSellOutOfStock]);

  // Teklif moduna girildiğinde stokta 0 / Tükendi görünen ürünlerin de teklif edilebilmesi için filtreyi otomatik aç
  useEffect(() => {
    if (isQuoteSelectMode) {
      prevOnlyInStockRef.current = onlyInStock;
      setOnlyInStock(false);
      setEditingPriceProductId(null);
    } else {
      setOnlyInStock(canSellOutOfStock ? false : prevOnlyInStockRef.current);
      setEditingPriceProductId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isQuoteSelectMode]);

  const handlePageSizeChange = (nextSize: number) => {
    setPageSize(nextSize);
    setCurrentPage(1);
    localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(nextSize));
  };

  // IndexedDB'den ürünleri çek ve plasiyere tanımlı stok/lokasyon yetkisine göre filtrele
  const rawProducts = useLiveQuery(() => db.products.toArray(), []);
  const products = useMemo(() => {
    if (!rawProducts) return undefined;
    return filterProductsForPlasiyer(rawProducts, currentUser, isCompanyManager);
  }, [rawProducts, currentUser, isCompanyManager, canSellOutOfStock]);

  const activeCustomer = userRole === 'customer' ? currentCustomerUser : selectedCustomer;

  // Filtreleme
  const filteredProducts = useMemo(() => {
    if (!products) return [];

    const q = searchTerm.trim().toLowerCase();

    return products.filter((product) => {
      if (q) {
        const matchesSearch =
          product.name.toLowerCase().includes(q) ||
          product.code.toLowerCase().includes(q) ||
          product.barcode.includes(q);
        if (!matchesSearch) return false;
      }

      // Masraf kartlarını ürün listesinden hariç tut
      if ((product.category || '').toUpperCase().includes('MASRAF')) {
        return false;
      }

      // Hepsiburada 2 Kademeli Kategori & Alt Kategori Filtresi (STOK_GRUP Üst -> Alt Grup)
      if (selectedCategory && selectedCategory !== 'all') {
        const { mainCategory, subCategory } = resolveProductCategory(product);
        const selMainClean = selectedCategory.toLocaleLowerCase('tr-TR').trim();
        const mainClean = mainCategory.toLocaleLowerCase('tr-TR').trim();
        const subClean = subCategory.toLocaleLowerCase('tr-TR').trim();
        const prodCat = (product.category || '').toLocaleLowerCase('tr-TR').trim();

        const matchesMain =
          mainClean === selMainClean ||
          prodCat === selMainClean ||
          subClean === selMainClean;
        if (!matchesMain) return false;

        if (selectedSubCategory && selectedSubCategory !== 'all') {
          if (selectedSubCategory.startsWith('__DIRECT__:')) {
            if (subCategory) return false;
          } else {
            const selSubClean = selectedSubCategory.toLocaleLowerCase('tr-TR').trim();
            const matchesSub = subClean === selSubClean || prodCat === selSubClean;
            if (!matchesSub) return false;
          }
        }
      }

      // Stokta Bulunanlar Filtresi (Tükendi olmayan ürünler)
      if (onlyInStock && (Number(product.stockQuantity) || 0) <= 0) {
        return false;
      }

      return true;
    });
  }, [products, searchTerm, selectedCategory, selectedSubCategory, onlyInStock]);

  // Arama, kategori, alt kategori veya stok filtresi değiştiğinde 1. sayfaya dön
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, selectedCategory, selectedSubCategory, onlyInStock]);

  const totalProducts = filteredProducts.length;
  const totalPages = Math.max(1, Math.ceil(totalProducts / pageSize));
  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = (safeCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalProducts);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(startIndex, endIndex),
    [filteredProducts, startIndex, endIndex]
  );

  const handlePageChange = (nextPage: number) => {
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    setCurrentPage(clamped);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const pageNumbers = useMemo(() => {
    const pages: (number | 'ellipsis')[] = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
      return pages;
    }
    pages.push(1);
    if (safeCurrentPage > 3) pages.push('ellipsis');
    const start = Math.max(2, safeCurrentPage - 1);
    const end = Math.min(totalPages - 1, safeCurrentPage + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (safeCurrentPage < totalPages - 2) pages.push('ellipsis');
    pages.push(totalPages);
    return pages;
  }, [totalPages, safeCurrentPage]);

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('tr-TR', {
      style: 'currency',
      currency: 'TRY',
      minimumFractionDigits: 2,
    }).format(val);
  };

  // Sepetteki miktarı O(1) hızda bul
  const cartQtyMap = useMemo(
    () => new Map(cart.map((item) => [item.productId, item.quantity])),
    [cart]
  );
  const getItemQuantityInCart = (productId: string): number => {
    return cartQtyMap.get(productId) || 0;
  };

  // Teklif modunda özel fiyat girilmiş ürünleri hesaba katarak alt çubuk toplamını canlı hesapla
  const quoteGrandTotal = useMemo(() => {
    if (!isQuoteSelectMode) return cartSummary.grandTotal;
    return cart
      .filter((item) => item.selected !== false && !item.isGift)
      .reduce((sum, item) => {
        const ov = quoteCustomPrices[item.productId];
        if (ov) {
          const netUnit = ov.unitPriceInclVat * (1 - (ov.discountPercent || 0) / 100);
          return sum + Number((netUnit * item.quantity).toFixed(2));
        }
        return sum + item.grandTotal;
      }, 0);
  }, [isQuoteSelectMode, cart, quoteCustomPrices, cartSummary.grandTotal]);

  const openInlineQuotePriceEditor = (
    product: Product,
    defaultCustomerPrice: number
  ) => {
    const existing = quoteCustomPrices[product.id];
    const baseVal = existing
      ? existing.unitPriceInclVat
      : Number(defaultCustomerPrice.toFixed(2));
    const discVal = existing ? existing.discountPercent : 0;
    setEditingPriceProductId(product.id);
    setQuotePriceDraft(String(baseVal));
    setQuoteDiscountDraft(discVal > 0 ? String(discVal) : '');
  };

  const applyInlineQuotePrice = (productId: string) => {
    const parsedPrice = parseFloat(quotePriceDraft.replace(',', '.').trim());
    const parsedDisc = parseFloat(quoteDiscountDraft.replace(',', '.').trim());
    const safePrice = Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : 0;
    const safeDisc =
      Number.isFinite(parsedDisc) && parsedDisc > 0 ? Math.min(99.99, parsedDisc) : 0;
    setQuoteProductCustomPrice(productId, safePrice, safeDisc);
    setEditingPriceProductId(null);
  };

  const renderQuoteInlineEditor = (product: Product, defaultCustomerPrice: number) => {
    const parsedPrice = parseFloat(quotePriceDraft.replace(',', '.').trim());
    const parsedDisc = parseFloat(quoteDiscountDraft.replace(',', '.').trim());
    const previewBase = Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : 0;
    const previewDisc =
      Number.isFinite(parsedDisc) && parsedDisc > 0 ? Math.min(99.99, parsedDisc) : 0;
    const previewNet = Number((previewBase * (1 - previewDisc / 100)).toFixed(2));
    const hasExistingOverride = Boolean(quoteCustomPrices[product.id]);

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full min-w-0 max-w-full rounded-xl border border-sky-400 dark:border-sky-500/70 bg-sky-50/90 dark:bg-sky-950/60 p-2 space-y-1.5 mb-2"
      >
        <div className="grid grid-cols-12 gap-1.5">
          <div className="col-span-7 min-w-0">
            <label className="block text-[9px] font-extrabold uppercase text-sky-700 dark:text-sky-300 mb-0.5 truncate">
              Teklif Fiyatı (₺)
            </label>
            <input
              type="text"
              inputMode="decimal"
              data-no-autoscroll="true"
              autoFocus
              value={quotePriceDraft}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) =>
                setQuotePriceDraft(e.target.value.replace(/[^0-9.,]/g, ''))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyInlineQuotePrice(product.id);
                } else if (e.key === 'Escape') {
                  setEditingPriceProductId(null);
                }
              }}
              className="w-full min-w-0 max-w-full px-2 py-1 rounded-lg border border-sky-300 dark:border-sky-600 bg-white dark:bg-slate-900 text-xs font-extrabold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="col-span-5 min-w-0">
            <label className="block text-[9px] font-extrabold uppercase text-sky-700 dark:text-sky-300 mb-0.5 truncate">
              İsk. %
            </label>
            <input
              type="text"
              inputMode="decimal"
              data-no-autoscroll="true"
              placeholder="0"
              value={quoteDiscountDraft}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) =>
                setQuoteDiscountDraft(e.target.value.replace(/[^0-9.,]/g, ''))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyInlineQuotePrice(product.id);
                } else if (e.key === 'Escape') {
                  setEditingPriceProductId(null);
                }
              }}
              className="w-full min-w-0 max-w-full px-2 py-1 rounded-lg border border-sky-300 dark:border-sky-600 bg-white dark:bg-slate-900 text-xs font-bold text-rose-600 dark:text-rose-400 text-center focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-1 pt-0.5">
          <span className="text-[10px] font-extrabold text-sky-800 dark:text-sky-200 truncate">
            Net: {formatCurrency(previewNet)}
          </span>

          <div className="flex items-center gap-1 shrink-0">
            {hasExistingOverride && (
              <button
                type="button"
                onClick={() => {
                  clearQuoteProductCustomPrice(product.id);
                  setEditingPriceProductId(null);
                }}
                className="p-1 rounded-lg bg-white dark:bg-slate-800 text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-700 hover:bg-amber-50 transition"
                title={`Orijinal fiyata sıfırla (${formatCurrency(defaultCustomerPrice)})`}
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditingPriceProductId(null)}
              className="p-1 rounded-lg bg-white dark:bg-slate-800 text-slate-500 hover:bg-slate-100 border border-slate-200 dark:border-slate-700 transition"
              title="İptal"
            >
              <X className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => applyInlineQuotePrice(product.id)}
              className="inline-flex items-center gap-0.5 px-2 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[10px] font-extrabold shadow-2xs transition active:scale-95"
            >
              <Check className="w-3 h-3" />
              <span>Uygula</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  const handleBarcodeScanned = (scannedCode: string, matchedProd?: Product) => {
    const matched =
      matchedProd || findProductByScannedBarcode(products || [], scannedCode);

    if (matched) {
      setScanToast({
        message: `"${matched.name}" sepete eklendi!`,
        success: true,
      });
    } else {
      setScanToast({
        message: `"${scannedCode}" barkoduna ait ürün bulunamadı.`,
        success: false,
      });
    }
    setTimeout(() => setScanToast(null), 3500);
  };

  if (!products) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="w-8 h-8 border-4 border-blue-600 dark:border-blue-400 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  return (
    <div className="p-3 md:p-6 pb-44 md:pb-12 space-y-4 max-w-7xl mx-auto w-full">
      {/* Barkod Okuma Bildirimi Toast */}
      {scanToast && (
        <div
          className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 shadow-lg animate-in fade-in transition ${
            scanToast.success
              ? 'bg-emerald-600 text-white'
              : 'bg-rose-600 text-white'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{scanToast.message}</span>
        </div>
      )}

      {/* Kurumsal Teklif Ürün Seçimi Aktif Bannerı */}
      {userRole !== 'customer' && isQuoteSelectMode && (
        <div className="bg-gradient-to-r from-sky-600 to-indigo-700 text-white rounded-2xl p-3.5 shadow-md border border-sky-400/40 flex flex-wrap items-center justify-between gap-2.5 animate-fadeIn">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <FileSignature className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <span className="block text-[11px] font-extrabold uppercase tracking-wider text-sky-100">
                1. Adım • Kurumsal Teklif İçin Ürün Seçin
              </span>
              <p className="text-xs sm:text-sm font-bold text-white truncate">
                {(quoteTargetCustomer || activeCustomer)?.name
                  ? `Cari: ${(quoteTargetCustomer || activeCustomer)?.name}`
                  : 'Ürünleri + ile seçip alttan Devam Et butonuna basın'}
              </p>
              <p className="text-[11px] text-sky-100/90 truncate mt-0.5">
                Ürün fiyatına dokunarak sadece bu teklife özel fiyat / iskonto girebilirsiniz (Tükenen ürünler de seçilebilir).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => openSavedQuotesModal(quoteTargetCustomer || activeCustomer)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold transition active:scale-95"
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0" />
              <span>Kayıtlı Teklifler</span>
            </button>
            <button
              type="button"
              onClick={cancelQuoteProductSelection}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-black/20 hover:bg-black/35 text-white text-xs font-bold transition active:scale-95"
              title="Teklif ürün seçiminden çık"
            >
              <X className="w-3.5 h-3.5" />
              <span>Vazgeç</span>
            </button>
          </div>
        </div>
      )}

      {/* Müşteri Modu Karşılama & Özel Fiyat Bannerı */}
      {userRole === 'customer' && currentCustomerUser ? (
        <div className="bg-gradient-to-r from-emerald-900 to-slate-900 text-white rounded-2xl p-3.5 shadow-md border border-emerald-700/50 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 text-emerald-400 font-bold uppercase tracking-wider text-[10px]">
              <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
              Size Özel Toptan Anlaşma Fiyatları
            </span>
            <span className="bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full text-[10px] font-bold border border-emerald-500/30">
              Liste {currentCustomerUser.priceList}
            </span>
          </div>

          <h2 className="font-extrabold text-sm tracking-tight text-white leading-snug">
            Hoş Geldiniz, {currentCustomerUser.name}
          </h2>

          <div className="flex items-center justify-between text-xs text-slate-300 pt-1 border-t border-emerald-800/60">
            <span>
              Özel İskonto: <strong className="text-emerald-400">%{currentCustomerUser.specialDiscount || 0}</strong>
            </span>
            <span className="text-[11px] text-emerald-300 flex items-center gap-1 font-medium">
              <Check className="w-3 h-3" /> İndirimler ürünlere yansıtıldı
            </span>
          </div>
        </div>
      ) : (
        /* Plasiyer Modu Aktif Cari Bildirimi */
        selectedCustomer && (
          <div className="bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 rounded-xl p-2.5 text-xs text-blue-900 dark:text-blue-200 flex justify-between items-center gap-2">
            <div className="truncate min-w-0 flex-1">
              <span className="text-slate-500 dark:text-slate-400 text-[10px] block">Sipariş Alınan Müşteri</span>
              <span className="font-bold truncate block text-slate-900 dark:text-white">{selectedCustomer.name}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="text-right">
                <span className="bg-blue-600 text-white text-[10px] font-bold px-2 py-0.5 rounded">
                  Liste {selectedCustomer.priceList} Fiyatı
                </span>
                {selectedCustomer.specialDiscount > 0 && (
                  <span className="block text-[10px] text-blue-700 dark:text-blue-300 font-semibold mt-0.5">
                    + %{selectedCustomer.specialDiscount} İskonto
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={openCustomerSelectModal}
                className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-blue-100 dark:hover:bg-slate-800 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-[11px] font-bold transition active:scale-95"
                title="Cariyi Değiştir"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Değiştir</span>
              </button>
            </div>
          </div>
        )
      )}

      {/* Aşama 8: Sıcak Satış Aktif Bilgi Çubuğu */}
      {userRole === 'plasiyer' && saleMode === 'hot' && (
        <div className="bg-amber-500/10 dark:bg-amber-950/40 border border-amber-500/30 rounded-2xl p-3 flex items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200 animate-fadeIn">
          <div className="flex items-center gap-2 min-w-0">
            <Flame className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 animate-pulse" />
            <span className="truncate">
              <strong>Sıcak Satış Aktif:</strong> Ürünler <strong>{vanPlate}</strong> mobil araç stoğundan düşecektir.
            </span>
          </div>
          <button
            onClick={() => setActiveTab('van_stock')}
            className="px-2.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-bold shadow-xs transition shrink-0 text-[11px] flex items-center gap-1"
          >
            <Truck className="w-3.5 h-3.5" />
            <span>Araç Stoğu</span>
          </button>
        </div>
      )}

      {/* Görsel-2: Instagram Hikayeleri Tarzı ERP12 STOK_GRUP Kategori Çubuğu */}
      <div className="-mx-3 md:-mx-6 -mt-2 mb-2 rounded-2xl overflow-hidden shadow-sm">
        <CategoryStoriesBar />
      </div>

      {/* Arama Çubuğu & Görünüm Değiştirici & Kamera Barkod Okuyucu */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
          <input
            type="text"
            placeholder={userRole === 'customer' ? 'Ürün adı veya barkod ara...' : 'Ürün adı, barkod veya stok kodu...'}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && searchTerm.trim().length >= 4) {
                const exact = findProductByScannedBarcode(products || [], searchTerm.trim());
                if (exact) {
                  e.preventDefault();
                  const scanned = searchTerm.trim();
                  setSearchTerm('');
                  triggerGlobalBarcodeScan(scanned);
                }
              }
            }}
            className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white rounded-xl pl-9 pr-8 py-2.5 text-sm placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-emerald-500 shadow-xs transition"
          />
          {searchTerm && (
            <button
              onClick={() => setSearchTerm('')}
              className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs bg-slate-100 dark:bg-slate-800 rounded-full p-1"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Canlı SQL Eşitleme Butonu */}
        <button
          type="button"
          onClick={() => triggerSync()}
          disabled={isSyncing}
          className={`px-3 rounded-xl border flex items-center justify-center shadow-xs transition active:scale-95 shrink-0 ${
            serverConfig.apiUrl && serverConfig.apiUrl !== 'demo'
              ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 border-blue-300 dark:border-blue-700 hover:bg-blue-100'
              : 'bg-white dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-800'
          }`}
          title="Sunucu ile Eşitle (Stokları Çek)"
        >
          <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
        </button>

        {/* Görünüm Modu: Vitrin (Grid) vs Liste */}
        <button
          type="button"
          onClick={handleToggleViewMode}
          className="px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center shadow-xs transition active:scale-95 shrink-0"
          title={viewMode === 'grid' ? "Kompakt Liste Modu" : "Vitrin (Grid) Modu"}
        >
          {viewMode === 'grid' ? <List className="w-5 h-5" /> : <LayoutGrid className="w-5 h-5" />}
        </button>

        {/* Canlı Kamera + Kırmızı Barkod Okuma Çizgisi Butonu (HTTP & HTTPS Tüm Cihazlar) */}
        <button
          type="button"
          onClick={() => openScannerWithPurpose('cart')}
          className={`px-3.5 rounded-xl flex items-center justify-center shadow-xs transition active:scale-95 shrink-0 text-white ${
            userRole === 'customer'
              ? 'bg-emerald-600 hover:bg-emerald-700'
              : 'bg-blue-600 hover:bg-blue-700'
          }`}
          title="Kamera ile Barkod Oku"
        >
          <ScanBarcode className="w-5 h-5" />
        </button>
      </div>

      {/* Barkod Kamera Modalı (Normal Sepet / Fiyat Gör / Etiket Modları) */}
      <BarcodeScannerModal
        isOpen={isScannerOpen}
        onClose={() => {
          setIsScannerOpen(false);
          setBridgeScannerSid(null);
          setScannerPurpose('cart');
        }}
        onScan={handleBarcodeScanned}
        onLabelSent={(prod, insertedCount) => {
          setScanToast({
            message: `"${prod.name}" için ${insertedCount} adet etiket SQL ETIKET tablosuna gönderildi!`,
            success: true,
          });
          setTimeout(() => setScanToast(null), 4000);
        }}
        scannerPurpose={scannerPurpose}
        bridgeSessionId={bridgeScannerSid}
      />

      {/* Üst Sayfa Başına Ürün Seçici, Fiyat Gör / Etiket & Stokta Bulunanlar Barı */}
      {(totalProducts > 0 || onlyInStock) && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-3 sm:px-3.5 py-2.5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span className="font-extrabold text-slate-900 dark:text-white">
                {totalProducts.toLocaleString('tr-TR')} Ürün
              </span>
              {totalProducts > 0 && (
                <>
                  <span className="text-slate-400">•</span>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {startIndex + 1}–{endIndex} arası (Sayfa {safeCurrentPage}/{totalPages})
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 ml-auto">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                Sayfada:
              </span>
              <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80">
                {PAGE_SIZE_OPTIONS.map((size) => {
                  const isSelected = pageSize === size;
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => handlePageSizeChange(size)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-extrabold transition ${
                        isSelected
                          ? userRole === 'customer'
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'bg-blue-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800/80">
            <div className="flex items-center gap-1.5 min-w-0">
              {userRole !== 'customer' && (
                <>
                  <button
                    type="button"
                    onClick={() => openScannerWithPurpose('price_check')}
                    className="px-2.5 sm:px-3 py-1.5 rounded-xl text-[11px] sm:text-xs font-extrabold flex items-center gap-1 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 transition active:scale-95 cursor-pointer shrink-0"
                    title="Barkod okutarak ürün fiyatını görüntüle"
                  >
                    <Eye className="w-3.5 h-3.5 shrink-0" />
                    <span>Fiyat Gör</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openScannerWithPurpose('label')}
                    className="px-2.5 sm:px-3 py-1.5 rounded-xl text-[11px] sm:text-xs font-extrabold flex items-center gap-1 bg-amber-50 dark:bg-amber-950/60 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 transition active:scale-95 cursor-pointer shrink-0"
                    title="Barkod okutarak SQL ETIKET tablosuna etiket gönder"
                  >
                    <Tag className="w-3.5 h-3.5 shrink-0" />
                    <span>Etiket</span>
                  </button>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setOnlyInStock((prev) => !prev)}
              className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-[11px] sm:text-xs font-extrabold flex items-center gap-1 border transition active:scale-95 shrink-0 ml-auto ${
                onlyInStock
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200/80 dark:border-slate-700/80 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:text-emerald-700 dark:hover:text-emerald-300 hover:border-emerald-300 dark:hover:border-emerald-800'
              }`}
              title="Sadece stokta bulunan (Tükendi olmayan) ürünleri listele"
            >
              <Check
                className={`w-3.5 h-3.5 shrink-0 ${
                  onlyInStock ? 'text-white' : 'text-emerald-600 dark:text-emerald-400'
                }`}
              />
              <span>Stokta Bulunanlar</span>
            </button>
          </div>
        </div>
      )}

      {/* Ürün Listesi */}
      {filteredProducts.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
          <Package className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
          <p className="text-sm font-semibold">Aradığınız kriterde ürün bulunamadı.</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">Lütfen arama terimini veya kategoriyi değiştirin.</p>
          <div className="flex items-center justify-center gap-2 mt-3 flex-wrap">
            {selectedCategory !== 'all' && (
              <button
                onClick={() => setSelectedCategory('all')}
                className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition shadow-xs"
              >
                Tüm Kategorileri Göster
              </button>
            )}
            {onlyInStock && (
              <button
                onClick={() => setOnlyInStock(false)}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs"
              >
                Tükenen Ürünleri de Göster
              </button>
            )}
          </div>
        </div>
      ) : viewMode === 'grid' ? (
        /* VİTRİN / GRID MODU (B2B E-Ticaret & Masaüstü Çoklu Izgara) */
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3 md:gap-4">
          {visibleProducts.map((product, prodIdx) => {
            const inCartQty = getItemQuantityInCart(product.id);
            const isOutOfStock = product.stockQuantity <= 0;
            const priceInfo = calculateCustomerPrice(product, activeCustomer);
            const hasRealPhoto = Boolean(
              product.image &&
                (product.image.startsWith('/') ||
                  product.image.startsWith('http') ||
                  (product.image.startsWith('data:image/') &&
                    !product.image.startsWith('data:image/svg+xml')))
            );
            const imgUrl = getProductImageUrl(product.name, product.category, product.image);
            const fallbackCardUrl = getProductImageUrl(product.name, product.category, undefined);

            return (
              <div
                key={product.id}
                className="bg-white dark:bg-slate-900 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800/80 shadow-xs flex flex-col justify-between transition hover:shadow-md hover:border-slate-300 dark:hover:border-slate-700 group"
              >
                {/* Üst Görsel Alanı */}
                <div 
                  onClick={() => setDetailProduct(product)}
                  className={`relative aspect-square cursor-pointer overflow-hidden ${
                    hasRealPhoto ? 'bg-white' : 'bg-slate-100 dark:bg-slate-800'
                  }`}
                >
                  <img 
                    key={imgUrl}
                    src={imgUrl} 
                    alt={product.name} 
                    onError={(e) =>
                      handleProductImageError(
                        e,
                        fallbackCardUrl,
                        'w-full h-full object-cover transition-transform duration-300 group-hover:scale-105'
                      )
                    }
                    className={`w-full h-full transition-transform duration-300 group-hover:scale-105 ${
                      hasRealPhoto ? 'object-contain p-1.5 bg-white' : 'object-cover'
                    }`}
                    loading={prodIdx < 6 ? 'eager' : 'lazy'}
                    fetchPriority={prodIdx < 4 ? 'high' : 'auto'}
                    decoding="async"
                  />
                  {/* Hızlı İnceleme Butonu */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setDetailProduct(product);
                    }}
                    className="absolute top-2 right-2 bg-black/50 hover:bg-black/80 text-white rounded-full p-1.5 backdrop-blur-xs transition shadow-sm active:scale-95"
                    title="Detaylı İncele"
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </button>

                  {/* Fotoğraf Çek / Ekle Butonu */}
                  {userRole !== 'customer' && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setPhotoProduct(product);
                      }}
                      className="absolute top-2 right-9 bg-black/50 hover:bg-black/80 text-white rounded-full p-1.5 backdrop-blur-xs transition shadow-sm active:scale-95"
                      title="Fotoğraf Çek / Ekle"
                    >
                      <Camera className="w-3.5 h-3.5 text-blue-300" />
                    </button>
                  )}

                  {/* Stok Rozeti */}
                  <div className="absolute top-2 left-2">
                    <span
                      className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full inline-block backdrop-blur-xs ${
                        product.stockQuantity > 0
                          ? 'bg-emerald-500/90 text-white'
                          : 'bg-rose-500/90 text-white'
                      }`}
                    >
                      {product.stockQuantity > 0 ? (userRole === 'customer' ? 'Stokta' : `${product.stockQuantity} ${product.unit}`) : 'Tükendi'}
                    </span>
                  </div>

                  {/* Özel İskonto / Anlaşmalı Fiyat Rozeti */}
                  {priceInfo.hasSpecialPrice && (
                    <div className="absolute bottom-2 left-2">
                      <span className="flex items-center gap-0.5 text-[9px] font-extrabold text-white bg-emerald-600/95 shadow-sm px-1.5 py-0.5 rounded-md backdrop-blur-xs">
                        <TrendingDown className="w-2.5 h-2.5" />
                        <span>
                          {priceInfo.isAgreedPrice
                            ? `Anlaşmalı${priceInfo.discountPercent > 0 ? ` • %${priceInfo.discountPercent}` : ''}`
                            : `%${priceInfo.discountPercent} İndirim`}
                        </span>
                      </span>
                    </div>
                  )}
                </div>

                {/* Ürün Bilgi Gövdesi */}
                <div className="p-2.5 flex-1 flex flex-col justify-between gap-1.5">
                  <div>
                    {(() => {
                      const { mainCategory, subCategory } = resolveProductCategory(product);
                      return (
                        <div className="flex items-center gap-1 text-[10px] text-slate-400 dark:text-slate-500 overflow-hidden">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCategory(mainCategory);
                            }}
                            className="truncate hover:text-[#FF6000] font-semibold"
                          >
                            {mainCategory}
                          </button>
                          {subCategory && (
                            <>
                              <span className="text-slate-300 dark:text-slate-600 shrink-0">›</span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedCategory(mainCategory);
                                  setSelectedSubCategory(subCategory);
                                }}
                                className="truncate text-[#FF6000] dark:text-orange-400 font-bold hover:underline"
                              >
                                {subCategory}
                              </button>
                            </>
                          )}
                        </div>
                      );
                    })()}

                    <h3 
                      onClick={() => setDetailProduct(product)}
                      className="font-bold text-xs text-slate-900 dark:text-white mt-1 leading-snug line-clamp-2 cursor-pointer hover:text-blue-600 dark:hover:text-emerald-400"
                    >
                      {product.name}
                    </h3>

                    {product.barcode && (
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1 min-w-0">
                        <ColoredBarcode value={product.barcode} className="truncate" />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setBarcodeModalProduct(product);
                          }}
                          className="p-0.5 rounded bg-slate-100 hover:bg-blue-50 dark:bg-slate-800 dark:hover:bg-blue-950/60 text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400 border border-slate-200/90 dark:border-slate-700 shrink-0 transition active:scale-95 cursor-pointer"
                          title="Barkod Görselini Aç"
                          aria-label="Barkod Görselini Aç"
                        >
                          <ScanBarcode className="w-3 h-3" />
                        </button>
                      </div>
                    )}

                    {/* Sıcak Satış Araç Stoğu Rozeti */}
                    {userRole === 'plasiyer' && saleMode === 'hot' && (
                      <div className="mt-1">
                        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-md inline-flex items-center gap-1 ${
                          getVanStockByCode(product.code) > 0
                            ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20'
                            : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/20'
                        }`}>
                          <Truck className="w-2.5 h-2.5" />
                          <span>Araç: {getVanStockByCode(product.code)} {product.unit}</span>
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Fiyat & Sepet Aksiyon Satırı */}
                  <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800">
                    {isQuoteSelectMode && userRole !== 'customer' ? (
                      editingPriceProductId === product.id ? (
                        renderQuoteInlineEditor(product, priceInfo.customerPrice)
                      ) : (
                        (() => {
                          const ov = quoteCustomPrices[product.id];
                          const effectiveQuotePrice = ov
                            ? Number(
                                (
                                  ov.unitPriceInclVat *
                                  (1 - (ov.discountPercent || 0) / 100)
                                ).toFixed(2)
                              )
                            : priceInfo.customerPrice;
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openInlineQuotePriceEditor(product, priceInfo.customerPrice);
                              }}
                              className={`w-full text-left mb-2 rounded-xl px-2 py-1 border transition group/price ${
                                ov
                                  ? 'bg-sky-50 dark:bg-sky-950/50 border-sky-300 dark:border-sky-600'
                                  : 'bg-slate-50/70 dark:bg-slate-800/50 border-dashed border-sky-300/80 dark:border-sky-700/70 hover:bg-sky-50/70 dark:hover:bg-sky-950/30'
                              }`}
                              title="Bu teklife özel fiyat / iskonto girmek için dokunun"
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 truncate">
                                  {ov ? (
                                    <span className="line-through">
                                      {formatCurrency(priceInfo.customerPrice)}
                                    </span>
                                  ) : (
                                    'Teklif Fiyatı'
                                  )}
                                </span>
                                <span className="inline-flex items-center gap-0.5 text-[9px] font-extrabold text-sky-700 dark:text-sky-300 bg-sky-100 dark:bg-sky-900/60 px-1.5 py-0.5 rounded-md shrink-0">
                                  <Pencil className="w-2.5 h-2.5" />
                                  <span>
                                    {ov
                                      ? ov.discountPercent > 0
                                        ? `-%${ov.discountPercent}`
                                        : 'Özel'
                                      : 'Fiyat'}
                                  </span>
                                </span>
                              </div>
                              <div className="text-sm font-extrabold text-sky-600 dark:text-sky-400 leading-tight truncate">
                                {formatCurrency(effectiveQuotePrice)}
                              </div>
                            </button>
                          );
                        })()
                      )
                    ) : priceInfo.hasSpecialPrice ? (
                      <div className="mb-2">
                        <div className="text-[10px] text-slate-400 dark:text-slate-500 line-through leading-none">
                          {formatCurrency(priceInfo.standardPrice)}
                        </div>
                        <div className="text-sm font-extrabold text-emerald-600 dark:text-emerald-400 leading-tight">
                          {formatCurrency(priceInfo.customerPrice)}
                        </div>
                      </div>
                    ) : (
                      <div className="mb-2">
                        <div className="text-[10px] text-slate-400 dark:text-slate-500 leading-none">Birim Fiyat</div>
                        <div className="text-sm font-extrabold text-blue-600 dark:text-blue-400 leading-tight">
                          {formatCurrency(priceInfo.customerPrice)}
                        </div>
                      </div>
                    )}

                    {/* Miktar Sayacı / Sepete Ekle Butonu */}
                    {inCartQty > 0 ? (
                      <div className={`flex items-center justify-between rounded-xl p-1 ${
                        isQuoteSelectMode
                          ? 'bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/60'
                          : userRole === 'customer'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60'
                          : 'bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60'
                      }`}>
                        <button
                          onClick={() => updateCartItemQuantity(product.id, inCartQty - 1)}
                          className="w-6 h-6 bg-white dark:bg-slate-800 text-slate-700 dark:text-white rounded-lg flex items-center justify-center font-bold shadow-xs active:scale-90 transition hover:bg-slate-100 dark:hover:bg-slate-700"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailProduct(product)}
                          className="font-extrabold text-xs text-slate-900 dark:text-white px-1.5 py-0.5 rounded hover:bg-white/80 dark:hover:bg-slate-700/80 transition"
                          title="Miktarı veya teklif fiyatını girmek için dokunun"
                        >
                          {inCartQty}
                        </button>
                        <button
                          onClick={() => updateCartItemQuantity(product.id, inCartQty + 1)}
                          className={`w-6 h-6 text-white rounded-lg flex items-center justify-center font-bold shadow-xs active:scale-90 transition ${
                            isQuoteSelectMode
                              ? 'bg-sky-600 hover:bg-sky-700'
                              : userRole === 'customer'
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : 'bg-blue-600 hover:bg-blue-700'
                          }`}
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => addToCart(product, 1)}
                        disabled={isOutOfStock && !allowOutOfStockSale}
                        className={`w-full flex items-center justify-center gap-1 py-1.5 rounded-xl text-xs font-bold transition active:scale-95 shadow-xs ${
                          isOutOfStock && !allowOutOfStockSale
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 cursor-not-allowed'
                            : isQuoteSelectMode
                            ? 'bg-sky-600 hover:bg-sky-700 text-white'
                            : userRole === 'customer'
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            : 'bg-blue-600 hover:bg-blue-700 text-white'
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{isQuoteSelectMode ? 'Teklife Ekle' : 'Ekle'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* KOMPAKT LİSTE MODU (Plasiyer Hızlı Raf Tarama & Masaüstü Çoklu Sütun) */
        <div className="space-y-2.5 md:space-y-0 md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-3">
          {visibleProducts.map((product, prodIdx) => {
            const inCartQty = getItemQuantityInCart(product.id);
            const isOutOfStock = product.stockQuantity <= 0;
            const priceInfo = calculateCustomerPrice(product, activeCustomer);
            const hasRealPhoto = Boolean(
              product.image &&
                (product.image.startsWith('/') ||
                  product.image.startsWith('http') ||
                  (product.image.startsWith('data:image/') &&
                    !product.image.startsWith('data:image/svg+xml')))
            );
            const imgUrl = getProductImageUrl(product.name, product.category, product.image);
            const fallbackCardUrl = getProductImageUrl(product.name, product.category, undefined);

            return (
              <div
                key={product.id}
                className="bg-white dark:bg-slate-900 rounded-2xl p-3 border border-slate-200 dark:border-slate-800/80 shadow-xs flex flex-col justify-between gap-2.5 transition hover:border-slate-300 dark:hover:border-slate-700"
              >
                {/* Üst Bilgi Satırı */}
                <div className="flex items-start gap-3">
                  {/* Görsel Thumbnail */}
                  <div 
                    onClick={() => setDetailProduct(product)}
                    className={`w-16 h-16 rounded-xl shrink-0 overflow-hidden cursor-pointer relative group border border-slate-100 dark:border-slate-800 ${
                      hasRealPhoto ? 'bg-white' : 'bg-slate-100 dark:bg-slate-800'
                    }`}
                  >
                    <img 
                      key={imgUrl}
                      src={imgUrl} 
                      alt={product.name} 
                      onError={(e) =>
                        handleProductImageError(
                          e,
                          fallbackCardUrl,
                          'w-full h-full object-cover transition-transform group-hover:scale-105'
                        )
                      }
                      className={`w-full h-full transition-transform group-hover:scale-105 ${
                        hasRealPhoto ? 'object-contain p-1 bg-white' : 'object-cover'
                      }`}
                      loading={prodIdx < 6 ? 'eager' : 'lazy'}
                      fetchPriority={prodIdx < 4 ? 'high' : 'auto'}
                      decoding="async"
                    />
                    <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                      <Eye className="w-4 h-4" />
                    </div>
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {userRole !== 'customer' && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setPhotoProduct(product);
                          }}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition inline-flex items-center gap-1 font-medium"
                          title="Fotoğraf Çek / Ekle"
                        >
                          <Camera className="w-2.5 h-2.5" />
                          <span className="text-[9px]">Fotoğraf</span>
                        </button>
                      )}
                      {(() => {
                        const { mainCategory, subCategory } = resolveProductCategory(product);
                        return (
                          <div className="inline-flex items-center gap-1 text-[10px] text-slate-400 dark:text-slate-500 max-w-full overflow-hidden">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCategory(mainCategory);
                              }}
                              className="truncate hover:text-[#FF6000] font-semibold"
                            >
                              {mainCategory}
                            </button>
                            {subCategory && (
                              <>
                                <span className="text-slate-300 dark:text-slate-600 shrink-0">›</span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedCategory(mainCategory);
                                    setSelectedSubCategory(subCategory);
                                  }}
                                  className="truncate text-[#FF6000] dark:text-orange-400 font-bold hover:underline"
                                >
                                  {subCategory}
                                </button>
                              </>
                            )}
                          </div>
                        );
                      })()}

                      {/* Size Özel / Anlaşmalı Fiyat İndirim Rozeti */}
                      {priceInfo.hasSpecialPrice && (
                        <span className="flex items-center gap-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800/50 px-1.5 py-0.5 rounded-full">
                          <TrendingDown className="w-2.5 h-2.5" />
                          <span>
                            {priceInfo.isAgreedPrice
                              ? `Anlaşmalı Fiyat${priceInfo.discountPercent > 0 ? ` (-%${priceInfo.discountPercent})` : ''}`
                              : `%${priceInfo.discountPercent} Avantajlı`}
                          </span>
                        </span>
                      )}
                    </div>

                    <h3 
                      onClick={() => setDetailProduct(product)}
                      className="font-bold text-sm text-slate-900 dark:text-white mt-1 leading-snug cursor-pointer hover:text-blue-600 dark:hover:text-emerald-400"
                    >
                      {product.name}
                    </h3>

                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold">Barkod:</span>
                      <ColoredBarcode value={product.barcode} fallback="-" />
                      {product.barcode && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setBarcodeModalProduct(product);
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 dark:bg-slate-800 dark:hover:bg-blue-950/60 text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400 border border-slate-200/90 dark:border-slate-700 text-[10px] font-bold transition active:scale-95 cursor-pointer"
                          title="Barkod Görselini Aç"
                        >
                          <ScanBarcode className="w-3 h-3 shrink-0" />
                          <span>Barkod</span>
                        </button>
                      )}
                    </div>

                    {/* Sıcak Satış Araç Stoğu Rozeti */}
                    {userRole === 'plasiyer' && saleMode === 'hot' && (
                      <div className="mt-1">
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md inline-flex items-center gap-1 ${
                          getVanStockByCode(product.code) > 0
                            ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20'
                            : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/20'
                        }`}>
                          <Truck className="w-3 h-3" />
                          <span>Araç Stoğu: {getVanStockByCode(product.code)} {product.unit}</span>
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Stok Miktarı Rozeti */}
                  <div className="text-right shrink-0">
                    {userRole === 'customer' ? (
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-block ${
                          product.stockQuantity > 0
                            ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                            : 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300'
                        }`}
                      >
                        {product.stockQuantity > 0 ? 'Stokta Var' : 'Tükendi'}
                      </span>
                    ) : (
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-block ${
                          product.stockQuantity > 20
                            ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                            : product.stockQuantity > 0
                            ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300'
                            : 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300'
                        }`}
                      >
                        {product.stockQuantity > 0
                          ? `${product.stockQuantity} ${product.unit}`
                          : 'Tükendi'}
                      </span>
                    )}

                    <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">
                      KDV: %{product.vatRate}
                    </div>
                  </div>
                </div>

                {/* Alt Fiyat ve Sepet Aksiyon Satırı */}
                {isQuoteSelectMode && userRole !== 'customer' && editingPriceProductId === product.id && (
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                    {renderQuoteInlineEditor(product, priceInfo.customerPrice)}
                  </div>
                )}

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    {isQuoteSelectMode && userRole !== 'customer' ? (
                      (() => {
                        const ov = quoteCustomPrices[product.id];
                        const effectiveQuotePrice = ov
                          ? Number(
                              (
                                ov.unitPriceInclVat *
                                (1 - (ov.discountPercent || 0) / 100)
                              ).toFixed(2)
                            )
                          : priceInfo.customerPrice;
                        return (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openInlineQuotePriceEditor(product, priceInfo.customerPrice);
                            }}
                            className={`text-left rounded-xl px-2.5 py-1 border transition max-w-full ${
                              ov
                                ? 'bg-sky-50 dark:bg-sky-950/50 border-sky-300 dark:border-sky-600'
                                : 'bg-slate-50/70 dark:bg-slate-800/50 border-dashed border-sky-300/80 dark:border-sky-700/70 hover:bg-sky-50/70 dark:hover:bg-sky-950/30'
                            }`}
                            title="Bu teklife özel fiyat / iskonto girmek için dokunun"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] text-slate-400 dark:text-slate-500">
                                {ov ? (
                                  <span className="line-through">
                                    {formatCurrency(priceInfo.customerPrice)}
                                  </span>
                                ) : (
                                  'Teklif Birim Fiyatı'
                                )}
                              </span>
                              <span className="inline-flex items-center gap-0.5 text-[9px] font-extrabold text-sky-700 dark:text-sky-300 bg-sky-100 dark:bg-sky-900/60 px-1.5 py-0.5 rounded-md">
                                <Pencil className="w-2.5 h-2.5" />
                                <span>
                                  {ov
                                    ? ov.discountPercent > 0
                                      ? `Teklif Özel (-%${ov.discountPercent})`
                                      : 'Teklif Özel'
                                    : 'Fiyatı Değiştir'}
                                </span>
                              </span>
                            </div>
                            <div className="text-base font-extrabold text-sky-600 dark:text-sky-400 leading-tight">
                              {formatCurrency(effectiveQuotePrice)}
                              <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1">
                                / {product.unit}
                              </span>
                            </div>
                          </button>
                        );
                      })()
                    ) : priceInfo.hasSpecialPrice ? (
                      <div>
                        <div className="text-[10px] text-slate-400 dark:text-slate-500 line-through leading-none">
                          {formatCurrency(priceInfo.standardPrice)}
                        </div>
                        <div className="flex items-baseline gap-1 mt-0.5">
                          <span className="text-base font-extrabold text-emerald-600 dark:text-emerald-400 leading-tight">
                            {formatCurrency(priceInfo.customerPrice)}
                          </span>
                          <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 px-1 rounded">
                            Size Özel
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <div className="text-[10px] text-slate-400 dark:text-slate-500">Birim Fiyat</div>
                        <div className="text-base font-extrabold text-blue-600 dark:text-blue-400 leading-tight">
                          {formatCurrency(priceInfo.customerPrice)}
                          <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1">
                            / {product.unit}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="shrink-0">
                    {inCartQty > 0 ? (
                      <div className={`flex items-center rounded-xl p-1 gap-2 ${
                        isQuoteSelectMode
                          ? 'bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/60'
                          : userRole === 'customer'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60'
                          : 'bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60'
                      }`}>
                        <button
                          onClick={() => updateCartItemQuantity(product.id, inCartQty - 1)}
                          className="w-7 h-7 bg-white dark:bg-slate-800 text-slate-700 dark:text-white rounded-lg flex items-center justify-center font-bold shadow-xs active:scale-90 transition hover:bg-slate-100 dark:hover:bg-slate-700"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailProduct(product)}
                          className="font-extrabold text-sm text-slate-900 dark:text-white px-2 py-0.5 rounded hover:bg-white/80 dark:hover:bg-slate-700/80 transition"
                          title="Miktarı veya teklif fiyatını girmek için dokunun"
                        >
                          {inCartQty}
                        </button>
                        <button
                          onClick={() => updateCartItemQuantity(product.id, inCartQty + 1)}
                          className={`w-7 h-7 text-white rounded-lg flex items-center justify-center font-bold shadow-xs active:scale-90 transition ${
                            isQuoteSelectMode
                              ? 'bg-sky-600 hover:bg-sky-700'
                              : userRole === 'customer'
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : 'bg-blue-600 hover:bg-blue-700'
                          }`}
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => addToCart(product, 1)}
                        disabled={isOutOfStock && !allowOutOfStockSale}
                        className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold transition active:scale-95 shadow-xs ${
                          isOutOfStock && !allowOutOfStockSale
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 cursor-not-allowed'
                            : isQuoteSelectMode
                            ? 'bg-sky-600 hover:bg-sky-700 text-white'
                            : userRole === 'customer'
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            : 'bg-blue-600 hover:bg-blue-700 text-white'
                        }`}
                      >
                        <Plus className="w-4 h-4" />
                        <span>{isQuoteSelectMode ? 'Teklife Ekle' : 'Sepete Ekle'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Alt Sayfalama & Sayfa Başına Ürün Seçim Barı */}
      {totalProducts > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-xs space-y-3">
          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-1 sm:gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => handlePageChange(safeCurrentPage - 1)}
                disabled={safeCurrentPage <= 1}
                className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-1 transition active:scale-95"
              >
                <ChevronLeft className="w-4 h-4" />
                <span className="hidden sm:inline">Önceki</span>
              </button>

              {pageNumbers.map((item, idx) =>
                item === 'ellipsis' ? (
                  <span
                    key={`ellipsis-${idx}`}
                    className="px-1.5 text-xs font-bold text-slate-400 select-none"
                  >
                    ...
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    onClick={() => handlePageChange(item)}
                    className={`min-w-9 h-9 px-2.5 rounded-xl text-xs font-extrabold transition active:scale-95 border ${
                      item === safeCurrentPage
                        ? userRole === 'customer'
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                          : 'bg-blue-600 text-white border-blue-600 shadow-sm'
                        : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    {item}
                  </button>
                )
              )}

              <button
                type="button"
                onClick={() => handlePageChange(safeCurrentPage + 1)}
                disabled={safeCurrentPage >= totalPages}
                className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-1 transition active:scale-95"
              >
                <span className="hidden sm:inline">Sonraki</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex-wrap text-xs">
            <span className="text-slate-500 dark:text-slate-400 font-medium">
              Gösterilen:{' '}
              <strong className="text-slate-900 dark:text-white">
                {startIndex + 1}–{endIndex}
              </strong>{' '}
              / {totalProducts.toLocaleString('tr-TR')} ürün
            </span>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                Sayfa Başına:
              </span>
              <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80">
                {PAGE_SIZE_OPTIONS.map((size) => {
                  const isSelected = pageSize === size;
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => handlePageSizeChange(size)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-extrabold transition ${
                        isSelected
                          ? userRole === 'customer'
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'bg-blue-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Ürün Detay & Hızlı Bakış Modalı */}
      <ProductDetailModal
        isOpen={detailProduct !== null}
        product={detailProduct}
        onClose={() => setDetailProduct(null)}
        activeCustomer={activeCustomer}
      />

      {/* Ürün Fotoğrafı Çekme / Yükleme Modalı */}
      <ProductPhotoModal
        product={photoProduct}
        isOpen={Boolean(photoProduct)}
        onClose={() => setPhotoProduct(null)}
      />

      {/* Ürün WEBP Barkod Görseli Gösterim Modalı */}
      <ProductBarcodeModal
        isOpen={Boolean(barcodeModalProduct)}
        product={barcodeModalProduct}
        onClose={() => setBarcodeModalProduct(null)}
      />

      {/* Yüzen Alt Çubuk: Teklif Ürün Seçim Modu ("Devam Et") veya Hızlı Sepet Özeti */}
      {userRole !== 'customer' && isQuoteSelectMode ? (
        <div className="fixed bottom-[calc(env(safe-area-inset-bottom,0px)+4.75rem)] md:bottom-6 left-3 right-3 md:left-auto md:right-8 md:w-[430px] max-w-lg z-30">
          <div className="bg-slate-900 dark:bg-slate-950 text-white rounded-2xl p-3.5 shadow-2xl flex items-center justify-between gap-2.5 border border-sky-500/50">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-sky-600 flex items-center justify-center text-white relative shadow-sm shrink-0">
                <FileSignature className="w-5 h-5" />
                {cartSummary.totalItems > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 bg-emerald-500 text-white text-[10px] font-bold w-5 h-5 rounded-full flex items-center justify-center border-2 border-slate-900">
                    {cartSummary.totalItems}
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <span className="text-[11px] text-sky-300 font-bold block truncate">
                  {cartSummary.totalItems > 0
                    ? `Teklif Sepeti (${cart.length} Kalem)`
                    : 'Teklif İçin Ürün Seçiniz'}
                </span>
                <span className="font-extrabold text-sm text-white block truncate">
                  {cartSummary.totalItems > 0
                    ? formatCurrency(quoteGrandTotal)
                    : 'Ürünlerden + Teklife Ekle seçin'}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                if (cartSummary.totalItems <= 0) {
                  setScanToast({
                    message: 'Devam etmek için lütfen önce listeden en az 1 ürün ekleyin.',
                    success: false,
                  });
                  setTimeout(() => setScanToast(null), 3000);
                  return;
                }
                openQuoteCompletionModal(quoteTargetCustomer || activeCustomer);
              }}
              className="shrink-0 inline-flex items-center gap-1.5 text-xs sm:text-sm font-extrabold px-4 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-600 text-white shadow-md shadow-sky-500/25 transition active:scale-95"
            >
              <span>Devam Et</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </div>
        </div>
      ) : (
        cartSummary.totalItems > 0 && (
          <div className="fixed bottom-[calc(env(safe-area-inset-bottom,0px)+4.75rem)] md:bottom-6 left-3 right-3 md:left-auto md:right-8 md:w-[420px] max-w-lg z-30">
            <div
              onClick={() => setActiveTab('cart')}
              className={`text-white rounded-2xl p-3.5 shadow-2xl flex items-center justify-between gap-2 cursor-pointer border active:scale-[0.99] transition ${
                userRole === 'customer'
                  ? 'bg-slate-900 dark:bg-emerald-950 border-emerald-600/40 hover:bg-slate-850'
                  : 'bg-slate-900 dark:bg-slate-950 border-slate-700 dark:border-slate-800 hover:bg-slate-850'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center text-white relative shadow-sm shrink-0 ${
                    userRole === 'customer' ? 'bg-emerald-600' : 'bg-blue-600'
                  }`}
                >
                  <ShoppingBag className="w-5 h-5" />
                  <span className="absolute -top-1.5 -right-1.5 bg-rose-500 text-white text-[10px] font-bold w-5 h-5 rounded-full flex items-center justify-center border-2 border-slate-900">
                    {cartSummary.totalItems}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="text-xs text-slate-400 block truncate">Sepet Toplamı</span>
                  <span className="font-bold text-sm text-emerald-400 block truncate">
                    {formatCurrency(cartSummary.grandTotal)}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {userRole !== 'customer' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openQuoteCompletionModal(activeCustomer);
                    }}
                    className="flex items-center gap-1 text-xs font-bold px-2.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white shadow-sm transition active:scale-95"
                    title="Seçili ürünlerle Kurumsal Teklif hazırla"
                  >
                    <FileSignature className="w-3.5 h-3.5 shrink-0" />
                    <span>Teklif</span>
                  </button>
                )}

                <div
                  className={`flex items-center gap-1 text-xs font-bold px-3 py-2 rounded-xl text-white shadow-sm ${
                    userRole === 'customer'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-blue-600 hover:bg-blue-700'
                  }`}
                >
                  <span>Sepeti Gör</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </div>
              </div>
            </div>
          </div>
        )
      )}
    </div>
  );
};
