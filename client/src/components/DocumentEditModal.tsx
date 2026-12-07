import React, { useState, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  X,
  Save,
  Plus,
  Minus,
  Trash2,
  Search,
  User,
  FileCheck,
  Receipt,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import { filterCustomersForPlasiyer } from '../utils/plasiyerScope';
import type { Customer, Order, OrderItem, Product } from '../types';
import { ColoredBarcode } from './ColoredBarcode';

interface DocumentEditModalProps {
  isOpen: boolean;
  order: Order | null;
  onClose: () => void;
  onSaved?: (updatedOrder: Order) => void;
}

const recalculateItemsAndTotals = (rawItems: OrderItem[]) => {
  let subtotalExcl = 0;
  let discountExcl = 0;
  let grandTotalIncl = 0;

  const items: OrderItem[] = rawItems.map((it) => {
    const qty = Math.max(0.01, Number(Number(it.quantity || 1).toFixed(4)));
    const unitPrice = Math.max(0, Number(Number(it.unitPrice || 0).toFixed(4)));
    const vatRate = Math.min(100, Math.max(0, Number(it.vatRate ?? 20)));
    const vatMult = 1 + vatRate / 100;
    const rawDisc = Number(it.discountPercent || 0);
    const disc = it.isGift ? 100 : Math.min(99.99, Math.max(0, rawDisc));
    const netPrice = it.isGift ? 0 : Number((unitPrice * (1 - disc / 100)).toFixed(4));
    const lineGrandIncl = it.isGift ? 0 : Number((netPrice * qty).toFixed(2));
    const grossExcl = it.isGift ? 0 : (unitPrice * qty) / vatMult;
    const lineDiscExcl = it.isGift ? 0 : grossExcl * (disc / 100);
    const netExcl = it.isGift ? 0 : lineGrandIncl / vatMult;
    const vatAmount = it.isGift ? 0 : Number((lineGrandIncl - netExcl).toFixed(2));

    subtotalExcl += grossExcl;
    discountExcl += lineDiscExcl;
    grandTotalIncl += lineGrandIncl;

    return {
      ...it,
      quantity: qty,
      unitPrice,
      discountPercent: disc,
      vatRate,
      netPrice,
      totalAmount: lineGrandIncl,
      vatAmount,
      grandTotal: lineGrandIncl,
    };
  });

  const subtotal = Number(subtotalExcl.toFixed(2));
  const totalDiscount = Number(discountExcl.toFixed(2));
  const grandTotal = Math.max(0, Number(grandTotalIncl.toFixed(2)));
  const totalVat = Math.max(0, Number((grandTotal - (subtotal - totalDiscount)).toFixed(2)));

  return {
    items,
    subtotal,
    totalDiscount,
    totalVat,
    grandTotal,
  };
};

export const DocumentEditModal: React.FC<DocumentEditModalProps> = ({
  isOpen,
  order,
  onClose,
  onSaved,
}) => {
  const { updateExistingDocument, calculateCustomerPrice, currentUser, isCompanyManager } =
    useApp();

  const rawCustomers = useLiveQuery(() => db.customers.toArray(), []) || [];
  const allCustomers = useMemo(
    () => filterCustomersForPlasiyer(rawCustomers, currentUser, isCompanyManager),
    [rawCustomers, currentUser, isCompanyManager]
  );
  const allProducts = useLiveQuery(() => db.products.toArray(), []) || [];

  const [selectedCust, setSelectedCust] = useState<Customer | null>(null);
  const [showCustPicker, setShowCustPicker] = useState(false);
  const [custQuery, setCustQuery] = useState('');

  const [draftItems, setDraftItems] = useState<OrderItem[]>([]);
  const [notes, setNotes] = useState('');

  const [showProductPicker, setShowProductPicker] = useState(false);
  const [prodQuery, setProdQuery] = useState('');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !order) return;
    setDraftItems((order.items || []).map((it) => ({ ...it })));
    setNotes(order.notes || '');
    setShowCustPicker(false);
    setCustQuery('');
    setShowProductPicker(false);
    setProdQuery('');
    setErrorMsg(null);
    setSuccessMsg(null);

    const matched =
      allCustomers.find(
        (c) =>
          (order.customerId && c.id === order.customerId) ||
          (order.customerCode && c.code === order.customerCode)
      ) || null;
    setSelectedCust(matched);
  }, [isOpen, order, allCustomers.length]);

  const computed = useMemo(() => recalculateItemsAndTotals(draftItems), [draftItems]);

  const filteredCustomers = useMemo(() => {
    const q = custQuery.trim().toLocaleLowerCase('tr-TR');
    if (!q) return allCustomers.slice(0, 30);
    return allCustomers
      .filter(
        (c) =>
          c.name.toLocaleLowerCase('tr-TR').includes(q) ||
          c.code.toLocaleLowerCase('tr-TR').includes(q)
      )
      .slice(0, 30);
  }, [allCustomers, custQuery]);

  const filteredProducts = useMemo(() => {
    const q = prodQuery.trim().toLocaleLowerCase('tr-TR');
    if (!q) return allProducts.slice(0, 25);
    return allProducts
      .filter(
        (p) =>
          p.name.toLocaleLowerCase('tr-TR').includes(q) ||
          p.code.toLocaleLowerCase('tr-TR').includes(q) ||
          (p.barcode || '').toLocaleLowerCase('tr-TR').includes(q)
      )
      .slice(0, 25);
  }, [allProducts, prodQuery]);

  if (!isOpen || !order) return null;

  const isInvoice =
    order.documentType === 'invoice' ||
    String(order.erp12DocNo || order.tempId || '')
      .toUpperCase()
      .startsWith('STS FTRS-') ||
    String(order.tempId || '').toUpperCase().startsWith('FTR-');

  const docLabel = isInvoice ? 'Satış Faturası' : 'Satış Fişi';
  const docNoDisplay = order.erp12DocNo || order.tempId;

  const formatCurrency = (val: number) =>
    new Intl.NumberFormat('tr-TR', {
      style: 'currency',
      currency: 'TRY',
      minimumFractionDigits: 2,
    }).format(val);

  const handleUpdateField = (
    idx: number,
    field: 'quantity' | 'unitPrice' | 'discountPercent' | 'vatRate',
    val: number
  ) => {
    setDraftItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, [field]: val } : it))
    );
  };

  const handleRemoveItem = (idx: number) => {
    if (draftItems.length <= 1) {
      setErrorMsg('Belgede en az 1 ürün kalemi bulunmalıdır.');
      return;
    }
    setErrorMsg(null);
    setDraftItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleAddProduct = (prod: Product) => {
    setErrorMsg(null);
    const priceInfo = calculateCustomerPrice(prod, selectedCust);
    const unitPrice = priceInfo.customerPrice || prod.price1 || 0;
    const discountPercent = priceInfo.discountPercent || 0;
    const vatRate = prod.vatRate ?? 20;

    setDraftItems((prev) => {
      const existingIdx = prev.findIndex(
        (it) => !it.isGift && (it.productCode === prod.code || it.productId === prod.id)
      );
      if (existingIdx >= 0) {
        return prev.map((it, i) =>
          i === existingIdx ? { ...it, quantity: Number((it.quantity + 1).toFixed(4)) } : it
        );
      }
      const newItem: OrderItem = {
        productId: prod.id,
        productCode: prod.code,
        productName: prod.name,
        unit: prod.unit || 'ADET',
        quantity: 1,
        unitPrice,
        discountPercent,
        vatRate,
        netPrice: unitPrice * (1 - discountPercent / 100),
        totalAmount: unitPrice * (1 - discountPercent / 100),
        vatAmount: 0,
        grandTotal: unitPrice * (1 - discountPercent / 100),
      };
      return [...prev, newItem];
    });
    setShowProductPicker(false);
    setProdQuery('');
  };

  const handleSave = async () => {
    setErrorMsg(null);
    if (computed.items.length === 0) {
      setErrorMsg('En az 1 ürün kalemi bulunmalıdır.');
      return;
    }

    setSaving(true);
    try {
      const updatedOrder: Order = {
        ...order,
        documentType: isInvoice ? 'invoice' : 'receipt',
        customerId: selectedCust?.id || order.customerId,
        customerCode: selectedCust?.code || order.customerCode,
        customerName: selectedCust?.name || order.customerName,
        customerTaxOffice: selectedCust?.taxOffice ?? order.customerTaxOffice,
        customerTaxNumber: selectedCust?.taxNumber ?? order.customerTaxNumber,
        customerAddress: selectedCust?.address ?? order.customerAddress,
        items: computed.items,
        subtotal: computed.subtotal,
        totalDiscount: computed.totalDiscount,
        totalVat: computed.totalVat,
        grandTotal: computed.grandTotal,
        notes: notes.trim(),
      };

      const res = await updateExistingDocument(updatedOrder, order.grandTotal);
      if (!res.success) {
        setErrorMsg(res.error || 'Belge güncellenemedi.');
        return;
      }

      setSuccessMsg(`${docLabel} başarıyla güncellendi!`);
      if (onSaved && res.updatedOrder) {
        onSaved(res.updatedOrder);
      }
      setTimeout(() => {
        onClose();
      }, 550);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 w-full max-w-2xl rounded-t-3xl sm:rounded-3xl max-h-[92dvh] sm:max-h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100"
      >
        {/* Üst Başlık */}
        <div className="px-4 py-3.5 bg-gradient-to-r from-indigo-900 to-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/25 border border-indigo-400/30 flex items-center justify-center shrink-0">
              {isInvoice ? (
                <FileCheck className="w-4 h-4 text-indigo-300" />
              ) : (
                <Receipt className="w-4 h-4 text-emerald-300" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-extrabold text-sm sm:text-base truncate">
                  {docLabel} Düzenle
                </h3>
                <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-white/15 text-indigo-100">
                  {docNoDisplay}
                </span>
              </div>
              <p className="text-[11px] text-slate-300 truncate">
                {order.salesRepName
                  ? `Plasiyer: ${order.salesRepName}${order.salesRepCode ? ` (${order.salesRepCode})` : ''}`
                  : 'Kalem, miktar, fiyat veya cari bilgilerini güncelleyin'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-white/10 text-slate-300 hover:text-white transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* İçerik */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {/* Cari Seçimi */}
          <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Cari Müşteri
                </span>
                <div className="font-extrabold text-sm text-slate-900 dark:text-white truncate flex items-center gap-1.5 mt-0.5">
                  <User className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                  <span className="truncate">
                    {selectedCust?.name || order.customerName}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowCustPicker((p) => !p)}
                className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-slate-700 transition shrink-0"
              >
                {showCustPicker ? 'Vazgeç' : 'Cari Değiştir'}
              </button>
            </div>

            {showCustPicker && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={custQuery}
                    onChange={(e) => setCustQuery(e.target.value)}
                    placeholder="Cari adı veya kodu ile ara..."
                    className="w-full pl-8 pr-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  {filteredCustomers.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedCust(c);
                        setShowCustPicker(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-indigo-50 dark:hover:bg-slate-800 flex items-center justify-between gap-2"
                    >
                      <span className="font-bold truncate">{c.name}</span>
                      <span className="font-mono text-[10px] text-slate-400 shrink-0">{c.code}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Belge Kalemleri & Ürün Ekle */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-extrabold text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Belge Kalemleri ({computed.items.length} Kalem)
              </span>

              <button
                type="button"
                onClick={() => setShowProductPicker((p) => !p)}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] flex items-center gap-1 shadow-2xs transition active:scale-95"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Ürün Ekle</span>
              </button>
            </div>

            {showProductPicker && (
              <div className="p-3 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/50 space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={prodQuery}
                    onChange={(e) => setProdQuery(e.target.value)}
                    placeholder="Eklenecek ürün adı, stok kodu veya barkod yazın..."
                    className="w-full pl-8 pr-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:border-emerald-500"
                    autoFocus
                  />
                </div>
                <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  {filteredProducts.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleAddProduct(p)}
                      className="w-full px-3 py-2 text-left hover:bg-emerald-50 dark:hover:bg-slate-800 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-bold truncate">{p.name}</div>
                        <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1.5 flex-wrap">
                          <span>{p.code}</span>
                          {p.barcode && (
                            <>
                              <span>•</span>
                              <ColoredBarcode value={p.barcode} />
                            </>
                          )}
                        </div>
                      </div>
                      <span className="font-extrabold text-emerald-600 dark:text-emerald-400 shrink-0">
                        {formatCurrency(p.price1 || 0)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              {computed.items.map((item, idx) => (
                <div
                  key={`${item.productCode || item.productId}-${idx}`}
                  className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5 shadow-2xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-extrabold text-xs text-slate-900 dark:text-white leading-snug">
                        {item.productName}
                      </div>
                      <span className="text-[10px] font-mono text-slate-400">
                        {item.productCode} • {item.unit || 'ADET'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-black text-sm text-indigo-600 dark:text-indigo-400 font-mono">
                        {formatCurrency(item.grandTotal)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(idx)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                        title="Kalemi Sil"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {/* Miktar */}
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 block mb-1">
                        Miktar ({item.unit || 'Adet'})
                      </label>
                      <div className="flex items-center border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden bg-slate-50 dark:bg-slate-800">
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateField(
                              idx,
                              'quantity',
                              Math.max(1, Number((draftItems[idx].quantity - 1).toFixed(2)))
                            )
                          }
                          className="px-2 py-1.5 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <input
                          type="number"
                          min="0.01"
                          step="any"
                          value={draftItems[idx]?.quantity ?? item.quantity}
                          onChange={(e) =>
                            handleUpdateField(idx, 'quantity', Math.max(0.01, Number(e.target.value) || 0.01))
                          }
                          className="w-full text-center bg-transparent font-extrabold text-xs py-1.5 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateField(
                              idx,
                              'quantity',
                              Number((draftItems[idx].quantity + 1).toFixed(2))
                            )
                          }
                          className="px-2 py-1.5 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {/* Birim Fiyat (KDV Dahil) */}
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 block mb-1">
                        Birim Fiyat (₺)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={draftItems[idx]?.unitPrice ?? item.unitPrice}
                        onChange={(e) =>
                          handleUpdateField(idx, 'unitPrice', Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-xs font-mono focus:outline-none focus:border-indigo-500"
                      />
                    </div>

                    {/* İskonto % */}
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 block mb-1">
                        İskonto (%)
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="99"
                        step="0.5"
                        value={draftItems[idx]?.discountPercent ?? item.discountPercent}
                        onChange={(e) =>
                          handleUpdateField(
                            idx,
                            'discountPercent',
                            Math.min(99, Math.max(0, Number(e.target.value) || 0))
                          )
                        }
                        className="w-full px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-xs font-mono focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Açıklama / Not */}
          <div>
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
              Belge Açıklaması / Not
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="İsteğe bağlı açıklama..."
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:border-indigo-500"
            />
          </div>

          {/* Güncel Tutar Özeti */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 space-y-1.5">
            <div className="flex justify-between text-slate-500 dark:text-slate-400">
              <span>Ara Toplam (KDV Hariç):</span>
              <span className="font-mono">{formatCurrency(computed.subtotal)}</span>
            </div>
            {computed.totalDiscount > 0 && (
              <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold">
                <span>Toplam İskonto:</span>
                <span className="font-mono">- {formatCurrency(computed.totalDiscount)}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-500 dark:text-slate-400">
              <span>Toplam KDV:</span>
              <span className="font-mono">{formatCurrency(computed.totalVat)}</span>
            </div>
            <div className="flex justify-between font-black text-sm pt-2 border-t border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white">
              <span>Yeni Genel Toplam:</span>
              <span className="text-base text-indigo-600 dark:text-indigo-400 font-mono">
                {formatCurrency(computed.grandTotal)}
              </span>
            </div>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 flex items-center gap-2 font-semibold">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}
        </div>

        {/* Alt Butonlar */}
        <div className="px-4 py-3.5 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2.5 rounded-xl bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition"
          >
            Vazgeç
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-extrabold text-xs shadow-md shadow-indigo-600/20 flex items-center gap-1.5 transition active:scale-95"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Kaydediliyor...' : 'Değişiklikleri Kaydet'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
