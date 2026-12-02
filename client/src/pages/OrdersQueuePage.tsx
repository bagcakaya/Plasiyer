import React, { useState, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import { syncService } from '../services/syncService';
import { formatFullName, plasiyerAuthService } from '../services/plasiyerAuthService';
import { doesRecordMatchSalesRep } from '../utils/plasiyerScope';
import type { Order, PlasiyerAccount, QuoteRecord, ReturnRecord } from '../types';
import {
  Clock,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  FileText,
  Calendar,
  ChevronRight,
  X,
  ShoppingBag,
  Printer,
  Plus,
  FileCheck,
  RotateCcw,
  Receipt,
  Pencil,
  User,
  Users,
  FileSignature,
  Eye,
  Download,
  Share2,
  Copy,
  Trash2,
} from 'lucide-react';
import { InvoiceOrderModal } from '../components/InvoiceOrderModal';
import { DocumentEditModal } from '../components/DocumentEditModal';
import { CustomerQuoteModal } from '../components/CustomerQuoteModal';
import { QuotePreviewModal } from '../components/QuotePreviewModal';
import { quoteService } from '../services/quoteService';
import { getEffectiveCompanyCode } from '../services/apiService';
import {
  downloadQuotePdf,
  formatQuoteDateTR,
  formatQuoteMoney,
  preloadQuoteImages,
  printQuoteDocument,
  shareQuotePdfDirectly,
} from '../utils/quoteExport';

const toLocalDateStr = (d: Date = new Date()): string => {
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${day}`;
};

const extractItemLocalDate = (isoOrDateStr?: string): string => {
  if (!isoOrDateStr) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDateStr)) return isoOrDateStr;
  const parsed = new Date(isoOrDateStr);
  if (!isNaN(parsed.getTime())) {
    return toLocalDateStr(parsed);
  }
  return isoOrDateStr.slice(0, 10);
};

const formatShortDateTR = (yyyyMmDd: string): string => {
  if (!yyyyMmDd) return '';
  const parts = yyyyMmDd.split('-');
  if (parts.length !== 3) return yyyyMmDd;
  return `${parts[2]}.${parts[1]}.${parts[0]}`;
};

const getOrderSubCategory = (o: Order): 'orders' | 'receipts' | 'invoices' => {
  const docUpper = String(o.erp12DocNo || o.tempId || '').trim().toUpperCase();
  if (
    o.documentType === 'receipt' ||
    docUpper.startsWith('FIS-') ||
    docUpper.startsWith('STS FS-')
  ) {
    return 'receipts';
  }
  if (
    o.documentType === 'invoice' ||
    docUpper.startsWith('FTR-') ||
    docUpper.startsWith('STS FTRS-')
  ) {
    return 'invoices';
  }
  return 'orders';
};

export const OrdersQueuePage: React.FC = () => {
  const {
    isSyncing,
    triggerSync,
    userRole,
    isCompanyManager,
    canEditDocs,
    salesRep,
    currentUser,
    currentCustomerUser,
    setActiveTab,
    openPrintSlip,
    openReturnModal,
    serverConfig,
    companyIssuer,
  } = useApp();

  const isManagerView = userRole === 'admin' || isCompanyManager;

  const [firmAccounts, setFirmAccounts] = useState<PlasiyerAccount[]>(() =>
    plasiyerAuthService.getLocalAccounts()
  );
  const [selectedRepFilter, setSelectedRepFilter] = useState<string>('ALL');
  const [companyLogo, setCompanyLogo] = useState<string | null>(() =>
    quoteService.getCachedCompanyLogo(getEffectiveCompanyCode(serverConfig))
  );

  useEffect(() => {
    syncService.pullOrdersFromERP(serverConfig);
    quoteService.pullQuotesFromServer(serverConfig);
    quoteService.fetchCompanyLogo(serverConfig).then((logo) => {
      if (logo) setCompanyLogo(logo);
    });
    plasiyerAuthService
      .syncAccountsFromSql(serverConfig)
      .then((accs) => setFirmAccounts(accs))
      .catch(() => {});
  }, [serverConfig]);

  const [activeTabSub, setActiveTabSub] = useState<
    'orders' | 'receipts' | 'invoices' | 'quotes' | 'returns'
  >('orders');
  const [activeFilter, setActiveFilter] = useState<'all' | 'pending' | 'synced'>('all');
  const [datePreset, setDatePreset] = useState<'today' | 'yesterday' | 'week' | 'month' | 'all' | 'custom'>('today');
  const [startDate, setStartDate] = useState<string>(() => toLocalDateStr());
  const [endDate, setEndDate] = useState<string>(() => toLocalDateStr());
  const [inspectOrder, setInspectOrder] = useState<Order | null>(null);
  const [inspectReturn, setInspectReturn] = useState<ReturnRecord | null>(null);
  const [invoicingOrder, setInvoicingOrder] = useState<Order | null>(null);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [isQuoteEditorOpen, setIsQuoteEditorOpen] = useState(false);
  const [editingQuoteRecord, setEditingQuoteRecord] = useState<QuoteRecord | null>(null);
  const [previewQuoteRecord, setPreviewQuoteRecord] = useState<QuoteRecord | null>(null);

  const applyDatePreset = (preset: 'today' | 'yesterday' | 'week' | 'month' | 'all') => {
    const now = new Date();
    const today = toLocalDateStr(now);
    setDatePreset(preset);

    if (preset === 'today') {
      setStartDate(today);
      setEndDate(today);
    } else if (preset === 'yesterday') {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = toLocalDateStr(y);
      setStartDate(yStr);
      setEndDate(yStr);
    } else if (preset === 'week') {
      const w = new Date(now);
      w.setDate(w.getDate() - 6);
      setStartDate(toLocalDateStr(w));
      setEndDate(today);
    } else if (preset === 'month') {
      const m = new Date(now.getFullYear(), now.getMonth(), 1);
      setStartDate(toLocalDateStr(m));
      setEndDate(today);
    } else if (preset === 'all') {
      setStartDate('');
      setEndDate('');
    }
  };

  // IndexedDB'deki sipariş, fiş ve fatura kayıtlarını çek
  const rawOrders = useLiveQuery(
    () => db.orders.orderBy('createdAt').reverse().toArray(),
    []
  );

  // IndexedDB'deki iadeleri çek
  const rawReturns = useLiveQuery(
    () => db.returns.orderBy('createdAt').reverse().toArray(),
    []
  );

  // IndexedDB'deki teklifleri çek
  const rawQuotes = useLiveQuery(
    () => db.quotes.orderBy('createdAt').reverse().toArray(),
    []
  );

  const activeCompanyCode = (
    currentUser?.companyCode ||
    salesRep.companyCode ||
    serverConfig.companyCode ||
    ''
  )
    .trim()
    .toUpperCase();

  // Firmadaki plasiyer listesi (Yönetici filtresi ve isim çözümleme için)
  const companyPlasiyers = useMemo(() => {
    const map = new Map<
      string,
      { repCode: string; fullName: string; erpCariId?: string }
    >();

    for (const acc of firmAccounts) {
      if (acc.isDefaultSeed || acc.accountRole === 'manager') continue;
      if (
        activeCompanyCode &&
        activeCompanyCode !== 'POLATLAR' &&
        activeCompanyCode !== '01' &&
        acc.companyCode.toUpperCase() !== activeCompanyCode
      ) {
        continue;
      }
      const code = acc.repCode.trim().toUpperCase();
      const fullName = formatFullName(acc.firstName, acc.lastName) || code;
      map.set(code, { repCode: code, fullName, erpCariId: acc.erpCariId });
    }

    for (const o of rawOrders || []) {
      const code = String(o.salesRepCode || '').trim().toUpperCase();
      const name = String(o.salesRepName || '').trim();
      if (code && code !== '0' && !map.has(code)) {
        map.set(code, { repCode: code, fullName: name || code });
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      a.fullName.localeCompare(b.fullName, 'tr-TR')
    );
  }, [firmAccounts, rawOrders, activeCompanyCode]);

  const resolveRepDisplay = (rec: { salesRepCode?: string; salesRepName?: string }): string | null => {
    const code = String(rec.salesRepCode || '').trim().toUpperCase();
    const name = String(rec.salesRepName || '').trim();
    const matched = code ? companyPlasiyers.find((p) => p.repCode === code || p.erpCariId === code) : undefined;
    const resolvedName = name || matched?.fullName || '';
    const resolvedCode = matched?.repCode || (code && code !== '0' ? code : '');
    if (resolvedName && resolvedCode && resolvedName.toUpperCase() !== resolvedCode) {
      return `${resolvedName} (${resolvedCode})`;
    }
    return resolvedName || resolvedCode || null;
  };

  if (!rawOrders) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="w-8 h-8 border-4 border-blue-600 dark:border-blue-400 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  const matchedSelfAcc = firmAccounts.find(
    (a) =>
      (!activeCompanyCode || a.companyCode.toUpperCase() === activeCompanyCode) &&
      a.repCode.toUpperCase() === (salesRep.code || '').trim().toUpperCase()
  );

  // Rol bazlı kapsam:
  // - Müşteri: Sadece kendi carisine ait kayıtlar
  // - Yönetici (Firma Yetkilisi / Admin): TÜM plasiyerlerin Sipariş, Fiş, Fatura ve İadeleri (+ seçili plasiyer filtresi)
  // - Saha Plasiyeri: Kendi kestiği Sipariş, Fiş, Fatura ve İadeler
  const scopedAllDocs = (() => {
    if (userRole === 'customer' && currentCustomerUser) {
      return rawOrders.filter(
        (o) =>
          o.customerId === currentCustomerUser.id ||
          o.customerCode === currentCustomerUser.code
      );
    }
    if (isManagerView) {
      if (selectedRepFilter === 'ALL') return rawOrders;
      const targetRep = companyPlasiyers.find((p) => p.repCode === selectedRepFilter);
      if (!targetRep) return rawOrders;
      return rawOrders.filter((o) =>
        doesRecordMatchSalesRep(o, targetRep.repCode, targetRep.fullName, targetRep.erpCariId)
      );
    }
    return rawOrders.filter(
      (o) =>
        o.status === 'pending' ||
        o.status === 'failed' ||
        doesRecordMatchSalesRep(o, salesRep.code, salesRep.name, matchedSelfAcc?.erpCariId)
    );
  })();

  const allPureOrders = scopedAllDocs.filter((o) => getOrderSubCategory(o) === 'orders');
  const allReceiptDocs = scopedAllDocs.filter((o) => getOrderSubCategory(o) === 'receipts');
  const allInvoiceDocs = scopedAllDocs.filter((o) => getOrderSubCategory(o) === 'invoices');

  const allReturns = (() => {
    const list = rawReturns || [];
    if (userRole === 'customer' && currentCustomerUser) {
      return list.filter(
        (r) =>
          r.customerId === currentCustomerUser.id ||
          r.customerCode === currentCustomerUser.code
      );
    }
    if (isManagerView) {
      if (selectedRepFilter === 'ALL') return list;
      const targetRep = companyPlasiyers.find((p) => p.repCode === selectedRepFilter);
      if (!targetRep) return list;
      return list.filter((r) =>
        doesRecordMatchSalesRep(r, targetRep.repCode, targetRep.fullName, targetRep.erpCariId)
      );
    }
    return list.filter(
      (r) =>
        r.syncStatus === 'pending' ||
        r.syncStatus === 'failed' ||
        doesRecordMatchSalesRep(r, salesRep.code, salesRep.name, matchedSelfAcc?.erpCariId)
    );
  })();

  const allQuotes = (() => {
    const list = (rawQuotes || []).filter(
      (q) =>
        !activeCompanyCode ||
        activeCompanyCode === '01' ||
        activeCompanyCode === 'POLATLAR' ||
        !q.companyCode ||
        q.companyCode.toUpperCase() === activeCompanyCode
    );
    if (userRole === 'customer' && currentCustomerUser) {
      return list.filter(
        (q) =>
          q.customerId === currentCustomerUser.id ||
          q.customerCode === currentCustomerUser.code
      );
    }
    if (isManagerView) {
      if (selectedRepFilter === 'ALL') return list;
      const targetRep = companyPlasiyers.find((p) => p.repCode === selectedRepFilter);
      if (!targetRep) return list;
      return list.filter((q) =>
        doesRecordMatchSalesRep(
          { salesRepCode: q.salesRepCode, salesRepName: q.preparedBy },
          targetRep.repCode,
          targetRep.fullName,
          targetRep.erpCariId
        )
      );
    }
    return list.filter((q) =>
      doesRecordMatchSalesRep(
        { salesRepCode: q.salesRepCode, salesRepName: q.preparedBy },
        salesRep.code,
        salesRep.name,
        matchedSelfAcc?.erpCariId
      )
    );
  })();

  const matchesDateRange = (isoOrDateStr?: string): boolean => {
    if (datePreset === 'all' || (!startDate && !endDate)) return true;
    const itemDate = extractItemLocalDate(isoOrDateStr);
    if (!itemDate) return true;
    if (startDate && itemDate < startDate) return false;
    if (endDate && itemDate > endDate) return false;
    return true;
  };

  const pureOrders = allPureOrders.filter((o) => matchesDateRange(o.createdAt || o.orderDate));
  const receiptDocs = allReceiptDocs.filter((o) => matchesDateRange(o.createdAt || o.orderDate));
  const invoiceDocs = allInvoiceDocs.filter((o) => matchesDateRange(o.createdAt || o.orderDate));
  const returns = allReturns.filter((r) => matchesDateRange(r.createdAt));
  const quotes = allQuotes.filter((q) => matchesDateRange(q.quoteDate || q.createdAt));

  const activeDateRangeLabel =
    datePreset === 'all' || (!startDate && !endDate)
      ? 'Tüm Tarihler'
      : startDate === endDate
      ? formatShortDateTR(startDate)
      : `${formatShortDateTR(startDate)} - ${formatShortDateTR(endDate)}`;

  const activeDocList =
    activeTabSub === 'receipts'
      ? receiptDocs
      : activeTabSub === 'invoices'
      ? invoiceDocs
      : pureOrders;

  const filteredDocs = activeDocList.filter((o) => {
    if (activeFilter === 'pending') return o.status === 'pending' || o.status === 'failed';
    if (activeFilter === 'synced') return o.status === 'synced';
    return true;
  });

  const filteredReturns = returns.filter((r) => {
    if (activeFilter === 'pending') return r.syncStatus === 'pending' || r.syncStatus === 'failed';
    if (activeFilter === 'synced') return r.syncStatus === 'synced';
    return true;
  });

  const pendingOrdersCount = pureOrders.filter((o) => o.status === 'pending' || o.status === 'failed').length;
  const pendingReceiptsCount = receiptDocs.filter((o) => o.status === 'pending' || o.status === 'failed').length;
  const pendingInvoicesCount = invoiceDocs.filter((o) => o.status === 'pending' || o.status === 'failed').length;
  const pendingReturnsCount = returns.filter((r) => r.syncStatus === 'pending' || r.syncStatus === 'failed').length;
  const totalPending =
    pendingOrdersCount + pendingReceiptsCount + pendingInvoicesCount + pendingReturnsCount;

  const activeAllTotalCount =
    activeTabSub === 'orders'
      ? allPureOrders.length
      : activeTabSub === 'receipts'
      ? allReceiptDocs.length
      : activeTabSub === 'invoices'
      ? allInvoiceDocs.length
      : activeTabSub === 'quotes'
      ? allQuotes.length
      : allReturns.length;

  const activeCurrentTotalCount =
    activeTabSub === 'returns'
      ? returns.length
      : activeTabSub === 'quotes'
      ? quotes.length
      : activeDocList.length;

  const activePendingCount =
    activeTabSub === 'orders'
      ? pendingOrdersCount
      : activeTabSub === 'receipts'
      ? pendingReceiptsCount
      : activeTabSub === 'invoices'
      ? pendingInvoicesCount
      : activeTabSub === 'quotes'
      ? 0
      : pendingReturnsCount;

  const activeSyncedCount =
    activeTabSub === 'returns'
      ? returns.filter((r) => r.syncStatus === 'synced').length
      : activeTabSub === 'quotes'
      ? quotes.length
      : activeDocList.filter((o) => o.status === 'synced').length;

  const totalActiveDocsAmount = activeDocList.reduce((acc, o) => acc + (o.grandTotal || 0), 0);
  const totalReturnAmount = returns.reduce((acc, r) => acc + (r.grandTotal || 0), 0);
  const totalQuotesAmount = quotes.reduce(
    (acc, q) => acc + (q.designMode === 'unpriced' ? 0 : q.showVat ? q.grandTotal || 0 : q.subtotal || 0),
    0
  );

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('tr-TR', {
      style: 'currency',
      currency: 'TRY',
      minimumFractionDigits: 2,
    }).format(val);
  };

  const formatDate = (isoString: string) => {
    const d = new Date(isoString);
    return d.toLocaleString('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const returnReasonLabels: Record<string, string> = {
    hasarli_kusurlu: 'Hasarlı / Kusurlu',
    skt_gecmis: 'SKT Geçmiş',
    yanlis_siparis: 'Yanlış Sipariş',
    fazla_sevkiyat: 'Fazla Sevkiyat',
    musteri_vazgecti: 'Müşteri Vazgeçti',
    diger: 'Diğer',
  };

  const buildOrderForPrint = (order: Order): Order => {
    const cat = getOrderSubCategory(order);
    return {
      ...order,
      documentType:
        cat === 'invoices' ? 'invoice' : cat === 'receipts' ? 'receipt' : 'order',
    };
  };

  return (
    <div className="p-3 md:p-6 pb-36 md:pb-12 space-y-4 max-w-7xl mx-auto text-slate-900 dark:text-slate-100 animate-fadeIn w-full">
      {/* Üst Sekmeler: Sipariş | Fiş | Fatura | Teklif | İade */}
      {userRole !== 'customer' && (
        <div className="grid grid-cols-5 gap-1 p-1 bg-slate-200/80 dark:bg-slate-800/80 rounded-2xl text-[11px] sm:text-xs font-bold shadow-inner">
          <button
            type="button"
            onClick={() => setActiveTabSub('orders')}
            className={`py-2.5 px-1 rounded-xl flex items-center justify-center gap-1 transition-all ${
              activeTabSub === 'orders'
                ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Sipariş ({pureOrders.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTabSub('receipts')}
            className={`py-2.5 px-1 rounded-xl flex items-center justify-center gap-1 transition-all ${
              activeTabSub === 'receipts'
                ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Receipt className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Fiş ({receiptDocs.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTabSub('invoices')}
            className={`py-2.5 px-1 rounded-xl flex items-center justify-center gap-1 transition-all ${
              activeTabSub === 'invoices'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <FileCheck className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Fatura ({invoiceDocs.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTabSub('quotes')}
            className={`py-2.5 px-1 rounded-xl flex items-center justify-center gap-1 transition-all ${
              activeTabSub === 'quotes'
                ? 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <FileSignature className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Teklif ({quotes.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTabSub('returns')}
            className={`py-2.5 px-1 rounded-xl flex items-center justify-center gap-1 transition-all ${
              activeTabSub === 'returns'
                ? 'bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">İade ({returns.length})</span>
          </button>
        </div>
      )}

      {/* Yönetici İçin Tüm Plasiyerler / Plasiyer Bazlı Filtre Çubuğu */}
      {isManagerView && companyPlasiyers.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-xs space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800 dark:text-slate-100">
              <Users className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>Plasiyer Filtresi (Yönetici Görünümü)</span>
            </div>
            <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-200/70 dark:border-indigo-800/60 px-2.5 py-0.5 rounded-full">
              {selectedRepFilter === 'ALL'
                ? `Tüm Plasiyerler (${companyPlasiyers.length})`
                : companyPlasiyers.find((p) => p.repCode === selectedRepFilter)?.fullName || selectedRepFilter}
            </span>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedRepFilter('ALL')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition active:scale-95 border ${
                selectedRepFilter === 'ALL'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 border-slate-200/80 dark:border-slate-700/80 hover:bg-slate-200/80 dark:hover:bg-slate-700'
              }`}
            >
              Tüm Plasiyerler
            </button>
            {companyPlasiyers.map((rep) => {
              const isSelected = selectedRepFilter === rep.repCode;
              return (
                <button
                  key={rep.repCode}
                  type="button"
                  onClick={() => setSelectedRepFilter(rep.repCode)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition active:scale-95 border flex items-center gap-1.5 ${
                    isSelected
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 border-slate-200/80 dark:border-slate-700/80 hover:bg-slate-200/80 dark:hover:bg-slate-700'
                  }`}
                >
                  <User className="w-3 h-3" />
                  <span>{rep.fullName}</span>
                  <span className="font-mono text-[10px] opacity-80">({rep.repCode})</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Tarih Aralığı & Gün Seçimi Filtresi */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-xs space-y-2.5 transition">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800 dark:text-slate-100">
            <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>Rapor Tarihi Filtresi</span>
          </div>
          <span className="text-[11px] font-bold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/70 border border-blue-200/70 dark:border-blue-800/60 px-2.5 py-0.5 rounded-full">
            {datePreset === 'today' ? `Bugün (${activeDateRangeLabel})` : activeDateRangeLabel}
          </span>
        </div>

        {/* Hızlı Tarih Seçim Butonları */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {(
            [
              { id: 'today', label: 'Bugün' },
              { id: 'yesterday', label: 'Dün' },
              { id: 'week', label: 'Son 7 Gün' },
              { id: 'month', label: 'Bu Ay' },
              { id: 'all', label: `Tümü (${activeAllTotalCount})` },
            ] as const
          ).map((p) => {
            const isActive = datePreset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => applyDatePreset(p.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition active:scale-95 border ${
                  isActive
                    ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                    : 'bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 border-slate-200/80 dark:border-slate-700/80 hover:bg-slate-200/80 dark:hover:bg-slate-700'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Başlangıç ve Bitiş Tarihi Seçicileri */}
        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <div>
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
              Başlangıç Tarihi
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                const val = e.target.value;
                setDatePreset('custom');
                setStartDate(val);
                if (val && endDate && val > endDate) {
                  setEndDate(val);
                }
              }}
              className="w-full px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
              Bitiş Tarihi
            </label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                const val = e.target.value;
                setDatePreset('custom');
                setEndDate(val);
                if (val && startDate && val < startDate) {
                  setStartDate(val);
                }
              }}
              className="w-full px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>
      </div>

      {/* Durum & Özet Kartı */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs flex items-center justify-between gap-3 transition">
        <div>
          <span className="text-xs text-slate-500 dark:text-slate-400 block font-medium">
            {userRole === 'customer'
              ? 'B2B Sipariş Takip Havuzu'
              : activeTabSub === 'orders'
              ? 'Saha Sipariş Raporu'
              : activeTabSub === 'receipts'
              ? 'Satış Fişleri Raporu'
              : activeTabSub === 'invoices'
              ? 'Satış Faturaları Raporu'
              : activeTabSub === 'quotes'
              ? 'Kurumsal Teklifler (Fiyatlı & Fiyatsız Liste)'
              : 'Saha İade & Değişim Fişleri'}
          </span>
          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
            <span className="text-lg font-bold text-slate-900 dark:text-white">
              {activeTabSub === 'orders'
                ? `${pureOrders.length} Sipariş`
                : activeTabSub === 'receipts'
                ? `${receiptDocs.length} Satış Fişi`
                : activeTabSub === 'invoices'
                ? `${invoiceDocs.length} Satış Faturası`
                : activeTabSub === 'quotes'
                ? `${quotes.length} Teklif`
                : `${returns.length} İade Fişi`}
            </span>
            <span className="text-xs font-extrabold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 rounded-full">
              {formatCurrency(
                activeTabSub === 'returns'
                  ? totalReturnAmount
                  : activeTabSub === 'quotes'
                  ? totalQuotesAmount
                  : totalActiveDocsAmount
              )}
            </span>
            {totalPending > 0 && userRole === 'plasiyer' && (
              <span className="bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 text-xs font-bold px-2 py-0.5 rounded-full flex items-center gap-1 border border-rose-200 dark:border-rose-900/60">
                <Clock className="w-3 h-3" />
                {totalPending} Bekleyen
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeTabSub === 'quotes' && userRole !== 'customer' && (
            <button
              type="button"
              onClick={() => {
                setEditingQuoteRecord(null);
                setIsQuoteEditorOpen(true);
              }}
              className="flex items-center gap-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold px-3 py-2 rounded-xl shadow-xs transition active:scale-95"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Yeni Teklif</span>
            </button>
          )}

          {activeTabSub === 'returns' && userRole === 'plasiyer' && (
            <button
              onClick={() => openReturnModal()}
              className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-3 py-2 rounded-xl shadow-xs transition active:scale-95"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>İade Al</span>
            </button>
          )}

          {totalPending > 0 && userRole === 'plasiyer' && (
            <button
              onClick={() => triggerSync()}
              disabled={isSyncing}
              className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-3 py-2 rounded-xl shadow-xs transition active:scale-95"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'İletiliyor...' : 'Merkeze Aktar'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Durum Filtre Tabları */}
      {activeTabSub !== 'quotes' && (
        <div className="grid grid-cols-3 gap-1 bg-slate-200/70 dark:bg-slate-800/60 p-1 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400">
          <button
            onClick={() => setActiveFilter('all')}
            className={`py-1.5 rounded-lg transition ${
              activeFilter === 'all' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-bold shadow-xs' : ''
            }`}
          >
            Tümü ({activeCurrentTotalCount})
          </button>
          <button
            onClick={() => setActiveFilter('pending')}
            className={`py-1.5 rounded-lg transition ${
              activeFilter === 'pending' ? 'bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 font-bold shadow-xs' : ''
            }`}
          >
            Bekleyen ({activePendingCount})
          </button>
          <button
            onClick={() => setActiveFilter('synced')}
            className={`py-1.5 rounded-lg transition ${
              activeFilter === 'synced' ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 font-bold shadow-xs' : ''
            }`}
          >
            Onaylanan ({activeSyncedCount})
          </button>
        </div>
      )}

      {/* KURUMSAL TEKLİFLER LİSTESİ (GÖRSEL-7 AKSİYON BUTONLARI) */}
      {activeTabSub === 'quotes' && (
        <div className="space-y-3">
          {quotes.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 space-y-2.5">
              <FileSignature className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600 mb-1" />
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                {datePreset === 'today'
                  ? `Bugün (${activeDateRangeLabel}) için kayıtlı teklif bulunmuyor.`
                  : `Seçilen tarih aralığında (${activeDateRangeLabel}) teklif bulunmuyor.`}
              </p>
              <div className="flex items-center justify-center gap-2 pt-1 flex-wrap">
                {datePreset !== 'all' && allQuotes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => applyDatePreset('all')}
                    className="bg-blue-50 dark:bg-blue-950/70 hover:bg-blue-100 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-xs font-bold px-4 py-2 rounded-xl inline-flex items-center gap-1.5 transition"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    <span>Tüm Teklifleri Göster ({allQuotes.length})</span>
                  </button>
                )}
                {userRole !== 'customer' && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuoteRecord(null);
                      setIsQuoteEditorOpen(true);
                    }}
                    className="bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold px-4 py-2 rounded-xl inline-flex items-center gap-1.5 shadow-xs transition active:scale-95"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Yeni Teklif Hazırla</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            quotes.map((q) => (
              <div
                key={q.id || q.quoteNo}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2.5 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 font-extrabold text-xs">
                        {q.quoteNo}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                          q.designMode === 'unpriced'
                            ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                            : 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        }`}
                      >
                        {q.designMode === 'unpriced' ? '📋 Fiyatsız Liste' : '💰 Fiyatlı Teklif'}
                      </span>
                      <span className="text-xs text-slate-400">
                        {formatQuoteDateTR(q.quoteDate)}
                      </span>
                    </div>
                    <h3 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white mt-1">
                      {q.customerName}
                    </h3>
                    {q.title && (
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{q.title}</p>
                    )}
                    <div className="text-[11px] text-slate-400 mt-1">
                      {q.items?.length || 0} Kalem Ürün
                      {q.preparedBy?.trim() ? ` • Hazırlayan: ${q.preparedBy}` : ''}
                    </div>
                  </div>

                  {q.designMode !== 'unpriced' && (
                    <div className="text-right">
                      <span className="text-[11px] text-slate-400 block">Genel Toplam</span>
                      <span className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                        {formatQuoteMoney(
                          q.showVat ? q.grandTotal : q.subtotal,
                          q.currency || 'TRY'
                        )}
                      </span>
                    </div>
                  )}
                </div>

                {/* Görsel-7 Birebir Aksiyon Çubuğu */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        preloadQuoteImages(companyLogo, q.items);
                        setPreviewQuoteRecord(q);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-sky-50 hover:bg-sky-100 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30 text-xs font-bold transition active:scale-95"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Önizle</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        downloadQuotePdf(q, companyIssuer, companyLogo, 'priced')
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Fiyatlı PDF</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        downloadQuotePdf(q, companyIssuer, companyLogo, 'unpriced')
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Fiyatsız Liste PDF</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        printQuoteDocument(q, companyIssuer, companyLogo, q.designMode)
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition active:scale-95"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Yazdır</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        shareQuotePdfDirectly(q, companyIssuer, companyLogo, q.designMode)
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 text-xs font-bold transition active:scale-95"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>WhatsApp</span>
                    </button>
                  </div>

                  {userRole !== 'customer' && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          const cCode = getEffectiveCompanyCode(serverConfig);
                          const nextNo = await quoteService.generateNextQuoteNo(cCode);
                          const copy: QuoteRecord = {
                            ...q,
                            id: undefined,
                            quoteNo: nextNo,
                            quoteDate: toLocalDateStr(),
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString(),
                          };
                          const saved = await quoteService.saveQuote(copy, serverConfig);
                          setEditingQuoteRecord(saved);
                          setIsQuoteEditorOpen(true);
                        }}
                        className="p-2 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition"
                        title="Teklifi Çoğalt"
                      >
                        <Copy className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditingQuoteRecord(q);
                          setIsQuoteEditorOpen(true);
                        }}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-full bg-amber-50 hover:bg-amber-100 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 text-xs font-bold transition"
                        title="Fiyatlarda ve ürünlerde düzeltme yap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Düzelt</span>
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          if (
                            window.confirm(
                              `"${q.quoteNo}" numaralı teklifi silmek istediğinize emin misiniz?`
                            )
                          ) {
                            await quoteService.deleteQuote(q, serverConfig);
                          }
                        }}
                        className="p-2 rounded-full bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 transition"
                        title="Teklifi Sil"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* SİPARİŞ / FİŞ / FATURA LİSTESİ (Her sekme yalnızca kendi belgelerini gösterir) */}
      {(activeTabSub === 'orders' || activeTabSub === 'receipts' || activeTabSub === 'invoices') && (
        <div className="space-y-2.5 md:space-y-0 md:grid md:grid-cols-2 xl:grid-cols-3 md:gap-3.5">
          {filteredDocs.length === 0 ? (
            <div className="md:col-span-2 xl:col-span-3 bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 space-y-2.5">
              {activeTabSub === 'receipts' ? (
                <Receipt className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600 mb-1" />
              ) : activeTabSub === 'invoices' ? (
                <FileCheck className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600 mb-1" />
              ) : (
                <FileText className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600 mb-1" />
              )}
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                {activeTabSub === 'receipts'
                  ? datePreset === 'today'
                    ? `Bugün (${activeDateRangeLabel}) için kayıtlı satış fişi bulunmuyor.`
                    : `Seçilen tarih aralığında (${activeDateRangeLabel}) satış fişi bulunmuyor.`
                  : activeTabSub === 'invoices'
                  ? datePreset === 'today'
                    ? `Bugün (${activeDateRangeLabel}) için kayıtlı satış faturası bulunmuyor.`
                    : `Seçilen tarih aralığında (${activeDateRangeLabel}) satış faturası bulunmuyor.`
                  : datePreset === 'today'
                  ? `Bugün (${activeDateRangeLabel}) için kayıtlı sipariş bulunmuyor.`
                  : `Seçilen tarih aralığında (${activeDateRangeLabel}) sipariş bulunmuyor.`}
              </p>
              {datePreset !== 'all' && activeAllTotalCount > 0 && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => applyDatePreset('all')}
                    className="bg-blue-50 dark:bg-blue-950/70 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-xs font-bold px-4 py-2 rounded-xl inline-flex items-center gap-1.5 transition active:scale-95"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    <span>
                      Tüm Kayıtları Göster ({activeAllTotalCount})
                    </span>
                  </button>
                </div>
              )}
              {userRole === 'customer' && (
                <button
                  onClick={() => setActiveTab('catalog')}
                  className="mt-2 bg-emerald-600 text-white text-xs font-bold px-4 py-2 rounded-xl inline-flex items-center gap-1.5"
                >
                  <ShoppingBag className="w-3.5 h-3.5" />
                  <span>Vitrinden Sipariş Ver</span>
                </button>
              )}
            </div>
          ) : (
            filteredDocs.map((order) => {
              const isPending = order.status === 'pending';
              const isFailed = order.status === 'failed';
              const isSynced = order.status === 'synced';
              const cat = getOrderSubCategory(order);

              return (
                <div
                  key={order.id || `${cat}-${order.tempId}-${order.erp12DocNo || ''}`}
                  onClick={() => setInspectOrder(buildOrderForPrint(order))}
                  className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 shadow-xs transition cursor-pointer active:scale-[0.99] space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {cat === 'receipts' ? (
                          <span className="text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-900/60 px-1.5 py-0.5 rounded">
                            Satış Fişi
                          </span>
                        ) : cat === 'invoices' ? (
                          <span className="text-[10px] font-extrabold text-indigo-700 dark:text-indigo-300 bg-indigo-100 dark:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-900/60 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                            <FileCheck className="w-3 h-3" />
                            <span>Satış Faturası</span>
                          </span>
                        ) : (
                          <span className="text-[10px] font-extrabold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 border border-blue-200/70 dark:border-blue-900/60 px-1.5 py-0.5 rounded">
                            Sipariş
                          </span>
                        )}
                        <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                          {order.tempId}
                        </span>
                        {order.erp12DocNo && order.erp12DocNo !== order.tempId && (
                          <span className="text-[10px] font-mono font-bold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-950/70 border border-blue-200 dark:border-blue-900/60 px-1.5 py-0.5 rounded">
                            {order.erp12DocNo}
                          </span>
                        )}
                        {cat === 'orders' && order.invoiceStatus === 'invoiced' && (
                          <span className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-100 dark:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-900/60 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                            <FileCheck className="w-3 h-3" />
                            <span>Faturalandı</span>
                          </span>
                        )}
                      </div>
                      <h3 className="font-bold text-sm text-slate-900 dark:text-white mt-1 truncate">
                        {order.customerName}
                      </h3>
                      <div className="text-xs text-slate-400 dark:text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3 h-3" />
                          <span>{formatDate(order.createdAt)}</span>
                        </span>
                        {resolveRepDisplay(order) && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.2 rounded">
                            <User className="w-2.5 h-2.5 text-indigo-500" />
                            <span>{resolveRepDisplay(order)}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Durum & Tutar */}
                    <div className="shrink-0 text-right">
                      {isSynced && (
                        <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-900/60 px-2 py-0.5 rounded-full">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Onaylandı</span>
                        </span>
                      )}
                      {isPending && (
                        <span className="flex items-center gap-1 text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/70 border border-amber-200 dark:border-amber-900/60 px-2 py-0.5 rounded-full">
                          <Clock className="w-3 h-3" />
                          <span>Bekliyor</span>
                        </span>
                      )}
                      {isFailed && (
                        <span className="flex items-center gap-1 text-[11px] font-bold text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-950/70 border border-rose-200 dark:border-rose-900/60 px-2 py-0.5 rounded-full">
                          <AlertCircle className="w-3 h-3" />
                          <span>Hata</span>
                        </span>
                      )}

                      <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-1.5">
                        {formatCurrency(order.grandTotal)}
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>{order.items.length} Kalem Ürün</span>

                    <div className="flex items-center gap-1.5">
                      {canEditDocs && (cat === 'receipts' || cat === 'invoices') && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingOrder(buildOrderForPrint(order));
                          }}
                          className="flex items-center gap-1 text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/70 hover:bg-indigo-100 dark:hover:bg-indigo-900/80 border border-indigo-200/80 dark:border-indigo-800/60 px-2.5 py-1 rounded-lg text-xs font-bold transition active:scale-95"
                          title={cat === 'invoices' ? 'Faturada Değişiklik Yap' : 'Fişte Değişiklik Yap'}
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Düzenle</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openPrintSlip({ type: 'order', orderData: buildOrderForPrint(order) });
                        }}
                        className="flex items-center gap-1 text-slate-700 dark:text-slate-200 hover:text-indigo-600 dark:hover:text-indigo-400 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-2.5 py-1 rounded-lg text-xs font-semibold transition active:scale-95"
                        title={cat === 'invoices' ? 'Fatura Görüntüle / Yazdır' : 'Fiş Görüntüle / Yazdır'}
                      >
                        <Printer className="w-3.5 h-3.5 text-indigo-500" />
                        <span>{cat === 'invoices' ? 'Fatura Yazdır' : 'Fiş Yazdır'}</span>
                      </button>

                      <div
                        className={`flex items-center gap-0.5 font-semibold ${
                          userRole === 'customer'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-blue-600 dark:text-blue-400'
                        }`}
                      >
                        <span>Detay</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* İADELER LİSTESİ */}
      {activeTabSub === 'returns' && (
        <div className="space-y-2.5 md:space-y-0 md:grid md:grid-cols-2 xl:grid-cols-3 md:gap-3.5">
          {filteredReturns.length === 0 ? (
            <div className="md:col-span-2 xl:col-span-3 bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
              <RotateCcw className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
              <p className="text-sm font-semibold">Bu filtrede iade kaydı bulunmuyor.</p>
              {datePreset !== 'all' && allReturns.length > 0 && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => applyDatePreset('all')}
                    className="bg-blue-50 dark:bg-blue-950/70 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-xs font-bold px-4 py-2 rounded-xl inline-flex items-center gap-1.5 transition active:scale-95"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    <span>Tüm İadeleri Göster ({allReturns.length})</span>
                  </button>
                </div>
              )}
              {userRole === 'plasiyer' && (
                <div className="pt-2">
                  <button
                    onClick={() => openReturnModal()}
                    className="mt-1 bg-rose-600 text-white text-xs font-bold px-4 py-2 rounded-xl inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>İlk İadeyi Al</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            filteredReturns.map((ret) => {
              const isPending = ret.syncStatus === 'pending';
              const isFailed = ret.syncStatus === 'failed';
              const isSynced = ret.syncStatus === 'synced';

              return (
                <div
                  key={ret.id || ret.tempId}
                  onClick={() => setInspectReturn(ret)}
                  className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 shadow-xs transition cursor-pointer active:scale-[0.99] space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                          {ret.receiptNo || ret.tempId}
                        </span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border flex items-center gap-1 text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-950/70 border-rose-200 dark:border-rose-900/60">
                          <RotateCcw className="w-3 h-3" />
                          <span>İade Fişi</span>
                        </span>
                        {ret.erpDocNo && (
                          <span className="text-[10px] font-mono font-bold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-950/70 border border-blue-200 dark:border-blue-900/60 px-1.5 py-0.5 rounded">
                            {ret.erpDocNo}
                          </span>
                        )}
                      </div>

                      <h3 className="font-bold text-sm text-slate-900 dark:text-white mt-1 truncate">
                        {ret.customerName}
                      </h3>
                      <div className="text-xs text-slate-400 dark:text-slate-500 mt-0.5 flex items-center gap-1">
                        <Calendar className="w-3 h-3" />
                        <span>{formatDate(ret.createdAt)}</span>
                      </div>

                      {ret.notes && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 italic">
                          "{ret.notes}"
                        </p>
                      )}
                    </div>

                    {/* Tutar & Senkron */}
                    <div className="shrink-0 text-right">
                      {isSynced && (
                        <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-900/60 px-2 py-0.5 rounded-full">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>ERP Aktarıldı</span>
                        </span>
                      )}
                      {isPending && (
                        <span className="flex items-center gap-1 text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/70 border border-amber-200 dark:border-amber-900/60 px-2 py-0.5 rounded-full">
                          <Clock className="w-3 h-3" />
                          <span>Bekliyor</span>
                        </span>
                      )}
                      {isFailed && (
                        <span className="flex items-center gap-1 text-[11px] font-bold text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-950/70 border border-rose-200 dark:border-rose-900/60 px-2 py-0.5 rounded-full">
                          <AlertCircle className="w-3 h-3" />
                          <span>Hata</span>
                        </span>
                      )}

                      <div className="text-base font-black text-rose-600 dark:text-rose-400 mt-1.5 flex items-center justify-end gap-0.5">
                        <span>- {formatCurrency(ret.grandTotal)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>{ret.items.length} Kalem İade Ürünü</span>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openPrintSlip({ type: 'return', returnData: ret });
                        }}
                        className="flex items-center gap-1 text-slate-700 dark:text-slate-200 hover:text-rose-600 dark:hover:text-rose-400 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-2.5 py-1 rounded-lg text-xs font-semibold transition active:scale-95"
                        title="İade Fişi Yazdır"
                      >
                        <Printer className="w-3.5 h-3.5 text-rose-500" />
                        <span>İade Fişi</span>
                      </button>

                      <div className="flex items-center gap-0.5 font-semibold text-rose-600 dark:text-rose-400">
                        <span>Detay</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Sipariş / Fiş / Fatura Detay Modalı */}
      {inspectOrder && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[85vh] overflow-y-auto p-4 space-y-4 shadow-2xl border border-slate-200 dark:border-slate-800">
            {/* Modal Başlık */}
            <div className="flex items-start justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <span className="text-xs font-mono font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">
                  {inspectOrder.erp12DocNo || inspectOrder.tempId}
                </span>
                <h3 className="text-base font-bold text-slate-900 dark:text-white mt-1">
                  {inspectOrder.customerName}
                </h3>
                <div className="flex items-center gap-2 flex-wrap mt-0.5">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {formatDate(inspectOrder.createdAt)}
                  </span>
                  {resolveRepDisplay(inspectOrder) && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/70 px-2 py-0.5 rounded">
                      <User className="w-3 h-3" />
                      <span>Plasiyer: {resolveRepDisplay(inspectOrder)}</span>
                    </span>
                  )}
                </div>
              </div>
              <button
                onClick={() => setInspectOrder(null)}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 bg-slate-100 dark:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Ürün Listesi */}
            <div className="space-y-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400 block">
                Belge Kalemleri
              </span>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-100 dark:border-slate-800 rounded-xl overflow-hidden">
                {inspectOrder.items.map((item, idx) => (
                  <div key={idx} className="p-2.5 flex items-center justify-between text-xs bg-slate-50/50 dark:bg-slate-855/40">
                    <div className="flex-1 min-w-0 pr-2">
                      <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">{item.productName}</p>
                      <p className="text-[11px] text-slate-400">
                        {item.quantity} {item.unit} x {formatCurrency(item.unitPrice)}
                        {item.discountPercent > 0 && ` (-%${item.discountPercent})`}
                      </p>
                    </div>
                    <span className="font-bold text-slate-900 dark:text-white shrink-0">
                      {formatCurrency(item.grandTotal)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Toplam Özeti */}
            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-100 dark:border-slate-750 text-xs space-y-1.5">
              <div className="flex justify-between text-slate-500 dark:text-slate-400">
                <span>Ara Toplam:</span>
                <span>{formatCurrency(inspectOrder.subtotal)}</span>
              </div>
              {inspectOrder.totalDiscount > 0 && (
                <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold">
                  <span>Toplam İskonto:</span>
                  <span>- {formatCurrency(inspectOrder.totalDiscount)}</span>
                </div>
              )}
              <div className="flex justify-between text-slate-500 dark:text-slate-400">
                <span>Toplam KDV:</span>
                <span>{formatCurrency(inspectOrder.totalVat)}</span>
              </div>
              <div className="flex justify-between font-black text-sm pt-2 border-t border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white">
                <span>Genel Toplam:</span>
                <span className="text-base text-emerald-600 dark:text-emerald-400 font-black">
                  {formatCurrency(inspectOrder.grandTotal)}
                </span>
              </div>
            </div>

            {/* Yalnızca Sipariş kayıtlarında Faturalandırma Durumu */}
            {getOrderSubCategory(inspectOrder) === 'orders' && (
              <div className="p-3.5 rounded-2xl border text-xs flex items-center justify-between bg-slate-50 dark:bg-slate-800/60 border-slate-100 dark:border-slate-750">
                <div>
                  <span className="text-slate-400 block text-[10px] uppercase font-bold">Fatura Durumu</span>
                  {inspectOrder.invoiceStatus === 'invoiced' ? (
                    <div className="flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400 font-bold mt-0.5">
                      <FileCheck className="w-4 h-4" />
                      <span>Faturası Kesildi ({inspectOrder.invoiceNo || inspectOrder.erp12DocNo})</span>
                    </div>
                  ) : (
                    <span className="text-amber-600 dark:text-amber-400 font-semibold mt-0.5 block">
                      ⏳ Fatura Sevk Onayı Bekliyor
                    </span>
                  )}
                </div>

                {userRole === 'plasiyer' && inspectOrder.invoiceStatus !== 'invoiced' && (
                  <button
                    type="button"
                    onClick={() => {
                      const ord = inspectOrder;
                      setInspectOrder(null);
                      setInvoicingOrder(ord);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center gap-1 shadow-xs transition active:scale-95"
                  >
                    <FileCheck className="w-3.5 h-3.5" />
                    <span>Faturalaştır</span>
                  </button>
                )}
              </div>
            )}

            {/* Butonlar */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {canEditDocs &&
                (getOrderSubCategory(inspectOrder) === 'receipts' ||
                  getOrderSubCategory(inspectOrder) === 'invoices') && (
                  <button
                    type="button"
                    onClick={() => {
                      const ord = buildOrderForPrint(inspectOrder);
                      setInspectOrder(null);
                      setEditingOrder(ord);
                    }}
                    className="flex-1 min-w-[130px] flex items-center justify-center gap-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold py-2.5 rounded-xl transition active:scale-95 shadow-xs"
                  >
                    <Pencil className="w-4 h-4" />
                    <span>
                      {getOrderSubCategory(inspectOrder) === 'invoices'
                        ? 'Faturayı Düzenle'
                        : 'Fişi Düzenle'}
                    </span>
                  </button>
                )}

              <button
                type="button"
                onClick={() => {
                  const ord = buildOrderForPrint(inspectOrder);
                  setInspectOrder(null);
                  openPrintSlip({ type: 'order', orderData: ord });
                }}
                className="flex-1 min-w-[130px] flex items-center justify-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold py-2.5 rounded-xl transition active:scale-95 shadow-xs"
              >
                <Printer className="w-4 h-4" />
                <span>
                  {getOrderSubCategory(inspectOrder) === 'invoices' ? 'Fatura Yazdır' : 'Fiş Yazdır'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="flex-1 min-w-[100px] bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-white text-xs font-bold py-2.5 rounded-xl transition"
              >
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* İade Detay Modalı */}
      {inspectReturn && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[85vh] overflow-y-auto p-4 space-y-4 shadow-2xl border border-slate-200 dark:border-slate-800">
            {/* Modal Başlık */}
            <div className="flex items-start justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <span className="text-xs font-mono font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">
                  {inspectReturn.receiptNo || inspectReturn.tempId}
                </span>
                <h3 className="text-base font-bold text-slate-900 dark:text-white mt-1">
                  {inspectReturn.customerName}
                </h3>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {formatDate(inspectReturn.createdAt)}
                </span>
              </div>
              <button
                onClick={() => setInspectReturn(null)}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 bg-slate-100 dark:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* İade Kalemleri */}
            <div className="space-y-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400 block">İade Kalemleri</span>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-100 dark:border-slate-800 rounded-xl overflow-hidden">
                {inspectReturn.items.map((item, idx) => (
                  <div key={idx} className="p-2.5 flex items-center justify-between text-xs bg-slate-50/50 dark:bg-slate-850/40">
                    <div className="flex-1 min-w-0 pr-2">
                      <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">{item.productName}</p>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-[11px] text-slate-400">
                          {item.quantity} {item.unit} x {formatCurrency(item.unitPrice)}
                        </span>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300">
                          {returnReasonLabels[item.reason] || item.reason}
                        </span>
                      </div>
                    </div>
                    <span className="font-bold text-rose-600 dark:text-rose-400 shrink-0">
                      - {formatCurrency(item.totalAmount)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Toplam Özeti */}
            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-100 dark:border-slate-750 text-xs space-y-1.5">
              <div className="flex justify-between text-slate-500 dark:text-slate-400">
                <span>Ara Toplam (KDV Hariç):</span>
                <span>{formatCurrency(inspectReturn.subtotal)}</span>
              </div>
              <div className="flex justify-between text-slate-500 dark:text-slate-400">
                <span>Toplam KDV:</span>
                <span>{formatCurrency(inspectReturn.totalVat)}</span>
              </div>
              <div className="flex justify-between font-black text-sm pt-2 border-t border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white">
                <span>Cari Alacak / İade Tutarı:</span>
                <span className="text-base text-rose-600 dark:text-rose-400 font-black">- {formatCurrency(inspectReturn.grandTotal)}</span>
              </div>
            </div>

            {/* Senkron Durumu */}
            <div className="p-3 rounded-xl border text-xs flex items-center justify-between bg-slate-50 dark:bg-slate-800/60 border-slate-100 dark:border-slate-750">
              <span className="text-slate-400 text-[10px] uppercase font-bold">Aktarım Durumu</span>
              {inspectReturn.syncStatus === 'synced' ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>Aktarıldı ({inspectReturn.erpDocNo || 'FINANS'})</span>
                </span>
              ) : inspectReturn.syncStatus === 'failed' ? (
                <span className="text-rose-600 dark:text-rose-400 font-bold flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" />
                  <span>Hata: {inspectReturn.errorMessage || 'Bağlantı hatası'}</span>
                </span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400 font-bold flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  <span>Sırada Bekliyor</span>
                </span>
              )}
            </div>

            {/* Butonlar */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  const ret = inspectReturn;
                  setInspectReturn(null);
                  openPrintSlip({ type: 'return', returnData: ret });
                }}
                className="flex items-center justify-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold py-2.5 rounded-xl transition active:scale-95 shadow-xs"
              >
                <Printer className="w-4 h-4" />
                <span>Fiş Yazdır</span>
              </button>

              <button
                type="button"
                onClick={() => setInspectReturn(null)}
                className="w-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-white text-xs font-bold py-2.5 rounded-xl transition"
              >
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ERP12 Faturalaştırma Modalı */}
      <InvoiceOrderModal
        isOpen={!!invoicingOrder}
        order={invoicingOrder}
        onClose={() => setInvoicingOrder(null)}
        onSuccess={() => setInvoicingOrder(null)}
      />

      {/* Fiş & Fatura Değişiklik (Düzenleme) Modalı */}
      <DocumentEditModal
        isOpen={!!editingOrder}
        order={editingOrder}
        onClose={() => setEditingOrder(null)}
        onSaved={() => {
          setEditingOrder(null);
          syncService.pullOrdersFromERP(serverConfig);
        }}
      />

      {/* Kurumsal Teklif Hazırlama & Düzeltme Modalı */}
      <CustomerQuoteModal
        isOpen={isQuoteEditorOpen}
        initialEditQuote={editingQuoteRecord}
        onClose={() => {
          setIsQuoteEditorOpen(false);
          setEditingQuoteRecord(null);
        }}
      />

      {/* Kurumsal Teklif A4 Canlı Önizleme Modalı */}
      <QuotePreviewModal
        isOpen={!!previewQuoteRecord}
        quote={previewQuoteRecord}
        issuer={companyIssuer}
        companyLogo={companyLogo}
        onUploadCompanyLogo={async (dataUrl) => {
          setCompanyLogo(dataUrl);
          await quoteService.saveCompanyLogo(serverConfig, dataUrl);
        }}
        onEdit={(q) => {
          setPreviewQuoteRecord(null);
          setEditingQuoteRecord(q);
          setIsQuoteEditorOpen(true);
        }}
        onClose={() => setPreviewQuoteRecord(null)}
      />
    </div>
  );
};
