import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import type { Customer } from '../types';
import { 
  Search, 
  X, 
  MapPin, 
  Phone, 
  Receipt, 
  FileCheck, 
  ShoppingCart, 
  Banknote, 
  CheckCircle2, 
  FileText, 
  Building, 
  Check,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  BarChart3,
  FileSignature,
  ArrowLeft,
  RefreshCw,
  AlertCircle
} from 'lucide-react';
import { CustomerReceiptsModal } from '../components/CustomerReceiptsModal';
import { CustomerInvoicesModal } from '../components/CustomerInvoicesModal';
import { CustomerOrdersModal } from '../components/CustomerOrdersModal';
import { CustomerStatementModal } from '../components/CustomerStatementModal';
import { CustomerHistoryModal } from '../components/CustomerHistoryModal';
import { filterCustomersForPlasiyer } from '../utils/plasiyerScope';

type CustomerSelectColor = 'green' | 'red' | 'gray';

const getCustomerSelectColor = (cust: Customer): CustomerSelectColor => {
  const rounded = Math.round((Number(cust.balance) || 0) * 100) / 100;
  if (rounded > 0) return 'green';
  if (rounded < 0) return 'red';
  return 'gray';
};

export const CustomersPage: React.FC = () => {
  const { 
    currentUser,
    isCompanyManager,
    selectedCustomer, 
    selectCustomer,
    setActiveTab,
    customerSelectReturnTab,
    openCollectionModal, 
    startQuoteProductSelection,
    serverConfig,
    triggerSync,
    isSyncing,
  } = useApp();

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedColors, setSelectedColors] = useState<CustomerSelectColor[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [expandedCustomerId, setExpandedCustomerId] = useState<string | null>(null);
  const [updateToast, setUpdateToast] = useState<{ message: string; success: boolean } | null>(null);
  const CUSTOMERS_PAGE_SIZE = 50;
  const [visibleCustomerCount, setVisibleCustomerCount] = useState<number>(CUSTOMERS_PAGE_SIZE);

  // Modallar
  const [receiptsModalCustomer, setReceiptsModalCustomer] = useState<Customer | null>(null);
  const [invoicesModalCustomer, setInvoicesModalCustomer] = useState<Customer | null>(null);
  const [ordersModalCustomer, setOrdersModalCustomer] = useState<Customer | null>(null);
  const [statementCustomer, setStatementCustomer] = useState<Customer | null>(null);
  const [historyModalCustomer, setHistoryModalCustomer] = useState<Customer | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Sadece masaüstü fare sürüklemesi için state-bağımsız (re-render ve kilitlenme yapmayan) ref
  const dragStateRef = useRef<{
    isDown: boolean;
    moved: boolean;
    startY: number;
    scrollTopStart: number;
  }>({
    isDown: false,
    moved: false,
    startY: 0,
    scrollTopStart: 0,
  });

  // Sayfa açıldığında veya tüm alt modallar kapandığında olası scroll kilidini temizle
  const hasAnySubModalOpen = Boolean(
    receiptsModalCustomer ||
      invoicesModalCustomer ||
      ordersModalCustomer ||
      statementCustomer ||
      historyModalCustomer
  );

  useEffect(() => {
    if (!hasAnySubModalOpen && typeof document !== 'undefined') {
      document.documentElement.classList.remove('modal-scroll-lock');
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    }
  }, [hasAnySubModalOpen]);

  useEffect(() => {
    const resetDrag = () => {
      dragStateRef.current.isDown = false;
      setTimeout(() => {
        dragStateRef.current.moved = false;
      }, 40);
    };
    window.addEventListener('mouseup', resetDrag);
    window.addEventListener('blur', resetDrag);
    return () => {
      window.removeEventListener('mouseup', resetDrag);
      window.removeEventListener('blur', resetDrag);
    };
  }, []);

  // IndexedDB'den canlı carileri çek ve plasiyerin tanımlı Rut yetkisine göre filtrele
  const rawCustomers = useLiveQuery(() => db.customers.toArray(), []);
  const isLoadingCustomers = rawCustomers === undefined;
  const [erpRoutesTick, setErpRoutesTick] = useState(0);

  useEffect(() => {
    const onRoutesUpdated = () => setErpRoutesTick((t) => t + 1);
    window.addEventListener('plasiyer-erp-routes-updated', onRoutesUpdated);
    return () => window.removeEventListener('plasiyer-erp-routes-updated', onRoutesUpdated);
  }, []);

  const customers = useMemo(
    () => filterCustomersForPlasiyer(rawCustomers || [], currentUser, isCompanyManager),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rawCustomers, currentUser, isCompanyManager, erpRoutesTick]
  );

  // Donma/kasma önlemi: Arama metnini ve Seç butonu rengini her cari için tek seferde önbellekle
  const indexedCustomers = useMemo(
    () =>
      customers.map((c) => ({
        customer: c,
        selectColor: getCustomerSelectColor(c),
        searchKey: [
          c.name || '',
          c.code || '',
          c.city || '',
          c.district || '',
          c.regionCode || '',
          c.taxNumber || '',
        ]
          .join(' ')
          .toLocaleLowerCase('tr-TR'),
      })),
    [customers]
  );

  // Arama terimine uyan cariler (Renk butonlarındaki canlı sayaçlar için)
  const searchMatchedItems = useMemo(() => {
    const q = searchTerm.trim().toLocaleLowerCase('tr-TR');
    if (!q) return indexedCustomers;
    return indexedCustomers.filter((item) => item.searchKey.includes(q));
  }, [indexedCustomers, searchTerm]);

  const colorCounts = useMemo(() => {
    let green = 0;
    let red = 0;
    let gray = 0;
    for (const item of searchMatchedItems) {
      if (item.selectColor === 'green') green++;
      else if (item.selectColor === 'red') red++;
      else gray++;
    }
    return { green, red, gray };
  }, [searchMatchedItems]);

  // Arama + Çoklu Renk (Yeşil / Kırmızı / Gri) Filtreleme
  const filteredCustomers = useMemo(() => {
    if (selectedColors.length === 0) {
      return searchMatchedItems.map((item) => item.customer);
    }
    const colorSet = new Set<CustomerSelectColor>(selectedColors);
    return searchMatchedItems
      .filter((item) => colorSet.has(item.selectColor))
      .map((item) => item.customer);
  }, [searchMatchedItems, selectedColors]);

  const toggleColorFilter = (color: CustomerSelectColor) => {
    setSelectedColors((prev) =>
      prev.includes(color) ? prev.filter((c) => c !== color) : [...prev, color]
    );
  };

  // Arama veya renk filtresi değiştiğinde anında (smooth animasyon kilidi olmadan) başa sar
  useEffect(() => {
    setActiveIndex(0);
    setVisibleCustomerCount(CUSTOMERS_PAGE_SIZE);
    if (containerRef.current) {
      containerRef.current.scrollTop = 0;
    }
  }, [searchTerm, selectedColors]);

  const visibleCustomers = useMemo(
    () => filteredCustomers.slice(0, visibleCustomerCount),
    [filteredCustomers, visibleCustomerCount]
  );

  // Alt kısma yaklaşıldığında IntersectionObserver ile de kademeli yüklemeyi garanti altına al
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    const rootEl = containerRef.current;
    if (!sentinel || !rootEl || visibleCustomerCount >= filteredCustomers.length) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCustomerCount((prev) =>
            Math.min(prev + CUSTOMERS_PAGE_SIZE, filteredCustomers.length)
          );
        }
      },
      { root: rootEl, rootMargin: '320px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCustomerCount, filteredCustomers.length]);

  // Yalnızca masaüstü fare ile sürükleme (Dokunmatik ekranlarda doğal kaydırmayı asla engellemez)
  const handleListMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || !containerRef.current) return;
    if (typeof window !== 'undefined' && !window.matchMedia('(pointer: fine)').matches) return;
    const targetTag = (e.target as HTMLElement | null)?.tagName || '';
    if (targetTag === 'BUTTON' || targetTag === 'A' || targetTag === 'INPUT') return;

    const rect = containerRef.current.getBoundingClientRect();
    if (e.clientX >= rect.left + containerRef.current.clientWidth) return;
    dragStateRef.current.isDown = true;
    dragStateRef.current.moved = false;
    dragStateRef.current.startY = e.pageY - rect.top;
    dragStateRef.current.scrollTopStart = containerRef.current.scrollTop;
  };

  const handleListMouseMove = (e: React.MouseEvent) => {
    if (!dragStateRef.current.isDown || !containerRef.current) return;
    const y = e.pageY - containerRef.current.getBoundingClientRect().top;
    const dist = y - dragStateRef.current.startY;
    if (Math.abs(dist) > 8) {
      dragStateRef.current.moved = true;
    }
    if (dragStateRef.current.moved) {
      containerRef.current.scrollTop = dragStateRef.current.scrollTopStart - dist;
    }
  };

  const handleListMouseUpOrLeave = () => {
    dragStateRef.current.isDown = false;
    setTimeout(() => {
      dragStateRef.current.moved = false;
    }, 40);
  };

  // Kaydırma olayını dinleyip kademeli yükle
  const handleScroll = () => {
    if (!containerRef.current) return;
    const { scrollTop, clientHeight, scrollHeight } = containerRef.current;
    if (clientHeight > 0) {
      if (
        scrollTop + clientHeight >= scrollHeight - 500 &&
        visibleCustomerCount < filteredCustomers.length
      ) {
        setVisibleCustomerCount((prev) =>
          Math.min(prev + CUSTOMERS_PAGE_SIZE, filteredCustomers.length)
        );
      }
    }
  };

  const handleToggleDrawer = (cust: Customer, idx: number) => {
    if (dragStateRef.current.moved) return;
    setActiveIndex(idx);
    setExpandedCustomerId((prev) => {
      const next = prev === cust.id ? null : cust.id;
      if (next) {
        setTimeout(() => {
          cardRefs.current[cust.id]?.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
          });
        }, 50);
      }
      return next;
    });
  };

  // Klavye Yukarı / Aşağı tuşlarıyla geçiş desteği
  const scrollToCustomer = (index: number) => {
    if (!containerRef.current || filteredCustomers.length === 0) return;
    const targetIdx = Math.max(0, Math.min(filteredCustomers.length - 1, index));
    if (targetIdx >= visibleCustomerCount - 5 && visibleCustomerCount < filteredCustomers.length) {
      setVisibleCustomerCount((prev) =>
        Math.min(Math.max(prev + CUSTOMERS_PAGE_SIZE, targetIdx + 10), filteredCustomers.length)
      );
    }
    const targetCust = filteredCustomers[targetIdx];
    setActiveIndex(targetIdx);
    if (expandedCustomerId !== null && targetCust) {
      setExpandedCustomerId(targetCust.id);
    }
    if (targetCust) {
      setTimeout(() => {
        cardRefs.current[targetCust.id]?.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
        });
      }, 40);
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        e.preventDefault();
        scrollToCustomer(activeIndex + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault();
        scrollToCustomer(activeIndex - 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeIndex, filteredCustomers.length, expandedCustomerId]);

  const handleLiveUpdate = async () => {
    const res = await triggerSync();
    setUpdateToast({
      success: res.success,
      message: res.success
        ? 'Güncelleme tamamlandı! Yapılan tüm değişiklikler ve ERP12 verileri alındı.'
        : res.error || 'Güncelleme sırasında sunucuya ulaşılamadı.',
    });
    setTimeout(() => setUpdateToast(null), 3500);
  };

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('tr-TR', {
      style: 'currency',
      currency: 'TRY',
      minimumFractionDigits: 2,
    }).format(val);
  };

  // Cari İsim Baş Harfleri (Logo yoksa şık monogram)
  const getInitials = (name: string): string => {
    const clean = name.replace(/[^a-zA-ZçğıöşüÇĞİÖŞÜ0-9\s]/g, '').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'CR';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  };

  return (
    <div className="w-full flex-1 min-h-0 h-full flex flex-col bg-slate-100 dark:bg-slate-950 pt-2 sm:pt-3 text-slate-900 dark:text-slate-100 overflow-hidden">
      <div className="w-full px-2 sm:px-3 shrink-0">
        {/* Güncelleme Bildirim Toast Bandı */}
        {updateToast && (
          <div
            className={`w-full max-w-xl mx-auto shrink-0 mb-1.5 flex items-center gap-2 px-3 py-2 rounded-2xl text-xs font-bold shadow-md transition ${
              updateToast.success
                ? 'bg-emerald-600 text-white'
                : 'bg-rose-600 text-white'
            }`}
          >
            {updateToast.success ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span className="truncate flex-1">{updateToast.message}</span>
          </div>
        )}

        {/* Sepetten Cari Seçimine Yönlendirildiyse Geri Dönüş & Bilgi Bandı */}
        {customerSelectReturnTab === 'cart' && (
          <div className="w-full max-w-xl mx-auto shrink-0 mb-1.5 flex items-center justify-between gap-2 px-3 py-1.5 rounded-2xl bg-amber-500/15 dark:bg-amber-950/50 border border-amber-500/30 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs">
            <div className="flex items-center gap-1.5 min-w-0 font-bold truncate">
              <ShoppingCart className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="truncate">Sepetteki sipariş için cari seçin</span>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('cart')}
              className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 hover:bg-amber-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 border border-amber-400/40 dark:border-slate-700 font-extrabold text-[11px] shadow-2xs transition active:scale-95"
            >
              <ArrowLeft className="w-3 h-3" />
              <span>Sepete Dön</span>
            </button>
          </div>
        )}

        {/* 1. Arama Yeri + Canlı Güncelleme Butonu (iOS Safari ve Çentik Uyumlu Sabit Üst Bar) */}
        <div className="w-full max-w-xl mx-auto shrink-0 mb-2 relative z-20">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                enterKeyHint="search"
                data-no-autoscroll="true"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Cari adı, kodu, ilçe veya vergi no ile ara..."
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl pl-10 pr-20 py-2.5 text-[16px] sm:text-xs font-semibold text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-xs appearance-none"
              />
              {searchTerm ? (
                <button
                  onClick={() => setSearchTerm('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-full"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : (
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full">
                  {filteredCustomers.length} Cari
                </span>
              )}
            </div>

            {/* Yapılan Değişiklikleri ve ERP12 Verilerini Anında Güncelleme Butonu */}
            <button
              type="button"
              onClick={handleLiveUpdate}
              disabled={isSyncing}
              title="Yapılan değişiklikleri, yetkileri ve ERP12 verilerini anında güncelle"
              className="shrink-0 flex items-center gap-1.5 px-3 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 disabled:opacity-60 text-white font-extrabold text-xs shadow-sm shadow-blue-500/20 transition active:scale-95 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Alınıyor...' : 'Güncelle'}</span>
            </button>
          </div>

          {/* Çoklu Seçimli Borçlular / Alacaklılar / Bakiyesizler Filtre Çubuğu */}
          <div className="grid grid-cols-3 gap-1 sm:gap-2 mt-2">
            {/* YEŞİL (Borçlular) */}
            {(() => {
              const active = selectedColors.includes('green');
              return (
                <button
                  type="button"
                  onClick={() => toggleColorFilter('green')}
                  className={`flex items-center justify-center gap-1 sm:gap-1.5 py-2 px-1 sm:px-2 rounded-xl border text-[11px] sm:text-xs font-extrabold transition active:scale-95 cursor-pointer select-none min-w-0 ${
                    active
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600 shadow-sm shadow-emerald-500/30 ring-2 ring-emerald-500/25'
                      : 'bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-300 dark:border-emerald-800/80 shadow-2xs'
                  }`}
                  title="Borçlu carileri filtrele"
                >
                  <span
                    className={`w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-md flex items-center justify-center shrink-0 border ${
                      active
                        ? 'bg-white text-emerald-600 border-white'
                        : 'bg-emerald-500 border-emerald-600 text-transparent'
                    }`}
                  >
                    <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 stroke-[3]" />
                  </span>
                  <span className="truncate">Borçlular</span>
                  <span
                    className={`text-[10px] font-bold px-1 sm:px-1.5 py-0.5 rounded-full shrink-0 ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {colorCounts.green}
                  </span>
                </button>
              );
            })()}

            {/* KIRMIZI (Alacaklılar) */}
            {(() => {
              const active = selectedColors.includes('red');
              return (
                <button
                  type="button"
                  onClick={() => toggleColorFilter('red')}
                  className={`flex items-center justify-center gap-1 sm:gap-1.5 py-2 px-1 sm:px-2 rounded-xl border text-[11px] sm:text-xs font-extrabold transition active:scale-95 cursor-pointer select-none min-w-0 ${
                    active
                      ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-600 shadow-sm shadow-rose-500/30 ring-2 ring-rose-500/25'
                      : 'bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-700 dark:text-rose-400 border-rose-300 dark:border-rose-800/80 shadow-2xs'
                  }`}
                  title="Alacaklı carileri filtrele"
                >
                  <span
                    className={`w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-md flex items-center justify-center shrink-0 border ${
                      active
                        ? 'bg-white text-rose-600 border-white'
                        : 'bg-rose-500 border-rose-600 text-transparent'
                    }`}
                  >
                    <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 stroke-[3]" />
                  </span>
                  <span className="truncate">Alacaklılar</span>
                  <span
                    className={`text-[10px] font-bold px-1 sm:px-1.5 py-0.5 rounded-full shrink-0 ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {colorCounts.red}
                  </span>
                </button>
              );
            })()}

            {/* GRİ (Bakiyesizler) */}
            {(() => {
              const active = selectedColors.includes('gray');
              return (
                <button
                  type="button"
                  onClick={() => toggleColorFilter('gray')}
                  className={`flex items-center justify-center gap-1 sm:gap-1.5 py-2 px-1 sm:px-2 rounded-xl border text-[11px] sm:text-xs font-extrabold transition active:scale-95 cursor-pointer select-none min-w-0 ${
                    active
                      ? 'bg-slate-600 hover:bg-slate-700 text-white border-slate-600 shadow-sm shadow-slate-500/30 ring-2 ring-slate-500/25'
                      : 'bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 shadow-2xs'
                  }`}
                  title="Bakiyesiz carileri filtrele"
                >
                  <span
                    className={`w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-md flex items-center justify-center shrink-0 border ${
                      active
                        ? 'bg-white text-slate-700 border-white'
                        : 'bg-slate-500 border-slate-600 text-transparent'
                    }`}
                  >
                    <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 stroke-[3]" />
                  </span>
                  <span className="truncate">Bakiyesizler</span>
                  <span
                    className={`text-[10px] font-bold px-1 sm:px-1.5 py-0.5 rounded-full shrink-0 ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {colorCounts.gray}
                  </span>
                </button>
              );
            })()}
          </div>
        </div>
      </div>

      {/* 2. Çekmece (Drawer) Tarzı Kaydırmalı Cari Kartları */}
      {isLoadingCustomers ? (
        <div className="flex-1 min-h-0 flex flex-col items-center justify-center text-center p-6 text-slate-400">
          <div className="w-8 h-8 border-4 border-blue-600 dark:border-blue-400 border-t-transparent rounded-full animate-spin mb-3" />
          <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
            Cariler yükleniyor...
          </p>
        </div>
      ) : filteredCustomers.length === 0 ? (
        <div className="flex-1 min-h-0 flex flex-col items-center justify-center text-center p-6 text-slate-400">
          <Building className="w-12 h-12 mb-3 text-slate-300 dark:text-slate-700 animate-pulse" />
          <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
            {customers.length === 0 && currentUser?.role === 'plasiyer' && !isCompanyManager
              ? 'Size tanımlı rutlarda kayıtlı cari bulunmuyor.'
              : 'Aradığınız kriterde cari hesap bulunamadı.'}
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-sm">
            {customers.length === 0 && currentUser?.role === 'plasiyer' && !isCompanyManager
              ? "Yalnızca adınıza tanımlanmış ERP12 rutlarındaki cariler listelenir. Yeni bir rut tanımlandıysa sağ üstteki 'Güncelle' butonuna dokunun."
              : selectedColors.length > 0
              ? 'Seçili bakiye filtresinde cari bulunmuyor; tüm carileri görmek için filtre seçimini kaldırabilirsiniz.'
              : 'Lütfen arama terimini kontrol ediniz.'}
          </p>
        </div>
      ) : (
        <div
          ref={containerRef}
          onScroll={handleScroll}
          onMouseDown={handleListMouseDown}
          onMouseMove={handleListMouseMove}
          onMouseUp={handleListMouseUpOrLeave}
          onMouseLeave={handleListMouseUpOrLeave}
          style={{ WebkitOverflowScrolling: 'touch' }}
          className="flex-1 min-h-0 w-full overflow-y-scroll overscroll-y-contain px-2 sm:px-3 py-1 pb-6"
        >
          <div className="w-full max-w-xl mx-auto space-y-2.5">
            {visibleCustomers.map((cust, idx) => {
              const initials = getInitials(cust.name);
              const isSelected = selectedCustomer?.id === cust.id;
              const isExpanded = expandedCustomerId === cust.id;
              const roundedBalance = Math.round((Number(cust.balance) || 0) * 100) / 100;

              return (
                <div
                  key={cust.id}
                  ref={(el) => {
                    cardRefs.current[cust.id] = el;
                  }}
                  className={`w-full shrink-0 flex flex-col p-3.5 sm:p-4 rounded-3xl bg-white dark:bg-slate-900 border transition-all ${
                    isExpanded
                      ? 'border-blue-400 dark:border-blue-700 shadow-xl ring-1 ring-blue-400/30 space-y-3'
                      : 'border-slate-200 dark:border-slate-800 shadow-sm hover:border-blue-300 dark:hover:border-slate-700'
                  }`}
                >
                  {/* GÖRSEL-2 KISMI (Çekmece Halindeyken Yalnızca Bu Kısım Görünür) */}
                  <div
                    onClick={() => handleToggleDrawer(cust, idx)}
                    className="shrink-0 cursor-pointer select-none"
                    title={isExpanded ? 'Çekmeceyi kapatmak için dokunun' : 'Detay çekmecesini açmak için dokunun'}
                  >
                    <div className="flex items-start justify-between gap-2.5 sm:gap-3">
                      <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
                        {/* Varsa Logo veya Şık Monogram Baş Harf Rozeti */}
                        {cust.logo ? (
                          <img
                            src={cust.logo}
                            alt={cust.name}
                            draggable={false}
                            className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 shadow-md shrink-0"
                          />
                        ) : (
                          <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-gradient-to-tr from-blue-600 via-indigo-600 to-purple-600 text-white font-black text-sm flex items-center justify-center shadow-md shadow-blue-500/20 shrink-0 select-none">
                            {initials}
                          </div>
                        )}

                        <div className="min-w-0 flex-1 pr-1">
                          {(cust.specialDiscount > 0 || isSelected) && (
                            <div className="flex items-center gap-1.5 flex-wrap mb-1">
                              {cust.specialDiscount > 0 && (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300">
                                  %{cust.specialDiscount} İsk.
                                </span>
                              )}
                              {isSelected && (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 flex items-center gap-0.5">
                                  <Check className="w-2.5 h-2.5" /> Seçili
                                </span>
                              )}
                            </div>
                          )}

                          {/* Cari İsmi */}
                          <h2
                            className="text-[16px] sm:text-lg font-black text-slate-900 dark:text-white leading-snug line-clamp-2 break-words tracking-tight"
                            title={cust.name}
                          >
                            {cust.name}
                          </h2>

                          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            <MapPin className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                            <span className="truncate">{cust.district || 'Merkez'}, {cust.city || 'Erzurum'}</span>
                          </div>
                        </div>
                      </div>

                      {/* Sağ Kısım: "Seç" Butonu ve Çekmece Aç/Kapat İkonu */}
                      <div className="shrink-0 self-center flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectCustomer(cust);
                            if (customerSelectReturnTab === 'cart') {
                              setActiveTab('cart');
                            } else {
                              setActiveTab('catalog');
                            }
                          }}
                          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-extrabold text-xs text-white shadow-md transition active:scale-95 ${
                            roundedBalance > 0
                              ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-500/25'
                              : roundedBalance < 0
                              ? 'bg-rose-600 hover:bg-rose-700 shadow-rose-500/25'
                              : 'bg-slate-500 hover:bg-slate-600 dark:bg-slate-600 dark:hover:bg-slate-500 shadow-slate-500/20'
                          }`}
                          title={
                            customerSelectReturnTab === 'cart'
                              ? 'Bu cariyi seç ve sepete dön'
                              : 'Bu cariyi seç ve sipariş giriş ekranını aç'
                          }
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Seç</span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleDrawer(cust, idx);
                          }}
                          className={`w-8 h-8 rounded-xl border flex items-center justify-center transition ${
                            isExpanded
                              ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-300 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                              : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:text-blue-600'
                          }`}
                          title={isExpanded ? 'Çekmeceyi Kapat' : 'Çekmeceyi Aç'}
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Detay Adres ve İletişim Bilgileri (Görsel-2 Alt Satırı) */}
                    <div className="mt-2.5 p-2 rounded-xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200/60 dark:border-slate-800/60 text-xs space-y-1">
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                        <strong>Adres:</strong> {cust.address || 'Kayıtlı adres bulunmuyor.'}
                      </div>
                      {cust.phone && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center gap-1.5 truncate"
                        >
                          <Phone className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <a href={`tel:${cust.phone}`} className="hover:underline font-semibold text-blue-600 dark:text-blue-400">
                            {cust.phone}
                          </a>
                          {cust.taxOffice && (
                            <span className="text-slate-400 ml-1 truncate">&bull; VD: {cust.taxOffice} ({cust.taxNumber || '-'})</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* GÖRSEL-1 ÇEKMECE İÇERİĞİ (Yalnızca Çekmece Açıldığında Görünür) */}
                  {isExpanded && (
                    <>
                      {/* Ekstre Bilgileri */}
                      <div className="my-auto py-1 sm:py-2 min-h-0 animate-fadeIn">
                        <div className="bg-slate-50 dark:bg-slate-950/80 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-3 shadow-inner">
                          <div 
                            onClick={() => setStatementCustomer(cust)}
                            className="flex items-center justify-between cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-900/60 -mx-1 px-1 rounded-lg transition"
                            title="Bu carinin detaylı hesap ekstresini aç"
                          >
                            <div className="flex items-center gap-2.5">
                              <div className="w-7 h-7 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold shrink-0">
                                <FileText className="w-3.5 h-3.5" />
                              </div>
                              <div>
                                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1">
                                  Ekstre Bilgileri
                                  <ChevronRight className="w-3 h-3 text-slate-400" />
                                </span>
                                <span className="text-[10px] text-slate-400 block">
                                  {roundedBalance > 0 ? 'Müşteri Borçlu' : roundedBalance < 0 ? 'Müşteri Alacaklı' : 'Bakiye Sıfır'}
                                </span>
                              </div>
                            </div>

                            <div className="text-right">
                              <span
                                className={`text-xs sm:text-sm font-black tracking-tight ${
                                  roundedBalance > 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : roundedBalance < 0
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-slate-500'
                                }`}
                              >
                                {formatCurrency(Math.abs(roundedBalance))}
                              </span>
                              <span className="text-[10px] text-slate-400 font-bold block">
                                {roundedBalance > 0 ? '(Borçlu)' : roundedBalance < 0 ? '(Alacaklı)' : '(Bakiyesiz)'}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Kart Üzerinde Fiş, Fatura, Sipariş, Tahsilat, Raporlar ve Teklif Butonları */}
                      <div className="shrink-0 pt-2 border-t border-slate-100 dark:border-slate-800/80 animate-fadeIn">
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 sm:gap-2">
                          {/* Buton 1: Fiş */}
                          <button
                            type="button"
                            onClick={() => setReceiptsModalCustomer(cust)}
                            className="flex flex-col items-center justify-center py-2.5 px-1 rounded-2xl bg-amber-500/10 hover:bg-amber-500/20 active:bg-amber-500/30 text-amber-700 dark:text-amber-300 border border-amber-500/20 transition active:scale-95 group font-bold text-[11px] sm:text-xs shadow-2xs"
                            title="Bu carinin satış fişlerini ve fiş detaylarını incele"
                          >
                            <Receipt className="w-4 h-4 mb-1 group-hover:scale-110 transition-transform text-amber-600 dark:text-amber-400" />
                            <span>Fiş</span>
                          </button>

                          {/* Buton 2: Fatura */}
                          <button
                            type="button"
                            onClick={() => setInvoicesModalCustomer(cust)}
                            className="flex flex-col items-center justify-center py-2.5 px-1 rounded-2xl bg-indigo-500/10 hover:bg-indigo-500/20 active:bg-indigo-500/30 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20 transition active:scale-95 group font-bold text-[11px] sm:text-xs shadow-2xs"
                            title="Bu carinin açık ve vadesi geçen faturalarını incele"
                          >
                            <FileCheck className="w-4 h-4 mb-1 group-hover:scale-110 transition-transform text-indigo-600 dark:text-indigo-400" />
                            <span>Fatura</span>
                          </button>

                          {/* Buton 3: Sipariş */}
                          <button
                            type="button"
                            onClick={() => setOrdersModalCustomer(cust)}
                            className="flex flex-col items-center justify-center py-2.5 px-1 rounded-2xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white shadow-md shadow-blue-500/25 transition active:scale-95 group font-bold text-[11px] sm:text-xs"
                            title="Bu cariye yeni sipariş başlat veya önceki siparişlerini gör"
                          >
                            <ShoppingCart className="w-4 h-4 mb-1 group-hover:scale-110 transition-transform" />
                            <span>Sipariş</span>
                          </button>

                          {/* Buton 4: Tahsilat */}
                          <button
                            type="button"
                            onClick={() => openCollectionModal(cust)}
                            className="flex flex-col items-center justify-center py-2.5 px-1 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white shadow-md shadow-emerald-500/25 transition active:scale-95 group font-bold text-[11px] sm:text-xs"
                            title="Bu cariden anında nakit/kredi kartı/çek tahsilatı al"
                          >
                            <Banknote className="w-4 h-4 mb-1 group-hover:scale-110 transition-transform" />
                            <span>Tahsilat</span>
                          </button>

                          {/* Buton 5: Raporlar */}
                          <button
                            type="button"
                            onClick={() => setHistoryModalCustomer(cust)}
                            className="flex flex-col items-center justify-center py-2.5 px-1 rounded-2xl bg-violet-600 hover:bg-violet-700 active:bg-violet-800 text-white shadow-md shadow-violet-500/25 transition active:scale-95 group font-bold text-[11px] sm:text-xs"
                            title="Raporlar: Bu carinin geçmiş yıllardaki tüm ürün ve fiyat hareketlerini incele"
                          >
                            <BarChart3 className="w-4 h-4 mb-1 group-hover:scale-110 transition-transform" />
                            <span>Raporlar</span>
                          </button>

                          {/* Buton 6: Teklif (Önce Ürünler sayfasından ürün seçtirir, Devam Et deyince teklif adımlarına geçer) */}
                          <button
                            type="button"
                            onClick={() => startQuoteProductSelection(cust)}
                            className="flex flex-col items-center justify-center py-2.5 px-1 rounded-2xl bg-sky-600 hover:bg-sky-700 active:bg-sky-800 text-white shadow-md shadow-sky-500/25 transition active:scale-95 group font-bold text-[11px] sm:text-xs"
                            title="Bu cari için Ürünler ekranından ürün seçerek fiyatlı veya fiyatsız kurumsal Teklif (PDF / WhatsApp) hazırla"
                          >
                            <FileSignature className="w-4 h-4 mb-1 group-hover:scale-110 transition-transform" />
                            <span>Teklif</span>
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
            {visibleCustomerCount < filteredCustomers.length && (
              <div ref={loadMoreSentinelRef} className="h-8 flex items-center justify-center text-[11px] text-slate-400 font-semibold">
                Daha fazla cari yükleniyor ({visibleCustomerCount}/{filteredCustomers.length})...
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modallar */}
      {/* 1. Fiş Modalı */}
      <CustomerReceiptsModal
        customer={receiptsModalCustomer}
        isOpen={!!receiptsModalCustomer}
        onClose={() => setReceiptsModalCustomer(null)}
      />

      {/* 2. Fatura Modalı */}
      <CustomerInvoicesModal
        customer={invoicesModalCustomer}
        isOpen={!!invoicesModalCustomer}
        onClose={() => setInvoicesModalCustomer(null)}
      />

      {/* 3. Sipariş Modalı */}
      <CustomerOrdersModal
        customer={ordersModalCustomer}
        isOpen={!!ordersModalCustomer}
        onClose={() => setOrdersModalCustomer(null)}
      />

      {/* 4. Ekstre Modalı */}
      <CustomerStatementModal
        customer={statementCustomer}
        serverConfig={serverConfig}
        isOpen={!!statementCustomer}
        onClose={() => setStatementCustomer(null)}
      />

      {/* 5. Geçmiş Yıllar Dahil Tüm İşlemler & Ürün Detayları Modalı */}
      <CustomerHistoryModal
        customer={historyModalCustomer}
        serverConfig={serverConfig}
        isOpen={!!historyModalCustomer}
        onClose={() => setHistoryModalCustomer(null)}
      />
    </div>
  );
};
