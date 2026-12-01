import React, { useState, useMemo, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import { syncService } from '../services/syncService';
import { formatFullName, plasiyerAuthService } from '../services/plasiyerAuthService';
import { doesRecordMatchSalesRep } from '../utils/plasiyerScope';
import type { EndOfDayReport, Order, PlasiyerAccount } from '../types';
import { 
  X, 
  Calendar, 
  Printer, 
  Share2, 
  TrendingUp, 
  Banknote, 
  Receipt, 
  FileCheck,
  Users
} from 'lucide-react';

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

export const DailyReportModal: React.FC = () => {
  const { 
    isDailyReportModalOpen, 
    closeDailyReportModal, 
    userRole,
    isCompanyManager,
    currentUser,
    salesRep, 
    serverConfig, 
    companyIssuer,
    openPrintSlip 
  } = useApp();

  const isManagerView = userRole === 'admin' || isCompanyManager;

  const [selectedDate, setSelectedDate] = useState<string>(() => toLocalDateStr());
  const [selectedRepFilter, setSelectedRepFilter] = useState<string>('ALL');
  const [firmAccounts, setFirmAccounts] = useState<PlasiyerAccount[]>(() =>
    plasiyerAuthService.getLocalAccounts()
  );

  useEffect(() => {
    if (isDailyReportModalOpen) {
      setSelectedDate(toLocalDateStr());
      setSelectedRepFilter('ALL');
      syncService.pullOrdersFromERP(serverConfig);
      plasiyerAuthService
        .syncAccountsFromSql(serverConfig)
        .then((accs) => setFirmAccounts(accs))
        .catch(() => {});
    }
  }, [isDailyReportModalOpen, serverConfig]);

  // Canlı verileri IndexedDB'den çek
  const orders = useLiveQuery(() => db.orders.toArray(), []) || [];
  const collections = useLiveQuery(() => db.collections.toArray(), []) || [];
  const visits = useLiveQuery(() => db.visits.toArray(), []) || [];
  const returns = useLiveQuery(() => db.returns.toArray(), []) || [];

  const activeCompanyCode = (
    currentUser?.companyCode ||
    salesRep.companyCode ||
    serverConfig.companyCode ||
    ''
  )
    .trim()
    .toUpperCase();

  const companyPlasiyers = useMemo(() => {
    const map = new Map<string, { repCode: string; fullName: string; erpCariId?: string }>();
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
      map.set(code, {
        repCode: code,
        fullName: formatFullName(acc.firstName, acc.lastName) || code,
        erpCariId: acc.erpCariId,
      });
    }
    return Array.from(map.values()).sort((a, b) => a.fullName.localeCompare(b.fullName, 'tr-TR'));
  }, [firmAccounts, activeCompanyCode]);

  const matchedSelfAcc = firmAccounts.find(
    (a) =>
      (!activeCompanyCode || a.companyCode.toUpperCase() === activeCompanyCode) &&
      a.repCode.toUpperCase() === (salesRep.code || '').trim().toUpperCase()
  );

  // Seçilen güne ve aktif kullanıcı/yönetici kapsamına ait belgeleri filtrele
  const dayDocs = useMemo(() => {
    const byDate = orders.filter(
      (o) => extractItemLocalDate(o.createdAt || o.orderDate) === selectedDate
    );
    if (isManagerView) {
      if (selectedRepFilter === 'ALL') return byDate;
      const target = companyPlasiyers.find((p) => p.repCode === selectedRepFilter);
      if (!target) return byDate;
      return byDate.filter((o) =>
        doesRecordMatchSalesRep(o, target.repCode, target.fullName, target.erpCariId)
      );
    }
    return byDate.filter(
      (o) =>
        o.status === 'pending' ||
        o.status === 'failed' ||
        doesRecordMatchSalesRep(o, salesRep.code, salesRep.name, matchedSelfAcc?.erpCariId)
    );
  }, [orders, selectedDate, isManagerView, selectedRepFilter, companyPlasiyers, salesRep, matchedSelfAcc]);

  const dayPureOrders = useMemo(
    () => dayDocs.filter((o) => getOrderSubCategory(o) === 'orders'),
    [dayDocs]
  );

  const dayReceipts = useMemo(
    () => dayDocs.filter((o) => getOrderSubCategory(o) === 'receipts'),
    [dayDocs]
  );

  const dayInvoices = useMemo(
    () => dayDocs.filter((o) => getOrderSubCategory(o) === 'invoices'),
    [dayDocs]
  );

  const dayCollections = useMemo(() => {
    const byDate = collections.filter((c) => extractItemLocalDate(c.createdAt) === selectedDate);
    if (isManagerView) {
      if (selectedRepFilter === 'ALL') return byDate;
      const target = companyPlasiyers.find((p) => p.repCode === selectedRepFilter);
      if (!target) return byDate;
      return byDate.filter((c) =>
        doesRecordMatchSalesRep(c, target.repCode, target.fullName, target.erpCariId)
      );
    }
    return byDate.filter(
      (c) =>
        c.syncStatus === 'pending' ||
        c.syncStatus === 'failed' ||
        doesRecordMatchSalesRep(c, salesRep.code, salesRep.name, matchedSelfAcc?.erpCariId)
    );
  }, [collections, selectedDate, isManagerView, selectedRepFilter, companyPlasiyers, salesRep, matchedSelfAcc]);

  const dayVisits = useMemo(() => {
    const selDateObj = new Date(selectedDate + 'T00:00:00');
    const dayOfWeek = selDateObj.getDay() === 0 ? 1 : Math.min(selDateObj.getDay(), 6);
    return visits.filter((v) => v.visitDate === selectedDate || v.dayOfWeek === dayOfWeek);
  }, [visits, selectedDate]);

  const dayReturns = useMemo(() => {
    const byDate = returns.filter((r) => extractItemLocalDate(r.createdAt) === selectedDate);
    if (isManagerView) {
      if (selectedRepFilter === 'ALL') return byDate;
      const target = companyPlasiyers.find((p) => p.repCode === selectedRepFilter);
      if (!target) return byDate;
      return byDate.filter((r) =>
        doesRecordMatchSalesRep(r, target.repCode, target.fullName, target.erpCariId)
      );
    }
    return byDate.filter(
      (r) =>
        r.syncStatus === 'pending' ||
        r.syncStatus === 'failed' ||
        doesRecordMatchSalesRep(r, salesRep.code, salesRep.name, matchedSelfAcc?.erpCariId)
    );
  }, [returns, selectedDate, isManagerView, selectedRepFilter, companyPlasiyers, salesRep, matchedSelfAcc]);

  // Gün Sonu Rapor Özeti Hesaplamaları
  const reportData: EndOfDayReport = useMemo(() => {
    // 1. Sipariş İcmali (Sadece Siparişler)
    let totalGross = 0;
    let totalDiscount = 0;
    let totalVat = 0;
    let totalNet = 0;

    dayPureOrders.forEach((o) => {
      totalGross += o.subtotal || 0;
      totalDiscount += o.totalDiscount || 0;
      totalVat += o.totalVat || 0;
      totalNet += o.grandTotal || 0;
    });

    // 1B. Satış Fişleri İcmali
    let receiptsTotal = 0;
    let receiptsDiscount = 0;
    dayReceipts.forEach((o) => {
      receiptsTotal += o.grandTotal || 0;
      receiptsDiscount += o.totalDiscount || 0;
    });

    // 1C. Satış Faturaları İcmali
    let invoicesTotal = 0;
    let invoicesDiscount = 0;
    dayInvoices.forEach((o) => {
      invoicesTotal += o.grandTotal || 0;
      invoicesDiscount += o.totalDiscount || 0;
    });

    // 2. Tahsilat İcmali
    let totalCol = 0;
    let cashAmt = 0;
    let cashCnt = 0;
    let posAmt = 0;
    let posCnt = 0;
    let checkAmt = 0;
    let checkCnt = 0;
    let transferAmt = 0;
    let transferCnt = 0;

    dayCollections.forEach((c) => {
      totalCol += c.amount || 0;
      if (c.paymentMethod === 'nakit') {
        cashAmt += c.amount;
        cashCnt++;
      } else if (c.paymentMethod === 'kredi_karti') {
        posAmt += c.amount;
        posCnt++;
      } else if (c.paymentMethod === 'cek') {
        checkAmt += c.amount;
        checkCnt++;
      } else if (c.paymentMethod === 'havale') {
        transferAmt += c.amount;
        transferCnt++;
      }
    });

    // 3. Ziyaret İcmali
    const totalPlanned = dayVisits.length;
    const completed = dayVisits.filter((v) => v.status === 'completed').length;
    const withOrder = dayVisits.filter((v) => v.orderCreated).length;
    const withoutOrder = completed - withOrder;
    const successRate = totalPlanned > 0 ? Math.round((completed / totalPlanned) * 100) : 0;

    const reasonsCount: Record<string, number> = {};
    dayVisits.forEach((v) => {
      if (v.noOrderReason) {
        reasonsCount[v.noOrderReason] = (reasonsCount[v.noOrderReason] || 0) + 1;
      }
    });

    // 4. İade İcmali
    let totalReturnAmt = 0;
    dayReturns.forEach((r) => {
      totalReturnAmt += r.grandTotal || 0;
    });

    return {
      date: selectedDate,
      salesRepCode: salesRep.code,
      salesRepName: salesRep.name,
      generatedAt: new Date().toISOString(),
      ordersSummary: {
        count: dayPureOrders.length,
        totalGross: Math.round(totalGross * 100) / 100,
        totalDiscount: Math.round(totalDiscount * 100) / 100,
        totalVat: Math.round(totalVat * 100) / 100,
        totalNet: Math.round(totalNet * 100) / 100,
      },
      receiptsSummary: {
        count: dayReceipts.length,
        totalDiscount: Math.round(receiptsDiscount * 100) / 100,
        totalAmount: Math.round(receiptsTotal * 100) / 100,
      },
      invoicesSummary: {
        count: dayInvoices.length,
        totalDiscount: Math.round(invoicesDiscount * 100) / 100,
        totalAmount: Math.round(invoicesTotal * 100) / 100,
      },
      collectionsSummary: {
        totalAmount: Math.round(totalCol * 100) / 100,
        cashAmount: Math.round(cashAmt * 100) / 100,
        cashCount: cashCnt,
        posAmount: Math.round(posAmt * 100) / 100,
        posCount: posCnt,
        checkAmount: Math.round(checkAmt * 100) / 100,
        checkCount: checkCnt,
        transferAmount: Math.round(transferAmt * 100) / 100,
        transferCount: transferCnt,
      },
      visitsSummary: {
        totalPlanned,
        completed,
        withOrder,
        withoutOrder: Math.max(0, withoutOrder),
        successRate,
        reasonsCount,
      },
      returnsSummary: {
        count: dayReturns.length,
        totalAmount: Math.round(totalReturnAmt * 100) / 100,
      },
      netCashBalance: Math.round(cashAmt * 100) / 100,
    };
  }, [dayPureOrders, dayReceipts, dayInvoices, dayCollections, dayVisits, dayReturns, selectedDate, salesRep]);

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('tr-TR', {
      style: 'currency',
      currency: 'TRY',
      minimumFractionDigits: 2,
    }).format(val);
  };

  const formatDateDisplay = (dateString: string) => {
    return new Date(dateString + 'T00:00:00').toLocaleDateString('tr-TR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      weekday: 'long',
    });
  };

  // WhatsApp ile Paylaşım Metni
  const handleWhatsAppShare = () => {
    const issuerTitle = (companyIssuer.brandName || companyIssuer.legalName || serverConfig.companyCode).trim();
    const receiptsCount = reportData.receiptsSummary?.count || 0;
    const receiptsTotal = reportData.receiptsSummary?.totalAmount || 0;
    const invoicesCount = reportData.invoicesSummary?.count || 0;
    const invoicesTotal = reportData.invoicesSummary?.totalAmount || 0;

    const text = 
      `*📊 ${issuerTitle} - GÜN SONU PLASİYER RAPORU (Z RAPORU)*\n` +
      `----------------------------------------\n` +
      `*Tarih:* ${formatDateDisplay(selectedDate)}\n` +
      `*Plasiyer:* ${salesRep.name} (${salesRep.code})\n` +
      `*Firma / Dönem:* ${issuerTitle} / ${serverConfig.period}\n` +
      `----------------------------------------\n` +
      `📦 *BELGE & SATIŞ ÖZETİ:*\n` +
      `• Sipariş Toplam: ${formatCurrency(reportData.ordersSummary.totalNet)} (${reportData.ordersSummary.count} Adet)\n` +
      `• Fiş Toplamı: ${formatCurrency(receiptsTotal)} (${receiptsCount} Adet)\n` +
      `• Fatura Toplamı: ${formatCurrency(invoicesTotal)} (${invoicesCount} Adet)\n\n` +
      `💵 *KASA & TAHSİLAT DÖKÜMÜ:*\n` +
      `• Nakit Tahsilat: ${formatCurrency(reportData.collectionsSummary.cashAmount)} (${reportData.collectionsSummary.cashCount} Adet)\n` +
      `• Kredi Kartı / POS: ${formatCurrency(reportData.collectionsSummary.posAmount)} (${reportData.collectionsSummary.posCount} Adet)\n` +
      `• Müşteri Çeki: ${formatCurrency(reportData.collectionsSummary.checkAmount)} (${reportData.collectionsSummary.checkCount} Adet)\n` +
      `• Havale / EFT: ${formatCurrency(reportData.collectionsSummary.transferAmount)} (${reportData.collectionsSummary.transferCount} Adet)\n` +
      `• *Toplam Tahsilat:* ${formatCurrency(reportData.collectionsSummary.totalAmount)}\n` +
      `----------------------------------------\n` +
      `💰 *GÜN SONU FİİLİ NAKİT KASA:* ${formatCurrency(reportData.netCashBalance)}\n` +
      `_Rapor Saati: ${new Date().toLocaleTimeString('tr-TR')}_`;

    const encoded = encodeURIComponent(text);
    window.open(`https://wa.me/?text=${encoded}`, '_blank');
  };

  // Termal Fiş Basımı
  const handleThermalPrint = () => {
    openPrintSlip({
      type: 'end_of_day',
      endOfDayData: reportData,
    });
  };

  // A4 Yazdırma
  const handleA4Print = () => {
    window.print();
  };

  if (!isDailyReportModalOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in">
      <div className="bg-white dark:bg-slate-900 w-full max-w-2xl rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[94vh]">
        {/* Üst Başlık Barı */}
        <div className="p-4 bg-gradient-to-r from-slate-900 to-slate-800 text-white flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-blue-600/30 border border-blue-500/40 flex items-center justify-center">
              <TrendingUp className="w-5 h-5 text-blue-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-extrabold tracking-tight">Gün Sonu Kapanış (Z Raporu)</h2>
                <span className={`${isManagerView ? 'bg-amber-500' : 'bg-blue-600'} text-white text-[10px] font-bold px-2 py-0.5 rounded-full`}>
                  {isManagerView ? 'Yönetici' : 'Plasiyer'}
                </span>
              </div>
              <span className="text-[11px] text-slate-400 block">
                {companyIssuer.brandName || companyIssuer.legalName} •{' '}
                {isManagerView
                  ? selectedRepFilter === 'ALL'
                    ? 'Tüm Plasiyerler'
                    : companyPlasiyers.find((p) => p.repCode === selectedRepFilter)?.fullName || selectedRepFilter
                  : `${salesRep.name} (${salesRep.code})`}{' '}
                • {formatDateDisplay(selectedDate)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Tarih Seçici */}
            <div className="flex items-center gap-1.5 bg-slate-800 border border-slate-700 rounded-xl px-2.5 py-1 text-xs text-white">
              <Calendar className="w-3.5 h-3.5 text-blue-400" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="bg-transparent text-xs text-white focus:outline-none cursor-pointer"
              />
            </div>

            <button
              onClick={closeDailyReportModal}
              className="p-1.5 rounded-full hover:bg-slate-800 text-slate-300 hover:text-white transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Gövde */}
        <div className="p-4 overflow-y-auto space-y-4 flex-1 text-xs">
          {/* Yönetici Plasiyer Seçimi */}
          {isManagerView && companyPlasiyers.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              <button
                type="button"
                onClick={() => setSelectedRepFilter('ALL')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition flex items-center gap-1 border ${
                  selectedRepFilter === 'ALL'
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Tüm Plasiyerler</span>
              </button>
              {companyPlasiyers.map((rep) => (
                <button
                  key={rep.repCode}
                  type="button"
                  onClick={() => setSelectedRepFilter(rep.repCode)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition border ${
                    selectedRepFilter === rep.repCode
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {rep.fullName} ({rep.repCode})
                </button>
              ))}
            </div>
          )}

          {/* 4 Ana KPI Kartı */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {/* 1. Sipariş Toplam */}
            <div className="p-3 rounded-2xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/60">
              <div className="flex items-center justify-between text-blue-600 dark:text-blue-400 mb-1">
                <span className="text-[10px] font-bold tracking-wider">SİPARİŞ TOPLAM</span>
                <TrendingUp className="w-3.5 h-3.5" />
              </div>
              <div className="text-base font-black text-slate-900 dark:text-white leading-tight">
                {formatCurrency(reportData.ordersSummary.totalNet)}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                {reportData.ordersSummary.count} Sipariş • {formatCurrency(reportData.ordersSummary.totalDiscount)} İsk.
              </div>
            </div>

            {/* 2. Fiş Toplamı */}
            <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60">
              <div className="flex items-center justify-between text-amber-600 dark:text-amber-400 mb-1">
                <span className="text-[10px] font-bold tracking-wider">FİŞ TOPLAMI</span>
                <Receipt className="w-3.5 h-3.5" />
              </div>
              <div className="text-base font-black text-amber-600 dark:text-amber-400 leading-tight">
                {formatCurrency(reportData.receiptsSummary?.totalAmount || 0)}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                {reportData.receiptsSummary?.count || 0} Fiş Kesildi
              </div>
            </div>

            {/* 3. Fatura Toplamı */}
            <div className="p-3 rounded-2xl bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-900/60">
              <div className="flex items-center justify-between text-purple-600 dark:text-purple-400 mb-1">
                <span className="text-[10px] font-bold tracking-wider">FATURA TOPLAMI</span>
                <FileCheck className="w-3.5 h-3.5" />
              </div>
              <div className="text-base font-black text-purple-600 dark:text-purple-400 leading-tight">
                {formatCurrency(reportData.invoicesSummary?.totalAmount || 0)}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                {reportData.invoicesSummary?.count || 0} Fatura Kesildi
              </div>
            </div>

            {/* 4. Tahsilat */}
            <div className="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60">
              <div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400 mb-1">
                <span className="text-[10px] font-bold tracking-wider">TAHSİLAT</span>
                <Banknote className="w-3.5 h-3.5" />
              </div>
              <div className="text-base font-black text-emerald-600 dark:text-emerald-400 leading-tight">
                {formatCurrency(reportData.collectionsSummary.totalAmount)}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                {dayCollections.length} Tahsilat • Nakit: {formatCurrency(reportData.collectionsSummary.cashAmount)}
              </div>
            </div>
          </div>

          {/* Kasa Kırılımı ve Fiili Kasa Özeti */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-extrabold text-xs text-slate-900 dark:text-white flex items-center gap-1.5">
                <Banknote className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                Gün Sonu Kasa & Tahsilat Dökümü
              </span>
              <span className="text-[11px] font-bold text-slate-500">
                Toplam: {formatCurrency(reportData.collectionsSummary.totalAmount)}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] text-slate-400 block font-medium">Nakit Kasa</span>
                <span className="font-extrabold text-sm text-slate-900 dark:text-white block mt-0.5">
                  {formatCurrency(reportData.collectionsSummary.cashAmount)}
                </span>
                <span className="text-[9px] text-slate-400">{reportData.collectionsSummary.cashCount} Adet Makbuz</span>
              </div>

              <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] text-slate-400 block font-medium">Kredi Kartı / POS</span>
                <span className="font-extrabold text-sm text-slate-900 dark:text-white block mt-0.5">
                  {formatCurrency(reportData.collectionsSummary.posAmount)}
                </span>
                <span className="text-[9px] text-slate-400">{reportData.collectionsSummary.posCount} Adet Slip</span>
              </div>

              <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] text-slate-400 block font-medium">Müşteri Çeki</span>
                <span className="font-extrabold text-sm text-slate-900 dark:text-white block mt-0.5">
                  {formatCurrency(reportData.collectionsSummary.checkAmount)}
                </span>
                <span className="text-[9px] text-slate-400">{reportData.collectionsSummary.checkCount} Adet Çek</span>
              </div>

              <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] text-slate-400 block font-medium">Havale / EFT</span>
                <span className="font-extrabold text-sm text-slate-900 dark:text-white block mt-0.5">
                  {formatCurrency(reportData.collectionsSummary.transferAmount)}
                </span>
                <span className="text-[9px] text-slate-400">{reportData.collectionsSummary.transferCount} Adet Dekont</span>
              </div>
            </div>
          </div>

          {/* Sadece İcmal Özeti */}
          <div>
            <div className="flex gap-1 border-b border-slate-200 dark:border-slate-800 pb-1 text-xs">
              <span className="px-3 py-1.5 rounded-xl font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900">
                İcmal Özeti
              </span>
            </div>

            <div className="pt-2.5 space-y-2 text-xs">
              <div className="p-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                <h3 className="font-extrabold text-slate-900 dark:text-white mb-2">Günlük Yönetici İcmali</h3>
                <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-slate-500">Sipariş Toplam ({reportData.ordersSummary.count} Adet):</span>
                  <strong className="text-blue-600 dark:text-blue-400 font-mono">{formatCurrency(reportData.ordersSummary.totalNet)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-slate-500">Fiş Toplamı ({reportData.receiptsSummary?.count || 0} Adet):</span>
                  <strong className="text-amber-600 dark:text-amber-400 font-mono">{formatCurrency(reportData.receiptsSummary?.totalAmount || 0)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-slate-500">Fatura Toplamı ({reportData.invoicesSummary?.count || 0} Adet):</span>
                  <strong className="text-purple-600 dark:text-purple-400 font-mono">{formatCurrency(reportData.invoicesSummary?.totalAmount || 0)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-slate-500">Toplam Tahsilat Tutarı:</span>
                  <strong className="text-emerald-600 dark:text-emerald-400 font-mono">{formatCurrency(reportData.collectionsSummary.totalAmount)}</strong>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-500">Fiili Teslim Edilecek Nakit Kasa:</span>
                  <strong className="text-emerald-700 dark:text-emerald-300 font-mono text-sm">{formatCurrency(reportData.netCashBalance)}</strong>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Alt Aksiyon Butonları */}
        <div className="p-3.5 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            {/* WhatsApp ile Gönder */}
            <button
              onClick={handleWhatsAppShare}
              className="px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 flex items-center gap-1.5 shadow-sm transition active:scale-95"
              title="Merkeze WhatsApp ile Gönder"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>

            {/* Termal Fiş Yazdır */}
            <button
              onClick={handleThermalPrint}
              className="px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-slate-800 hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 flex items-center gap-1.5 shadow-sm transition active:scale-95"
              title="80mm / 58mm Termal Fiş Yazdır"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Termal Z Fişi</span>
            </button>

            {/* A4 Yazdır */}
            <button
              onClick={handleA4Print}
              className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-750 flex items-center gap-1.5 shadow-sm transition active:scale-95"
              title="A4 Yazdır"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">A4 Yazdır</span>
            </button>
          </div>

          <button
            onClick={closeDailyReportModal}
            className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 transition"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
};
