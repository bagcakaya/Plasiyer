import React, { useMemo, useState } from 'react';
import {
  X,
  Plus,
  Minus,
  MapPin,
  Package,
  ShoppingCart,
  ScanBarcode,
  AlertCircle,
  RefreshCw,
  TrendingDown,
  Tag,
  Eye,
  Loader2,
} from 'lucide-react';
import type { Product } from '../types';
import { useApp } from '../context/AppContext';
import { resolveMediaAssetUrl } from '../services/apiService';
import { ColoredBarcode } from './ColoredBarcode';

export type ScannedCardMode = 'cart' | 'price_check' | 'label';

interface ScannedProductInfoCardProps {
  product: Product;
  /** Kullanıcı "Sepete Ekle" veya "Etiket Gönder" dediğinde çağrılır */
  onAdd: (quantity: number) => void;
  onClose: () => void;
  /** İsteğe bağlı "Tekrar Okut" butonu */
  onRescan?: () => void;
  mode?: ScannedCardMode;
  isSubmitting?: boolean;
  submitError?: string | null;
  className?: string;
}

const formatTL = (val: number) =>
  `${(Number(val) || 0).toLocaleString('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ₺`;

const formatQty = (val: number) =>
  (Number(val) || 0).toLocaleString('tr-TR', { maximumFractionDigits: 3 });

/**
 * Barkod okutulduğunda gösterilen bilgi formu:
 * Ürün fiyatı (müşteriye özel / anlaşmalı fiyat dahil) ve lokasyon bazlı stok durumlarını gösterir.
 * Ürünü sepete OTOMATİK eklemez; yalnızca kullanıcı "Sepete Ekle" butonuna basarsa onAdd çağrılır.
 */
export const ScannedProductInfoCard: React.FC<ScannedProductInfoCardProps> = ({
  product,
  onAdd,
  onClose,
  onRescan,
  mode = 'cart',
  isSubmitting = false,
  submitError = null,
  className = '',
}) => {
  const {
    cart,
    calculateCustomerPrice,
    selectedCustomer,
    currentCustomerUser,
    userRole,
    canSellOutOfStock,
    isQuoteSelectMode,
  } = useApp();

  const [qtyDraft, setQtyDraft] = useState<string>('1');

  const activeCustomer = userRole === 'customer' ? currentCustomerUser : selectedCustomer;
  const priceInfo = calculateCustomerPrice(product, activeCustomer);
  const totalStock = Number(product.stockQuantity || 0);
  const unit = product.unit || 'Adet';
  const inCartQty =
    cart.find((i) => i.productId === product.id && !i.isGift)?.quantity || 0;

  const isCartMode = mode === 'cart';
  const isLabelMode = mode === 'label';
  const isPriceCheckMode = mode === 'price_check';

  const isBlockedOutOfStock =
    isCartMode && totalStock <= 0 && !canSellOutOfStock && !isQuoteSelectMode;

  const parsedQty = (() => {
    const n = parseFloat(String(qtyDraft || '').replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (isLabelMode) {
      return Math.min(500, Math.max(1, Math.round(n)));
    }
    return Number(n.toFixed(4));
  })();

  const imgUrl = product.image
    ? product.image.startsWith('data:')
      ? product.image
      : resolveMediaAssetUrl(product.image) || product.image
    : undefined;

  const locationStockEntries = useMemo<Array<[string, number]>>(() => {
    if (product.locationStocks && Object.keys(product.locationStocks).length > 0) {
      return Object.entries(product.locationStocks)
        .map(([locName, qty]) => [locName.trim(), Number(qty || 0)] as [string, number])
        .filter(([locName]) => Boolean(locName))
        .sort((a, b) => {
          const aMerkez = a[0].toLocaleUpperCase('tr-TR') === 'MERKEZ' ? -1 : 0;
          const bMerkez = b[0].toLocaleUpperCase('tr-TR') === 'MERKEZ' ? -1 : 0;
          if (aMerkez !== bMerkez) return aMerkez - bMerkez;
          if (b[1] !== a[1]) return b[1] - a[1];
          return a[0].localeCompare(b[0], 'tr-TR');
        });
    }
    return [['Merkez', totalStock]];
  }, [product.locationStocks, totalStock]);

  const changeQty = (delta: number) => {
    if (isLabelMode) {
      const base = parsedQty > 0 ? Math.round(parsedQty) : 1;
      const next = Math.min(500, Math.max(1, base + delta));
      setQtyDraft(String(next));
      return;
    }
    const next = Math.max(1, Number(((parsedQty || 0) + delta).toFixed(4)));
    setQtyDraft(String(next));
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={`w-full bg-white dark:bg-slate-900 text-slate-900 dark:text-white rounded-3xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden ${className}`}
    >
      {/* Başlık */}
      <div className="px-4 py-2.5 flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50">
        <span
          className={`inline-flex items-center gap-1.5 text-xs font-extrabold ${
            isLabelMode
              ? 'text-amber-700 dark:text-amber-300'
              : isPriceCheckMode
              ? 'text-indigo-700 dark:text-indigo-300'
              : 'text-blue-700 dark:text-blue-300'
          }`}
        >
          {isLabelMode ? (
            <Tag className="w-4 h-4" />
          ) : isPriceCheckMode ? (
            <Eye className="w-4 h-4" />
          ) : (
            <ScanBarcode className="w-4 h-4" />
          )}
          <span>
            {isLabelMode
              ? 'Etiket Gönder • Barkod Okundu'
              : isPriceCheckMode
              ? 'Fiyat Gör • Barkod Okundu'
              : 'Barkod Okundu'}
          </span>
        </span>
        <button
          type="button"
          onClick={onClose}
          disabled={isSubmitting}
          className="p-1.5 rounded-xl text-slate-500 hover:text-rose-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer disabled:opacity-50"
          aria-label="Kapat"
          title="Kapat"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-4 space-y-3 max-h-[64dvh] overflow-y-auto overscroll-contain">
        {/* Ürün Bilgisi */}
        <div className="flex items-start gap-3">
          <div className="w-16 h-16 rounded-2xl bg-white border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden shrink-0">
            {imgUrl ? (
              <img src={imgUrl} alt={product.name} className="w-full h-full object-contain p-1" />
            ) : (
              <Package className="w-6 h-6 text-slate-400" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm sm:text-base font-black leading-snug line-clamp-2">
              {product.name}
            </h3>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
              {product.barcode ? (
                <ColoredBarcode value={product.barcode} />
              ) : (
                <span className="font-mono">{product.code}</span>
              )}
              {product.category && (
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 truncate">
                  {product.category}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Fiyat */}
        <div className="p-3 rounded-2xl bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900/60 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <span className="text-[10px] font-extrabold uppercase tracking-wide text-blue-700/80 dark:text-blue-300/80 block">
              {priceInfo.isAgreedPrice ? 'Anlaşmalı Fiyat' : 'Birim Fiyat'}
            </span>
            {priceInfo.hasSpecialPrice && priceInfo.standardPrice > priceInfo.customerPrice && (
              <span className="text-xs text-slate-400 line-through block leading-none mt-0.5">
                {formatTL(priceInfo.standardPrice)}
              </span>
            )}
            <span className="text-xl sm:text-2xl font-black text-blue-700 dark:text-blue-300 leading-tight block">
              {formatTL(priceInfo.customerPrice)}
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-1">
                / {unit}
              </span>
            </span>
          </div>
          <div className="text-right shrink-0 space-y-1">
            {priceInfo.hasSpecialPrice && priceInfo.discountPercent > 0 && (
              <span className="inline-flex items-center gap-0.5 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300">
                <TrendingDown className="w-3 h-3" />
                -%{priceInfo.discountPercent}
              </span>
            )}
            <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 block">
              KDV %{product.vatRate ?? 20} Dahil
            </span>
          </div>
        </div>

        {/* Lokasyon Bazlı Stok Durumu */}
        {userRole === 'customer' ? (
          <div
            className={`px-3 py-2 rounded-2xl text-xs font-extrabold text-center ${
              totalStock > 0
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
            }`}
          >
            {totalStock > 0 ? 'Stokta Mevcut' : 'Stokta Yok'}
          </div>
        ) : (
          <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/55 border border-slate-200/90 dark:border-slate-700/80 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-extrabold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                <MapPin className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>Lokasyon Bazlı Stok</span>
              </span>
              <span
                className={`text-[11px] font-black ${
                  totalStock > 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                Toplam: {formatQty(totalStock)} {unit}
              </span>
            </div>
            <div
              className={`grid ${
                locationStockEntries.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
              } gap-1.5`}
            >
              {locationStockEntries.map(([locName, qty]) => {
                const hasStock = qty > 0;
                return (
                  <div
                    key={locName}
                    className={`px-2.5 py-1.5 rounded-xl border flex items-center justify-between gap-1.5 ${
                      hasStock
                        ? 'bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-200/90 dark:border-emerald-800/60'
                        : 'bg-white dark:bg-slate-900/70 border-slate-200/80 dark:border-slate-800'
                    }`}
                  >
                    <span
                      className="font-bold text-[11px] text-slate-700 dark:text-slate-200 truncate"
                      title={locName}
                    >
                      {locName}
                    </span>
                    <span
                      className={`font-black text-xs shrink-0 ${
                        hasStock
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-500 dark:text-rose-400'
                      }`}
                    >
                      {formatQty(qty)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {isCartMode && inCartQty > 0 && (
          <div className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
            <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
            <span>
              Bu ürün sepette zaten {formatQty(inCartQty)} {unit} var. Ekle derseniz üzerine eklenir.
            </span>
          </div>
        )}

        {isBlockedOutOfStock && (
          <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-[11px] font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>Ürün stokta yok. Stoksuz satış yetkiniz olmadığı için sepete eklenemez.</span>
          </div>
        )}

        {submitError && (
          <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-[11px] font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{submitError}</span>
          </div>
        )}

        {/* Miktar */}
        {!isPriceCheckMode && !isBlockedOutOfStock && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-extrabold text-slate-600 dark:text-slate-300">
              {isLabelMode ? 'Etiket Miktarı' : 'Miktar'}
            </span>
            <div className="inline-flex items-center rounded-xl border-2 border-blue-500 bg-white dark:bg-slate-800 overflow-hidden">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => changeQty(-1)}
                className="w-10 h-10 flex items-center justify-center hover:bg-slate-100 dark:hover:bg-slate-700 transition active:scale-95 cursor-pointer disabled:opacity-50"
                aria-label="Azalt"
              >
                <Minus className="w-4 h-4" />
              </button>
              <input
                type="text"
                inputMode={isLabelMode ? 'numeric' : 'decimal'}
                disabled={isSubmitting}
                value={qtyDraft}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) =>
                  setQtyDraft(
                    isLabelMode
                      ? e.target.value.replace(/[^0-9]/g, '')
                      : e.target.value.replace(/[^0-9.,]/g, '')
                  )
                }
                onBlur={() => {
                  if (parsedQty <= 0) setQtyDraft('1');
                  else if (isLabelMode) setQtyDraft(String(parsedQty));
                }}
                className="w-16 h-10 text-center text-sm font-black bg-transparent focus:outline-none disabled:opacity-50"
                aria-label="Miktar"
              />
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => changeQty(1)}
                className="w-10 h-10 flex items-center justify-center bg-blue-600 hover:bg-blue-700 text-white transition active:scale-95 cursor-pointer disabled:opacity-50"
                aria-label="Artır"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Aksiyonlar */}
      <div className="px-4 pb-4 pt-1 flex items-center gap-2">
        {isPriceCheckMode ? (
          <>
            {onRescan && (
              <button
                type="button"
                onClick={onRescan}
                className="flex-1 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-extrabold flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Tekrar Okut</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-extrabold flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/25 transition active:scale-95 cursor-pointer"
            >
              <span>Kapat</span>
            </button>
          </>
        ) : (
          <>
            {onRescan ? (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onRescan}
                className="flex-1 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-extrabold flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Tekrar Okut</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onClose}
                className="flex-1 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-extrabold transition active:scale-95 cursor-pointer disabled:opacity-50"
              >
                Vazgeç
              </button>
            )}
            <button
              type="button"
              disabled={isSubmitting || isBlockedOutOfStock || parsedQty <= 0}
              onClick={() => {
                if (isSubmitting || isBlockedOutOfStock || parsedQty <= 0) return;
                onAdd(parsedQty);
              }}
              className="flex-[1.4] py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-500 text-white text-xs sm:text-sm font-extrabold flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/25 transition active:scale-95 cursor-pointer disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Gönderiliyor...</span>
                </>
              ) : isLabelMode ? (
                <>
                  <Tag className="w-4 h-4" />
                  <span>
                    Etiket Gönder{parsedQty > 0 ? ` (${formatQty(parsedQty)})` : ''}
                  </span>
                </>
              ) : (
                <>
                  <ShoppingCart className="w-4 h-4" />
                  <span>
                    Sepete Ekle
                    {parsedQty > 0 && !isBlockedOutOfStock ? ` (${formatQty(parsedQty)})` : ''}
                  </span>
                </>
              )}
            </button>
          </>
        )}
      </div>
    </div>
  );
};
