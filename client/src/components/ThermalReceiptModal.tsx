import React, { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import type { 
  Order, 
  CollectionRecord, 
  PrintSlipType, 
  ReturnRecord, 
  EndOfDayReport,
  VanLoadingRecord,
  VanAuditRecord
} from '../types';
import { amountToTurkishWords } from '../utils/numberToWords';
import { useApp } from '../context/AppContext';
import { apiService } from '../services/apiService';
import { 
  Printer, 
  X, 
  Building2, 
  QrCode,
  Receipt,
  RotateCcw,
  TrendingUp,
  Truck,
  ClipboardCheck,
  CheckCircle2,
  Loader2,
  FileText,
  Image as ImageIcon
} from 'lucide-react';
import {
  createReceiptPdfBlobSync,
  createReceiptPngBlobSync,
  type ReceiptExportPayload,
} from '../utils/receiptExport';

interface ThermalReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  slipType: PrintSlipType;
  orderData?: Order | null;
  collectionData?: CollectionRecord | null;
  returnData?: ReturnRecord | null;
  endOfDayData?: EndOfDayReport | null;
  vanLoadingData?: VanLoadingRecord | null;
  vanAuditData?: VanAuditRecord | null;
  customerPreviousBalance?: number;
}

export const ThermalReceiptModal: React.FC<ThermalReceiptModalProps> = ({
  isOpen,
  onClose,
  slipType,
  orderData,
  collectionData,
  returnData,
  endOfDayData,
  vanLoadingData,
  vanAuditData,
  customerPreviousBalance = 0,
}) => {
  const { companyIssuer, serverConfig, currentUser, salesRep, selectedCustomer } = useApp();
  const [paperWidth, setPaperWidth] = useState<'58mm' | '80mm'>('80mm');
  const [copiedAlert, setCopiedAlert] = useState<string | null>(null);
  const [isPrinting, setIsPrinting] = useState<boolean>(false);
  const [isSharingImage, setIsSharingImage] = useState<boolean>(false);
  const [isSharingPdf, setIsSharingPdf] = useState<boolean>(false);
  const [printStatusMsg, setPrintStatusMsg] = useState<{ type: 'success' | 'info'; text: string } | null>(null);

  const matchedDbCustomer = useLiveQuery(
    async () => {
      if (!orderData?.customerId && !orderData?.customerCode) return null;
      if (orderData.customerId) {
        const byId = await db.customers.get(orderData.customerId);
        if (byId) return byId;
      }
      if (orderData.customerCode) {
        const byCode = await db.customers.where('code').equals(orderData.customerCode).first();
        if (byCode) return byCode;
      }
      return null;
    },
    [orderData?.customerId, orderData?.customerCode]
  );

  if (!isOpen) return null;

  // Sipariş kalemlerini ERP12 KDV Dahil katalog fiyatı kuralına göre normalize et (eski kayıtlar dahil birebir tutarlılık)
  const normalizedOrderCalc = (() => {
    if (slipType !== 'order' || !orderData) {
      return {
        items: [] as Array<{ item: Order['items'][number]; lineInclVat: number }>,
        subtotalExclVat: 0,
        discountRate: 0,
        discountAmountExclVat: 0,
        vatAmount: 0,
        grandTotalInclVat: 0,
      };
    }

    let rawSubtotalExcl = 0;
    let rawDiscExcl = 0;
    let rawGrandIncl = 0;
    let detectedDiscRate = 0;

    const items = orderData.items.map((it) => {
      if (it.isGift) {
        return { item: it, lineInclVat: 0 };
      }
      const qty = Number(it.quantity || 1);
      const unitPrice = Number(it.unitPrice || 0);
      const vatRate = Number(it.vatRate ?? 20);
      const vatMult = 1 + vatRate / 100;
      const rawDisc = Number(it.discountPercent || 0);
      const safeDisc = rawDisc > 0 && rawDisc < 100 ? rawDisc : 0;
      if (safeDisc > 0 && detectedDiscRate === 0) {
        detectedDiscRate = safeDisc;
      }

      const grossIncl = unitPrice * qty;
      const netIncl = Number((grossIncl * (1 - safeDisc / 100)).toFixed(2));
      const grossExcl = grossIncl / vatMult;
      const discExcl = grossExcl * (safeDisc / 100);

      rawSubtotalExcl += grossExcl;
      rawDiscExcl += discExcl;
      rawGrandIncl += netIncl;

      return { item: it, lineInclVat: netIncl };
    });

    const campDisc = Number(orderData.campaignDiscount || 0);
    const subtotalExclVat = Number(rawSubtotalExcl.toFixed(2));
    const discountAmountExclVat = Number(rawDiscExcl.toFixed(2));
    const grandTotalInclVat = Math.max(0, Number((rawGrandIncl - campDisc).toFixed(2)));
    const vatAmount = Math.max(
      0,
      Number((grandTotalInclVat - (subtotalExclVat - discountAmountExclVat - campDisc)).toFixed(2))
    );
    const discountRate =
      detectedDiscRate > 0
        ? detectedDiscRate
        : discountAmountExclVat > 0 && subtotalExclVat > 0
        ? Math.round((discountAmountExclVat / subtotalExclVat) * 100 * 100) / 100
        : 0;

    return {
      items,
      subtotalExclVat,
      discountRate,
      discountAmountExclVat,
      vatAmount,
      grandTotalInclVat,
    };
  })();

  const orderSubtotal = normalizedOrderCalc.subtotalExclVat;
  const orderDiscountRate = normalizedOrderCalc.discountRate;
  const orderDiscountAmount = normalizedOrderCalc.discountAmountExclVat;
  const orderEffectiveVat = normalizedOrderCalc.vatAmount;
  const orderEffectiveGrandTotal = normalizedOrderCalc.grandTotalInclVat;

  const isInvoiceSlip = slipType === 'order' && orderData?.documentType === 'invoice';

  const fallbackCustomer =
    selectedCustomer &&
    (selectedCustomer.id === orderData?.customerId ||
      (selectedCustomer.code && selectedCustomer.code === orderData?.customerCode))
      ? selectedCustomer
      : matchedDbCustomer;

  const resolvedCustomerName = (
    orderData?.customerName ||
    fallbackCustomer?.name ||
    'PERAKENDE SATIŞ'
  ).trim();
  const resolvedCustomerCode = (orderData?.customerCode || fallbackCustomer?.code || '').trim();
  const resolvedCustomerTaxOffice = (
    orderData?.customerTaxOffice ||
    fallbackCustomer?.taxOffice ||
    ''
  ).trim();
  const resolvedCustomerTaxNumber = (
    orderData?.customerTaxNumber ||
    fallbackCustomer?.taxNumber ||
    ''
  ).trim();
  const resolvedCustomerAddress = (
    orderData?.customerAddress ||
    [
      fallbackCustomer?.address,
      [fallbackCustomer?.district, fallbackCustomer?.city].filter(Boolean).join(' / '),
    ]
      .filter(Boolean)
      .join(' • ') ||
    ''
  ).trim();

  const fmtTrNum = (v: number) =>
    v.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const issuerMainTitle = (companyIssuer.brandName || companyIssuer.legalName || 'MERKEZ FİRMA').trim();
  const rawLegalName = (companyIssuer.legalName || '').trim();
  let issuerSubTitle = '';
  if (rawLegalName && rawLegalName.toLocaleUpperCase('tr-TR') !== issuerMainTitle.toLocaleUpperCase('tr-TR')) {
    const dashPrefix = `${issuerMainTitle} - `;
    if (rawLegalName.toLocaleUpperCase('tr-TR').startsWith(dashPrefix.toLocaleUpperCase('tr-TR'))) {
      issuerSubTitle = rawLegalName.slice(dashPrefix.length).trim();
    } else {
      issuerSubTitle = rawLegalName;
    }
  }
  const issuerLocation = [companyIssuer.district, companyIssuer.city].filter(Boolean).join(' / ');
  const issuerAddressLine = [companyIssuer.address, issuerLocation].filter(Boolean).join(' • ');
  const issuerPhoneLine = companyIssuer.phone ? `Tel: ${companyIssuer.phone}` : '';
  const issuerTaxLine = [
    companyIssuer.taxOffice ? `V.D.: ${companyIssuer.taxOffice}` : '',
    companyIssuer.taxNumber ? `V.N.: ${companyIssuer.taxNumber}` : '',
  ]
    .filter(Boolean)
    .join(' • ');

  const invoiceCityCountryLine = [companyIssuer.district, companyIssuer.city, 'Türkiye']
    .filter(Boolean)
    .join(' / ');
  const invoiceIssuerTaxLine = [
    companyIssuer.taxOffice ? `${companyIssuer.taxOffice} Vergi Dairesi` : '',
    companyIssuer.taxNumber ? `VKN: ${companyIssuer.taxNumber}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const nowFormatted = new Date().toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const orderDateTimeFormatted = (() => {
    if (!orderData?.orderDate) return nowFormatted;
    const dt = new Date(orderData.orderDate);
    if (isNaN(dt.getTime())) return nowFormatted;
    return dt.toLocaleString('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  })();

  const orderRepLabel =
    orderData?.salesRepName?.trim() ||
    (orderData?.salesRepCode && orderData.salesRepCode !== '0'
      ? currentUser?.code === orderData.salesRepCode && currentUser?.name
        ? `${currentUser.name} (${orderData.salesRepCode})`
        : orderData.salesRepCode
      : currentUser?.name || salesRep.name || '-');

  const invoiceVatBreakdownRows = (() => {
    if (!isInvoiceSlip || !orderData) return [];
    const byRate = new Map<number, number>();
    let rawInclSum = 0;
    for (const { item: it, lineInclVat } of normalizedOrderCalc.items) {
      if (it.isGift) continue;
      const rate = Number(it.vatRate ?? 20);
      byRate.set(rate, (byRate.get(rate) || 0) + lineInclVat);
      rawInclSum += lineInclVat;
    }
    const scale =
      rawInclSum > 0 && Math.abs(rawInclSum - orderEffectiveGrandTotal) > 0.009
        ? orderEffectiveGrandTotal / rawInclSum
        : 1;
    const sortedRates = Array.from(byRate.keys()).sort((a, b) => a - b);
    const rows = sortedRates.map((rate) => {
      const incl = Number(((byRate.get(rate) || 0) * scale).toFixed(2));
      const excl = incl / (1 + rate / 100);
      const vat = Number(Math.max(0, incl - excl).toFixed(2));
      return { rate, vat, incl };
    });
    if (rows.length > 0) {
      const vatDiff = Number(
        (orderEffectiveVat - rows.reduce((s, r) => s + r.vat, 0)).toFixed(2)
      );
      if (Math.abs(vatDiff) >= 0.01 && Math.abs(vatDiff) <= 0.05) {
        rows[rows.length - 1].vat = Number((rows[rows.length - 1].vat + vatDiff).toFixed(2));
      }
    }
    return rows;
  })();

  const paymentLabels: Record<string, string> = {
    nakit: 'NAKİT TAHSİLAT',
    kredi_karti: 'KREDİ KARTI / POS',
    havale: 'BANKA HAVALE / EFT',
    cek: 'MÜŞTERİ ÇEKİ',
  };

  const documentBoxTitle =
    slipType === 'order' ? (
      orderData?.documentType === 'invoice' ? 'SATIŞ FATURASI' :
      orderData?.documentType === 'receipt' ? 'SATIŞ FİŞİ' :
      orderData?.saleType === 'hot' ? 'SICAK SATIŞ TESLİM FİŞİ' : 'SİPARİŞ BİLGİ FİŞİ'
    ) :
    slipType === 'collection' ? 'TAHSİLAT MAKBUZU' :
    slipType === 'return' ? 'SAHA İADE / DEĞİŞİM FİŞİ' :
    slipType === 'van_loading' ? 'ARAÇ MAL YÜKLEME TRANSFER FİŞİ' :
    slipType === 'van_audit' ? 'ARAÇ GÜN SONU SAYIM TUTANAĞI' :
    'GÜN SONU Z RAPORU';

  const footerPrimaryText =
    slipType === 'order' ? (
      orderData?.documentType === 'invoice' ? 'SATIŞ FATURASI BİLGİ BELGESİDİR' :
      orderData?.documentType === 'receipt' ? 'SATIŞ FİŞİ BİLGİ BELGESİDİR' :
      orderData?.saleType === 'hot' ? 'SICAK SATIŞ TESLİM FİŞİDİR' : 'BİLGİ FİŞİDİR - MALİ DEĞERİ YOKTUR'
    ) :
    slipType === 'collection' ? 'TAHSİLAT BİLGİ MAKBUZUDUR' :
    slipType === 'return' ? 'SAHA İADE VE DEĞİŞİM BELGESİDİR' :
    slipType === 'van_loading' ? 'ARAÇ DEPO TRANSFER FİŞİDİR' :
    slipType === 'van_audit' ? 'GÜN SONU ARAÇ SAYIM MUTABAKATIDIR' :
    'PLASİYER GÜN SONU KASASI Z RAPORUDUR';

  const signaturesConfig = {
    leftTitle:
      slipType === 'end_of_day' ? 'Raporu Düzenleyen' :
      slipType === 'van_loading' ? 'Depo Yetkilisi' :
      slipType === 'van_audit' ? 'Sayımı Yapan Plasiyer' :
      'Teslim Eden',
    leftSubtitle:
      slipType === 'end_of_day' ? 'Plasiyer' :
      slipType === 'van_loading' ? 'Merkez Depo' :
      slipType === 'van_audit' ? 'Plasiyer Kaşe/İmza' :
      'Müşteri Kaşe/İmza',
    rightTitle:
      slipType === 'end_of_day' ? 'Onaylayan Kasa' :
      slipType === 'van_loading' ? 'Teslim Alan Plasiyer' :
      slipType === 'van_audit' ? 'Merkez Muhasebe/Denetçi' :
      'Teslim Alan',
    rightSubtitle:
      slipType === 'end_of_day' ? 'Merkez Muhasebe' :
      slipType === 'van_loading' ? 'Araç Sorumlusu' :
      slipType === 'van_audit' ? 'Onay Kaşe/İmza' :
      'Plasiyer İmza',
  };

  // 1 numaralı termal yazıcı ve PDF/PNG paylaşımı için yapılandırılmış belge verisi oluşturma
  const buildThermalPrintPayload = (): ReceiptExportPayload => {
    const metaRows: Array<{ label: string; value: string; boxed?: boolean }> = [];
    let table: {
      columns: Array<{ header: string; align: 'left' | 'center' | 'right'; widthRatio: number }>;
      rows: Array<{ cells: string[]; subText?: string }>;
    } | undefined;
    let sections: Array<{
      title: string;
      rows: Array<{ label: string; value: string; bold?: boolean }>;
    }> | undefined;
    const totals: Array<{ label: string; value: string; isGrandTotal?: boolean; isBoxedNote?: boolean }> = [];
    const campaigns: string[] = [];

    const fmtMoney = (v: number) =>
      `${v.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`;
    const fmtTl = (v: number) => `${fmtTrNum(v)} TL`;

    if (isInvoiceSlip && orderData) {
      const resolvedDocRef = orderData.erp12DocNo || orderData.invoiceNo || orderData.tempId || '-';
      metaRows.push({ label: 'Tarih/Saat', value: orderDateTimeFormatted });
      metaRows.push({ label: 'Satış No', value: orderData.tempId || '-' });
      metaRows.push({ label: 'Belge No', value: resolvedDocRef });
      metaRows.push({ label: 'Müşteri', value: resolvedCustomerName });
      if (resolvedCustomerCode) {
        metaRows.push({ label: 'Cari Kodu', value: resolvedCustomerCode });
      }
      if (resolvedCustomerTaxOffice) {
        metaRows.push({ label: 'Müşteri V.D.', value: resolvedCustomerTaxOffice });
      }
      metaRows.push({
        label: 'Müşteri VKN/TCKN',
        value: resolvedCustomerTaxNumber || '11111111111',
      });
      if (resolvedCustomerAddress) {
        metaRows.push({ label: 'Müşteri Adres', value: resolvedCustomerAddress });
      }
      if (orderRepLabel && orderRepLabel !== '-') {
        metaRows.push({ label: 'Plasiyer', value: orderRepLabel });
      }

      const invoiceItems = normalizedOrderCalc.items.map(({ item: it, lineInclVat }) => {
        const unitLabel = (it.unit || 'Adet').trim();
        const rawDisc = Number(it.discountPercent || 0);
        const safeDisc = rawDisc > 0 && rawDisc < 100 ? rawDisc : 0;
        const unitPriceVal = it.isGift ? it.originalUnitPrice || it.unitPrice : it.unitPrice;
        let topLine = `${it.quantity} ${unitLabel} x ${fmtTrNum(unitPriceVal)} TL/${unitLabel}`;
        if (it.isGift) {
          topLine += ' (BEDELSİZ HEDİYE)';
        } else if (safeDisc > 0) {
          topLine += ` (İsk: %${safeDisc.toLocaleString('tr-TR', { maximumFractionDigits: 2 })})`;
        }
        return {
          topLine,
          name: it.productName,
          vatText: `%${Number(it.vatRate ?? 20)}`,
          totalText: it.isGift ? '0,00' : fmtTrNum(lineInclVat),
        };
      });

      const totalDiscountCombined = Number(
        (orderDiscountAmount + Number(orderData.campaignDiscount || 0)).toFixed(2)
      );
      if (totalDiscountCombined > 0) {
        totals.push({ label: 'ARA TOPLAM', value: fmtTl(orderSubtotal) });
        totals.push({ label: 'TOPLAM İSKONTO', value: `-${fmtTl(totalDiscountCombined)}` });
      }
      totals.push({ label: 'TOPLAM KDV', value: fmtTl(orderEffectiveVat) });
      totals.push({
        label: 'TOPLAM',
        value: fmtTl(orderEffectiveGrandTotal),
        isGrandTotal: true,
      });

      return {
        printerName: '1',
        paperWidth,
        layoutType: 'invoice',
        issuer: {
          mainTitle: issuerMainTitle,
          subTitle: issuerSubTitle || undefined,
          addressLine: companyIssuer.address || undefined,
          cityCountryLine: invoiceCityCountryLine || undefined,
          taxLine: invoiceIssuerTaxLine || undefined,
        },
        documentTitle: 'E-ARŞİV FATURA',
        invoiceHeader: {
          title: 'E-ARŞİV FATURA',
          subtitle: "GMU-507 Tebliği'ne uygundur.",
        },
        metaRows,
        invoiceItems,
        totals,
        vatBreakdown: invoiceVatBreakdownRows.map((vr) => ({
          rateText: `%${vr.rate}`,
          vatText: fmtTrNum(vr.vat),
          totalText: fmtTl(vr.incl),
        })),
        paymentLine: {
          label: resolvedCustomerCode ? 'Açık Hesap (Cari)' : 'Nakit',
          value: fmtTl(orderEffectiveGrandTotal),
        },
        docRefCode: resolvedDocRef,
        bottomBrandText: 'POLATLAR YAZILIM',
        signatures: signaturesConfig,
        footer: {
          primaryText: '',
          secondaryText: '',
          softwareText: 'POLATLAR YAZILIM',
        },
      };
    }

    if (slipType === 'order' && orderData) {
      metaRows.push({ label: 'FİŞ NO:', value: orderData.tempId || '-' });
      if (orderData.erp12DocNo) {
        metaRows.push({ label: 'ERP NO:', value: orderData.erp12DocNo });
      }
      if (orderData.saleType === 'hot') {
        metaRows.push({
          label: 'SATIŞ ŞEKLİ:',
          value: `ARAÇTAN TESLİM (${orderData.vanPlate || 'ARAÇ'})`,
          boxed: true,
        });
      }
      metaRows.push({ label: 'TARİH/SAAT:', value: orderDateTimeFormatted });
      metaRows.push({ label: 'MÜŞTERİ:', value: resolvedCustomerName || '-' });
      metaRows.push({ label: 'CARİ KOD:', value: resolvedCustomerCode || '-' });
      metaRows.push({
        label: 'İSKONTO ORANI:',
        value: `%${orderDiscountRate.toLocaleString('tr-TR', { maximumFractionDigits: 2 })}`,
      });
      metaRows.push({ label: 'PLASİYER:', value: orderRepLabel });

      table = {
        columns: [
          { header: 'ÜRÜN ADI', align: 'left', widthRatio: 0.46 },
          { header: 'MİKTAR', align: 'center', widthRatio: 0.14 },
          { header: 'FİYAT', align: 'right', widthRatio: 0.19 },
          { header: 'TUTAR', align: 'right', widthRatio: 0.21 },
        ],
        rows: normalizedOrderCalc.items.map(({ item: it, lineInclVat }) => ({
          cells: [
            it.productName,
            String(it.quantity),
            it.isGift
              ? (it.originalUnitPrice || it.unitPrice).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
              : it.unitPrice.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
            it.isGift
              ? '0,00'
              : lineInclVat.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          ],
          subText: it.isGift ? `BEDELSİZ HEDİYE (${it.campaignTitle || 'Promosyon'})` : undefined,
        })),
      };

      totals.push({ label: 'Ara Toplam:', value: fmtMoney(orderSubtotal) });
      totals.push({
        label: 'İskonto Oranı:',
        value: `%${orderDiscountRate.toLocaleString('tr-TR', { maximumFractionDigits: 2 })}`,
      });
      totals.push({
        label: 'İskonto Tutarı:',
        value: `${orderDiscountAmount > 0 ? '-' : ''}${fmtMoney(orderDiscountAmount)}`,
      });
      if (orderData.campaignDiscount && orderData.campaignDiscount > 0) {
        totals.push({
          label: 'Kampanya İndirimi:',
          value: `-${fmtMoney(orderData.campaignDiscount)}`,
        });
      }
      totals.push({ label: 'KDV Tutarı:', value: fmtMoney(orderEffectiveVat) });
      totals.push({
        label: 'GENEL TOPLAM:',
        value: fmtMoney(orderEffectiveGrandTotal),
        isGrandTotal: true,
      });

      if (orderData.totalCampaignSavings && orderData.totalCampaignSavings > 0) {
        totals.push({
          label: 'TOPLAM KAMPANYA KAZANCINIZ:',
          value: fmtMoney(orderData.totalCampaignSavings),
          isBoxedNote: true,
        });
      }
      if (orderData.appliedCampaigns && orderData.appliedCampaigns.length > 0) {
        orderData.appliedCampaigns.forEach((c) => {
          campaigns.push(`* ${c.campaignTitle}`);
        });
      }
    } else if (slipType === 'collection' && collectionData) {
      metaRows.push({ label: 'MAKBUZ NO:', value: collectionData.receiptNo || '-' });
      metaRows.push({ label: 'TARİH/SAAT:', value: nowFormatted });
      metaRows.push({ label: 'MÜŞTERİ:', value: collectionData.customerName || '-' });
      metaRows.push({ label: 'CARİ KOD:', value: collectionData.customerCode || '-' });
      metaRows.push({
        label: 'TAHSİLAT TÜRÜ:',
        value: paymentLabels[collectionData.paymentMethod] || collectionData.paymentMethod,
      });
      if (collectionData.paymentMethod === 'cek') {
        metaRows.push({ label: 'ÇEK NO:', value: collectionData.checkNo || '-' });
        metaRows.push({ label: 'BANKA:', value: collectionData.checkBank || '-' });
        metaRows.push({ label: 'VADE:', value: collectionData.checkDueDate || '-' });
      }

      totals.push({
        label: 'TAHSİLAT TUTARI:',
        value: fmtMoney(collectionData.amount),
        isGrandTotal: true,
      });
      totals.push({
        label: '',
        value: amountToTurkishWords(collectionData.amount),
        isBoxedNote: true,
      });
      totals.push({ label: 'Önceki Bakiye:', value: fmtMoney(customerPreviousBalance) });
      totals.push({ label: 'Tahsil Edilen:', value: `-${fmtMoney(collectionData.amount)}` });
      totals.push({
        label: 'Kalan Cari Bakiye:',
        value: fmtMoney(Math.max(0, customerPreviousBalance - collectionData.amount)),
      });
    } else if (slipType === 'return' && returnData) {
      metaRows.push({ label: 'İADE NO:', value: returnData.receiptNo || '-' });
      metaRows.push({ label: 'TARİH/SAAT:', value: nowFormatted });
      metaRows.push({ label: 'MÜŞTERİ:', value: returnData.customerName || '-' });
      metaRows.push({ label: 'CARİ KOD:', value: returnData.customerCode || '-' });
      metaRows.push({ label: 'PLASİYER:', value: returnData.salesRepCode || '-' });

      table = {
        columns: [
          { header: 'İADE EDİLEN ÜRÜN', align: 'left', widthRatio: 0.54 },
          { header: 'MİKTAR', align: 'center', widthRatio: 0.20 },
          { header: 'TUTAR', align: 'right', widthRatio: 0.26 },
        ],
        rows: returnData.items.map((it) => ({
          cells: [
            it.productName,
            `${it.quantity} ${it.unit}`,
            fmtMoney(it.totalAmount),
          ],
          subText: it.reason ? `[${it.reason}]` : undefined,
        })),
      };

      totals.push({
        label: 'TOPLAM İADE TUTARI:',
        value: fmtMoney(returnData.grandTotal),
        isGrandTotal: true,
      });
      totals.push({
        label: '',
        value: amountToTurkishWords(returnData.grandTotal),
        isBoxedNote: true,
      });
      totals.push({ label: 'Önceki Cari Borç:', value: fmtMoney(customerPreviousBalance) });
      totals.push({ label: 'İade Düşümü:', value: `-${fmtMoney(returnData.grandTotal)}` });
      totals.push({
        label: 'Güncellenen Cari Borç:',
        value: fmtMoney(Math.max(0, customerPreviousBalance - returnData.grandTotal)),
      });
    } else if (slipType === 'van_loading' && vanLoadingData) {
      metaRows.push({ label: 'TRANSFER NO:', value: vanLoadingData.docNo || '-' });
      metaRows.push({ label: 'TARİH/SAAT:', value: nowFormatted });
      metaRows.push({ label: 'ARAÇ PLAKASI:', value: vanLoadingData.vanPlate || '-' });
      metaRows.push({ label: 'ÇIKIŞ DEPOSU:', value: vanLoadingData.sourceWarehouse || '-' });
      metaRows.push({ label: 'HEDEF DEPO:', value: vanLoadingData.targetVanWarehouse || '-' });
      metaRows.push({ label: 'PLASİYER:', value: vanLoadingData.salesRepCode || '-' });

      table = {
        columns: [
          { header: 'YÜKLENEN ÜRÜN', align: 'left', widthRatio: 0.58 },
          { header: 'BİRİM', align: 'center', widthRatio: 0.20 },
          { header: 'MİKTAR', align: 'right', widthRatio: 0.22 },
        ],
        rows: vanLoadingData.items.map((it) => ({
          cells: [it.productName, it.unit, String(it.quantity)],
        })),
      };

      totals.push({ label: 'Yüklenen Çeşit:', value: `${vanLoadingData.items.length} Kalem` });
      totals.push({
        label: 'TOPLAM YÜKLENEN ADET:',
        value: `${vanLoadingData.totalQuantity} Adet`,
        isGrandTotal: true,
      });
    } else if (slipType === 'van_audit' && vanAuditData) {
      metaRows.push({ label: 'TUTANAK NO:', value: vanAuditData.docNo || '-' });
      metaRows.push({ label: 'TARİH/SAAT:', value: nowFormatted });
      metaRows.push({ label: 'ARAÇ PLAKASI:', value: vanAuditData.vanPlate || '-' });
      metaRows.push({ label: 'PLASİYER:', value: vanAuditData.salesRepCode || '-' });
      metaRows.push({ label: 'SAYILAN ÇEŞİT:', value: `${vanAuditData.items.length} Kalem` });

      table = {
        columns: [
          { header: 'ÜRÜN ADI', align: 'left', widthRatio: 0.46 },
          { header: 'TEORİK', align: 'center', widthRatio: 0.18 },
          { header: 'SAYILAN', align: 'center', widthRatio: 0.18 },
          { header: 'FARK', align: 'right', widthRatio: 0.18 },
        ],
        rows: vanAuditData.items.map((it) => ({
          cells: [
            it.productName,
            String(it.theoreticalStock),
            String(it.countedStock),
            it.difference > 0 ? `+${it.difference}` : String(it.difference),
          ],
        })),
      };

      totals.push({ label: 'Teorik Araç Stoğu:', value: `${vanAuditData.totalTheoretical} Adet` });
      totals.push({ label: 'Fiili Sayılan Stok:', value: `${vanAuditData.totalCounted} Adet` });
      totals.push({
        label: 'NET SAYIM FARKI:',
        value: `${vanAuditData.totalDifference > 0 ? `+${vanAuditData.totalDifference}` : vanAuditData.totalDifference} Adet`,
        isGrandTotal: true,
      });
      totals.push({ label: 'FARK TUTARI:', value: fmtMoney(vanAuditData.totalDifferenceAmount) });
    } else if (slipType === 'end_of_day' && endOfDayData) {
      metaRows.push({ label: 'RAPOR TARİHİ:', value: endOfDayData.date || '-' });
      metaRows.push({
        label: 'PLASİYER:',
        value: `${endOfDayData.salesRepName} (${endOfDayData.salesRepCode})`,
      });
      metaRows.push({ label: 'BASIM SAATİ:', value: nowFormatted });

      sections = [
        {
          title: '1. SİPARİŞ PERFORMANSI',
          rows: [
            { label: 'Sipariş Sayısı:', value: `${endOfDayData.ordersSummary.count} Adet` },
            { label: 'Net Sipariş Cirosu:', value: fmtMoney(endOfDayData.ordersSummary.totalNet) },
          ],
        },
        {
          title: '2. TAHSİLAT DAĞILIMI',
          rows: [
            {
              label: 'Nakit Tahsilat:',
              value: `${fmtMoney(endOfDayData.collectionsSummary.cashAmount)} (${endOfDayData.collectionsSummary.cashCount} Adet)`,
            },
            {
              label: 'Kredi Kartı / POS:',
              value: `${fmtMoney(endOfDayData.collectionsSummary.posAmount)} (${endOfDayData.collectionsSummary.posCount} Adet)`,
            },
            {
              label: 'Müşteri Çeki:',
              value: `${fmtMoney(endOfDayData.collectionsSummary.checkAmount)} (${endOfDayData.collectionsSummary.checkCount} Adet)`,
            },
            {
              label: 'Toplam Tahsilat:',
              value: fmtMoney(endOfDayData.collectionsSummary.totalAmount),
            },
          ],
        },
        {
          title: '3. RUT & ZİYARETLER',
          rows: [
            {
              label: 'Ziyaret / Planlanan:',
              value: `${endOfDayData.visitsSummary.completed} / ${endOfDayData.visitsSummary.totalPlanned} (%${endOfDayData.visitsSummary.successRate})`,
            },
            {
              label: 'Sipariş Alınan Müşteri:',
              value: `${endOfDayData.visitsSummary.withOrder} Cari`,
            },
          ],
        },
      ];

      totals.push({
        label: 'FİİLİ NAKİT KASA:',
        value: fmtMoney(endOfDayData.netCashBalance),
        isGrandTotal: true,
      });
    }

    return {
      printerName: '1',
      paperWidth,
      issuer: {
        mainTitle: issuerMainTitle,
        subTitle: issuerSubTitle || undefined,
        addressLine: issuerAddressLine || (!issuerPhoneLine && !issuerTaxLine ? 'Saha Dağıtım & Mobil B2B Sistemi' : undefined),
        phoneLine: issuerPhoneLine || undefined,
        taxLine: issuerTaxLine || undefined,
      },
      documentTitle: documentBoxTitle,
      metaRows,
      table,
      sections,
      totals,
      campaigns: campaigns.length > 0 ? campaigns : undefined,
      signatures: signaturesConfig,
      footer: {
        primaryText: footerPrimaryText,
        secondaryText: 'Fatura ve resmi sevk irsaliyesi yerine geçmez.',
        softwareText: 'Polatlar Yazılım',
      },
    };
  };

  // Yedek tarayıcı yazdırma (kesintisiz gizli iframe ile tam boy ve koyu siyah baskı)
  const printViaUnclippedIframe = () => {
    const printElement = document.getElementById('thermal-print-area');
    if (!printElement) {
      window.print();
      return;
    }

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) {
      document.body.removeChild(iframe);
      window.print();
      return;
    }

    const styleTags = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))
      .map((el) => el.outerHTML)
      .join('\n');

    const targetWidthMm = paperWidth === '58mm' ? '58mm' : '72mm';

    doc.open();
    doc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Sipariş Bilgi Fişi</title>
          ${styleTags}
          <style>
            @page {
              size: ${paperWidth === '58mm' ? '58mm auto' : '80mm auto'};
              margin: 0mm;
            }
            html, body {
              margin: 0 !important;
              padding: 0 !important;
              width: ${targetWidthMm} !important;
              height: auto !important;
              max-height: none !important;
              overflow: visible !important;
              background: #ffffff !important;
              color: #000000 !important;
              font-family: Arial, Helvetica, Tahoma, sans-serif !important;
              font-weight: 700 !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            #thermal-print-wrapper, #thermal-print-wrapper * {
              color: #000000 !important;
              border-color: #000000 !important;
              font-weight: 700 !important;
              text-shadow: none !important;
              opacity: 1 !important;
              visibility: visible !important;
            }
            #thermal-print-wrapper {
              width: 100% !important;
              padding: 2mm !important;
              box-sizing: border-box !important;
            }
          </style>
        </head>
        <body>
          <div id="thermal-print-wrapper">${printElement.innerHTML}</div>
        </body>
      </html>
    `);
    doc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        setTimeout(() => {
          if (iframe.parentNode) {
            iframe.parentNode.removeChild(iframe);
          }
        }, 2000);
      }
    }, 350);
  };

  const handlePrint = async () => {
    if (isPrinting) return;
    setIsPrinting(true);
    setPrintStatusMsg(null);

    try {
      const payload = buildThermalPrintPayload();
      const result = await apiService.printThermalReceipt(serverConfig, payload);

      if (result.success) {
        setPrintStatusMsg({
          type: 'success',
          text: `Fiş doğrudan "${result.printerName || '1'}" numaralı termal yazıcıya gönderildi!`,
        });
        setTimeout(() => setPrintStatusMsg(null), 4500);
        return;
      }

      // Yerel/tünel yazıcı servisine erişilemezse kesintisiz iframe ile yazdır
      setPrintStatusMsg({
        type: 'info',
        text: '1 numaralı yazıcı servisine ulaşılamadı, tarayıcı yazdırma ekranı açılıyor...',
      });
      printViaUnclippedIframe();
    } catch {
      printViaUnclippedIframe();
    } finally {
      setIsPrinting(false);
    }
  };

  const getReceiptBaseFileName = (): string => {
    const rawDoc =
      (slipType === 'order' && (orderData?.erp12DocNo || orderData?.tempId)) ||
      (slipType === 'collection' && (collectionData?.receiptNo || collectionData?.tempId)) ||
      (slipType === 'return' && (returnData?.receiptNo || returnData?.tempId)) ||
      (slipType === 'van_loading' && vanLoadingData?.docNo) ||
      (slipType === 'van_audit' && vanAuditData?.docNo) ||
      (slipType === 'end_of_day' && endOfDayData?.date) ||
      new Date().toISOString().slice(0, 10);
    const cleanDoc = String(rawDoc).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
    return isInvoiceSlip ? `Fatura-${cleanDoc}` : `Fis-${cleanDoc}`;
  };

  const triggerBrowserFileDownload = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  // 1. WhatsApp Görsel Gönder (Banka Dekont Paylaşımı Mimarisi: Bellekte Senkron PNG Dosyası Üretip Doğrudan İşletim Sistemi Paylaş Menüsünü Aç)
  const handleShareReceiptImage = async () => {
    if (isSharingImage || isSharingPdf) return;
    setIsSharingImage(true);
    setCopiedAlert(null);

    try {
      const payload = buildThermalPrintPayload();
      // Kullanıcı tıklama yetkisini (User Gesture) kaybetmemek için %100 SENKRON olarak dosyayı oluştur
      const pngBlob = createReceiptPngBlobSync(payload);
      const fileName = `${getReceiptBaseFileName()}.png`;
      const pngFile = new File([pngBlob], fileName, {
        type: 'image/png',
        lastModified: Date.now(),
      });

      // 1) Hem Mobil (Android / iOS) hem Masaüstü PWA (Windows 10/11) üzerinde işletim sisteminin yerel Dosya Paylaşım (Share Sheet) ekranını doğrudan gerçek PNG dosyasıyla aç
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [pngFile] })
      ) {
        try {
          await navigator.share({
            files: [pngFile],
            title: fileName,
          });
          setCopiedAlert('✅ Fiş görseli (PNG) doğrudan paylaşıldı!');
          setTimeout(() => setCopiedAlert(null), 4000);
          return;
        } catch (shareErr: any) {
          if (shareErr?.name === 'AbortError') {
            return;
          }
        }
      }

      // 2) Tarayıcı doğrudan dosya paylaşım penceresini desteklemiyorsa panoya (Clipboard) gerçek resim olarak kopyala
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof window !== 'undefined' &&
        'ClipboardItem' in window
      ) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
          setCopiedAlert(
            '✅ Fiş resmi (PNG) panoya kopyalandı! WhatsApp sohbetinde Ctrl+V (Yapıştır) tuşuna basarak resmi doğrudan gönderebilirsiniz.'
          );
          setTimeout(() => setCopiedAlert(null), 6000);
          return;
        } catch {
          // ignore
        }
      }

      triggerBrowserFileDownload(pngBlob, fileName);
      setCopiedAlert(`✅ "${fileName}" görsel dosyası hazırlandı!`);
      setTimeout(() => setCopiedAlert(null), 5000);
    } catch (err: any) {
      setCopiedAlert(err?.message || 'Fiş görseli oluşturulurken hata oluştu.');
      setTimeout(() => setCopiedAlert(null), 4000);
    } finally {
      setIsSharingImage(false);
    }
  };

  // 2. PDF Paylaş (Banka Dekont Paylaşımı Mimarisi: Bellekte Senkron .PDF Dosyası Üretip Hiç İndirmeden Doğrudan Paylaş Menüsünü Aç)
  const handleShareReceiptPdf = async () => {
    if (isSharingPdf || isSharingImage) return;
    setIsSharingPdf(true);
    setCopiedAlert(null);

    try {
      const payload = buildThermalPrintPayload();
      // Kullanıcı tıklama yetkisini (User Gesture) kaybetmemek için %100 SENKRON olarak bellekte gerçek PDF 1.4 dosyasını oluştur
      const pdfBlob = createReceiptPdfBlobSync(payload);
      const fileName = `${getReceiptBaseFileName()}.pdf`;
      const pdfFile = new File([pdfBlob], fileName, {
        type: 'application/pdf',
        lastModified: Date.now(),
      });

      // 1) Banka uygulamalarıyla birebir aynı yöntem: Hem Mobil (Android / iOS) hem Windows üzerinde işletim sisteminin Paylaş (Share Sheet) ekranını doğrudan gerçek .PDF dosyasıyla aç
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [pdfFile] })
      ) {
        try {
          await navigator.share({
            files: [pdfFile],
            title: fileName,
          });
          setCopiedAlert('✅ PDF fiş belgesi doğrudan paylaşıldı!');
          setTimeout(() => setCopiedAlert(null), 4000);
          return;
        } catch (shareErr: any) {
          if (shareErr?.name === 'AbortError') {
            return;
          }
        }
      }

      // 2) Eğer masaüstü tarayıcıda sistem paylaşım menüsü kapalıysa PDF'i yeni sekmede yerleşik PDF görüntüleyicide aç
      const pdfUrl = URL.createObjectURL(pdfBlob);
      const opened = window.open(pdfUrl, '_blank');
      if (!opened) {
        triggerBrowserFileDownload(pdfBlob, fileName);
      }
      setCopiedAlert(`✅ "${fileName}" PDF belgesi hazırlandı!`);
      setTimeout(() => setCopiedAlert(null), 5000);
    } catch (err: any) {
      setCopiedAlert(err?.message || 'PDF fiş oluşturulurken hata oluştu.');
      setTimeout(() => setCopiedAlert(null), 4000);
    } finally {
      setIsSharingPdf(false);
    }
  };

  const slipTitle = 
    slipType === 'order' ? (
      orderData?.documentType === 'invoice' ? 'Satış Faturası' :
      orderData?.documentType === 'receipt' ? 'Satış Fişi' :
      orderData?.saleType === 'hot' ? '🔥 Sıcak Satış Teslim Fişi' : 'Sipariş Bilgi Fişi'
    ) :
    slipType === 'collection' ? 'Tahsilat Makbuzu' :
    slipType === 'return' ? 'İade & Değişim Fişi' :
    slipType === 'van_loading' ? 'Araç Mal Yükleme Fişi' :
    slipType === 'van_audit' ? 'Araç Sayım & Fark Tutanağı' :
    'Gün Sonu Z Raporu';

  return (
    <div id="thermal-modal-root" className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/75 backdrop-blur-sm animate-fadeIn">
      {/* Yazdırma Sırasında Kesilmeyi ve Solukluğu Önleyen Stil */}
      <style>{`
        @media print {
          html, body, #root, #thermal-modal-root, #thermal-modal-card, #thermal-modal-scroll {
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            position: static !important;
            background: #ffffff !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          body * {
            visibility: hidden !important;
          }
          #thermal-print-area, #thermal-print-area * {
            visibility: visible !important;
            color: #000000 !important;
            border-color: #000000 !important;
            font-weight: 700 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #thermal-print-area {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: ${paperWidth === '58mm' ? '58mm' : '72mm'} !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            margin: 0 !important;
            padding: 2mm !important;
            background: #ffffff !important;
            color: #000000 !important;
            box-shadow: none !important;
          }
          @page {
            size: ${paperWidth === '58mm' ? '58mm auto' : '80mm auto'};
            margin: 0mm;
          }
        }
      `}</style>

      <div id="thermal-modal-card" className="relative w-full max-w-md max-h-[92vh] flex flex-col bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        {/* Üst Bar / Kontroller */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              {slipType === 'return' ? <RotateCcw className="w-5 h-5 text-rose-600" /> :
               slipType === 'end_of_day' ? <TrendingUp className="w-5 h-5 text-blue-600" /> :
               slipType === 'van_loading' ? <Truck className="w-5 h-5 text-emerald-600" /> :
               slipType === 'van_audit' ? <ClipboardCheck className="w-5 h-5 text-indigo-600" /> :
               <Receipt className="w-5 h-5" />}
            </div>
            <div>
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                {slipTitle}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">1 Nolu Termal Yazıcı Önizleme</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {/* Kağıt Genişliği Seçimi (58mm / 80mm) */}
            <div className="flex bg-slate-200/80 dark:bg-slate-800 p-0.5 rounded-lg text-xs font-semibold">
              <button
                type="button"
                onClick={() => setPaperWidth('58mm')}
                className={`px-2 py-1 rounded-md transition-all ${
                  paperWidth === '58mm'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                58mm
              </button>
              <button
                type="button"
                onClick={() => setPaperWidth('80mm')}
                className={`px-2 py-1 rounded-md transition-all ${
                  paperWidth === '80mm'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                80mm
              </button>
            </div>

            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Fiş Önizleme Alanı (Termal Kağıt Efekti - Tam Siyah & Kalın Kontrast) */}
        <div id="thermal-modal-scroll" className="flex-1 overflow-y-auto p-4 bg-slate-100 dark:bg-slate-950 flex justify-center items-start">
          <div
            id="thermal-print-area"
            style={{
              width: paperWidth === '58mm' ? '300px' : '380px',
              fontFamily: "Arial, Helvetica, Tahoma, sans-serif",
            }}
            className={`bg-white text-black p-5 shadow-lg rounded-sm text-xs leading-relaxed select-none print:shadow-none print:border-none ${
              isInvoiceSlip ? 'font-medium border border-slate-200' : 'font-bold border-t-4 border-black'
            }`}
          >
            {isInvoiceSlip && orderData ? (
              <>
                {/* 1. Düzenleyen Firma Üst Bilgisi (Görsel-1 Düzeni) */}
                <div className="text-center space-y-0.5 pb-2">
                  <h2 className="font-extrabold text-[15px] uppercase tracking-wide leading-snug break-words text-black">
                    {issuerMainTitle}
                  </h2>
                  {issuerSubTitle && (
                    <p className="text-xs font-bold text-black leading-snug break-words">
                      {issuerSubTitle}
                    </p>
                  )}
                  {companyIssuer.address && (
                    <p className="text-[11px] font-medium text-black leading-snug break-words">
                      {companyIssuer.address}
                    </p>
                  )}
                  {invoiceCityCountryLine && (
                    <p className="text-[11px] font-medium text-black leading-snug break-words">
                      {invoiceCityCountryLine}
                    </p>
                  )}
                  {invoiceIssuerTaxLine && (
                    <p className="text-[11px] font-medium text-black leading-snug break-words">
                      {invoiceIssuerTaxLine}
                    </p>
                  )}
                </div>

                {/* 2. GİB Amblemi + E-ARŞİV FATURA Başlığı */}
                <div className="flex items-center justify-between gap-2 py-2">
                  <svg
                    width="82"
                    height="82"
                    viewBox="0 0 120 120"
                    className="shrink-0 text-black"
                    aria-label="Gelir İdaresi Başkanlığı"
                  >
                    <defs>
                      <path id="gibTopArc" d="M 14,60 A 46,46 0 1,1 106,60" />
                      <path id="gibBottomArc" d="M 12,62 A 48,48 0 0,0 108,62" />
                    </defs>
                    <circle cx="60" cy="60" r="56" fill="none" stroke="#000000" strokeWidth="2.2" />
                    <circle cx="60" cy="60" r="38" fill="none" stroke="#000000" strokeWidth="1.4" />
                    <text
                      fill="#000000"
                      fontSize="7.4"
                      fontWeight="800"
                      fontFamily="Arial, Helvetica, sans-serif"
                    >
                      <textPath href="#gibTopArc" startOffset="50%" textAnchor="middle">
                        T.C. Hazine ve Maliye Bakanlığı
                      </textPath>
                    </text>
                    <text
                      fill="#000000"
                      fontSize="7.8"
                      fontWeight="800"
                      fontFamily="Arial, Helvetica, sans-serif"
                    >
                      <textPath href="#gibBottomArc" startOffset="50%" textAnchor="middle">
                        Gelir İdaresi Başkanlığı
                      </textPath>
                    </text>
                    <text
                      x="58"
                      y="74"
                      textAnchor="middle"
                      fill="#000000"
                      fontSize="44"
                      fontWeight="900"
                      fontStyle="italic"
                      fontFamily="Georgia, 'Times New Roman', serif"
                    >
                      Gi
                    </text>
                  </svg>

                  <div className="text-right pt-4">
                    <div className="font-extrabold text-[13px] tracking-tight text-black uppercase">
                      E-ARŞİV FATURA
                    </div>
                    <div className="text-[11px] font-medium text-black mt-0.5">
                      GMU-507 Tebliği&apos;ne uygundur.
                    </div>
                  </div>
                </div>

                {/* 3. Fatura ve Cari Bilgileri */}
                <div className="py-2 text-[11px] space-y-1 text-black border-b border-black">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-black shrink-0">Tarih/Saat</span>
                    <span className="font-semibold text-black text-right">{orderDateTimeFormatted}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-black shrink-0">Satış No</span>
                    <span className="font-semibold text-black text-right">{orderData.tempId}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-black shrink-0">Belge No</span>
                    <span className="font-semibold text-black text-right">
                      {orderData.erp12DocNo || orderData.invoiceNo || orderData.tempId}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-black shrink-0">Müşteri</span>
                    <span className="font-bold text-black text-right break-words">
                      {resolvedCustomerName}
                    </span>
                  </div>
                  {resolvedCustomerCode && (
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-black shrink-0">Cari Kodu</span>
                      <span className="font-semibold text-black text-right">{resolvedCustomerCode}</span>
                    </div>
                  )}
                  {resolvedCustomerTaxOffice && (
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-black shrink-0">Müşteri V.D.</span>
                      <span className="font-semibold text-black text-right">
                        {resolvedCustomerTaxOffice}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-black shrink-0">Müşteri VKN/TCKN</span>
                    <span className="font-semibold text-black text-right">
                      {resolvedCustomerTaxNumber || '11111111111'}
                    </span>
                  </div>
                  {resolvedCustomerAddress && (
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-black shrink-0">Müşteri Adres</span>
                      <span className="font-medium text-black text-right break-words max-w-[215px]">
                        {resolvedCustomerAddress}
                      </span>
                    </div>
                  )}
                  {orderRepLabel && orderRepLabel !== '-' && (
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-black shrink-0">Plasiyer</span>
                      <span className="font-semibold text-black text-right">{orderRepLabel}</span>
                    </div>
                  )}
                </div>

                {/* 4. Stok ve Tutar Kalemleri (Görsel-1 Formatı) */}
                <div className="py-2 border-b border-black space-y-2 text-black">
                  {normalizedOrderCalc.items.map(({ item: it, lineInclVat }, idx) => {
                    const unitLabel = (it.unit || 'Adet').trim();
                    const rawDisc = Number(it.discountPercent || 0);
                    const safeDisc = rawDisc > 0 && rawDisc < 100 ? rawDisc : 0;
                    const unitPriceVal = it.isGift ? it.originalUnitPrice || it.unitPrice : it.unitPrice;
                    return (
                      <div key={idx} className="space-y-0.5">
                        <div className="text-[10px] font-medium text-black pl-1">
                          {it.quantity} {unitLabel} x {fmtTrNum(unitPriceVal)} TL/{unitLabel}
                          {it.isGift
                            ? ' (BEDELSİZ HEDİYE)'
                            : safeDisc > 0
                            ? ` (İsk: %${safeDisc.toLocaleString('tr-TR', { maximumFractionDigits: 2 })})`
                            : ''}
                        </div>
                        <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                          <span className="font-semibold text-black break-words flex-1 pr-1">
                            {it.productName}
                          </span>
                          <span className="font-medium text-black shrink-0 w-10 text-center">
                            %{Number(it.vatRate ?? 20)}
                          </span>
                          <span className="font-semibold text-black shrink-0 min-w-[68px] text-right">
                            {it.isGift ? '0,00' : fmtTrNum(lineInclVat)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 5. Toplam KDV ve Genel Toplam */}
                <div className="py-2 border-b border-black space-y-1 text-[11.5px] text-black">
                  {(orderDiscountAmount > 0 || Number(orderData.campaignDiscount || 0) > 0) && (
                    <>
                      <div className="flex justify-between">
                        <span className="font-medium">ARA TOPLAM</span>
                        <span className="font-semibold">{fmtTrNum(orderSubtotal)} TL</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="font-medium">TOPLAM İSKONTO</span>
                        <span className="font-semibold">
                          -{fmtTrNum(orderDiscountAmount + Number(orderData.campaignDiscount || 0))} TL
                        </span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between">
                    <span className="font-medium">TOPLAM KDV</span>
                    <span className="font-semibold">{fmtTrNum(orderEffectiveVat)} TL</span>
                  </div>
                  <div className="flex justify-between text-[13px] font-extrabold pt-0.5">
                    <span>TOPLAM</span>
                    <span>{fmtTrNum(orderEffectiveGrandTotal)} TL</span>
                  </div>
                </div>

                {/* 6. KDV Oranı Dağılım Tablosu */}
                {invoiceVatBreakdownRows.length > 0 && (
                  <div className="py-2 border-b border-black text-[11px] text-black space-y-1">
                    <div className="grid grid-cols-3 font-medium">
                      <span className="text-left">KDV Oranı</span>
                      <span className="text-right pr-3">KDV</span>
                      <span className="text-right">Toplam</span>
                    </div>
                    {invoiceVatBreakdownRows.map((vr) => (
                      <div key={vr.rate} className="grid grid-cols-3 font-medium">
                        <span className="text-left">%{vr.rate}</span>
                        <span className="text-right pr-3">{fmtTrNum(vr.vat)}</span>
                        <span className="text-right">{fmtTrNum(vr.incl)} TL</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* 7. Ödeme / Cari Hesap Satırı */}
                <div className="py-2 text-[11.5px] font-bold text-black flex justify-between">
                  <span>{resolvedCustomerCode ? 'Açık Hesap (Cari)' : 'Nakit'}</span>
                  <span>{fmtTrNum(orderEffectiveGrandTotal)} TL</span>
                </div>

                {/* 8. Alt Belge No ve POLATLAR YAZILIM (Görsel-3 kısmı çıkarıldı) */}
                <div className="pt-2.5 mt-1 border-t border-black space-y-2 text-left text-black">
                  <div className="text-[11px] font-medium tracking-wide">
                    {orderData.erp12DocNo || orderData.invoiceNo || orderData.tempId}
                  </div>
                  <div className="text-[14px] font-extrabold uppercase tracking-wide text-black">
                    POLATLAR YAZILIM
                  </div>
                </div>
              </>
            ) : (
              <>
            {/* Firma Başlığı */}
            <div className="text-center pb-3 border-b-2 border-dashed border-black space-y-0.5">
              <div className="flex justify-center mb-1">
                <Building2 className="w-6 h-6 text-black stroke-[2.5]" />
              </div>
              <h2 className="font-black text-sm uppercase tracking-wide leading-snug break-words text-black">
                {issuerMainTitle}
              </h2>
              {issuerSubTitle && (
                <p className="text-[11px] font-extrabold text-black leading-snug break-words">
                  {issuerSubTitle}
                </p>
              )}
              {issuerAddressLine && (
                <p className="text-[10px] font-bold text-black leading-tight break-words">
                  {issuerAddressLine}
                </p>
              )}
              {issuerPhoneLine && (
                <p className="text-[10px] font-bold text-black leading-tight">
                  {issuerPhoneLine}
                </p>
              )}
              {issuerTaxLine && (
                <p className="text-[10px] font-bold text-black leading-tight">
                  {issuerTaxLine}
                </p>
              )}
              {!issuerAddressLine && !issuerPhoneLine && !issuerTaxLine && (
                <p className="text-[10px] font-bold text-black">Saha Dağıtım & Mobil B2B Sistemi</p>
              )}
            </div>

            {/* Belge Türü Başlığı */}
            <div className="text-center py-2.5 my-1 border-b-2 border-dashed border-black">
              <span className="font-black text-xs uppercase tracking-wider px-2.5 py-1 border-2 border-black text-black inline-block">
                {slipType === 'order'
                  ? orderData?.saleType === 'hot' && orderData?.documentType !== 'receipt'
                    ? '🔥 SICAK SATIŞ TESLİM FİŞİ'
                    : documentBoxTitle
                  : documentBoxTitle}
              </span>
            </div>

            {/* Belge & Müşteri Detayları */}
            <div className="py-2 text-[11px] border-b-2 border-dashed border-black space-y-1 text-black font-bold">
              {slipType === 'order' && orderData && (
                <>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black shrink-0">FİŞ NO:</span>
                    <span className="font-black text-black text-right">{orderData.tempId}</span>
                  </div>
                  {orderData.erp12DocNo && (
                    <div className="flex justify-between gap-2">
                      <span className="font-bold text-black shrink-0">ERP NO:</span>
                      <span className="font-black text-black text-right">{orderData.erp12DocNo}</span>
                    </div>
                  )}
                  {orderData.saleType === 'hot' && (
                    <div className="flex justify-between font-black text-black border-2 border-black px-1.5 py-0.5 text-[10px]">
                      <span>SATIŞ ŞEKLİ:</span>
                      <span>🔥 ARAÇTAN TESLİM ({orderData.vanPlate || 'ARAÇ'})</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black shrink-0">TARİH/SAAT:</span>
                    <span className="font-bold text-black text-right">{orderDateTimeFormatted}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black shrink-0">MÜŞTERİ:</span>
                    <span className="font-black text-black text-right break-words">{resolvedCustomerName}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black shrink-0">CARİ KOD:</span>
                    <span className="font-bold text-black text-right">{resolvedCustomerCode || '-'}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black shrink-0">İSKONTO ORANI:</span>
                    <span className="font-black text-black text-right">%{orderDiscountRate.toLocaleString('tr-TR', { maximumFractionDigits: 2 })}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black shrink-0">PLASİYER:</span>
                    <span className="font-bold text-black text-right">
                      {orderRepLabel}
                    </span>
                  </div>
                </>
              )}

              {slipType === 'van_loading' && vanLoadingData && (
                <>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">TRANSFER NO:</span>
                    <span className="font-black text-black">{vanLoadingData.docNo}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">TARİH/SAAT:</span>
                    <span className="font-bold text-black">{nowFormatted}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">ARAÇ PLAKASI:</span>
                    <span className="font-black text-black">{vanLoadingData.vanPlate}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">ÇIKIŞ DEPOSU:</span>
                    <span className="font-bold text-black">{vanLoadingData.sourceWarehouse}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">HEDEF DEPO:</span>
                    <span className="font-bold text-black">{vanLoadingData.targetVanWarehouse}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">PLASİYER:</span>
                    <span className="font-bold text-black">{vanLoadingData.salesRepCode}</span>
                  </div>
                </>
              )}

              {slipType === 'van_audit' && vanAuditData && (
                <>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">TUTANAK NO:</span>
                    <span className="font-black text-black">{vanAuditData.docNo}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">TARİH/SAAT:</span>
                    <span className="font-bold text-black">{nowFormatted}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">ARAÇ PLAKASI:</span>
                    <span className="font-black text-black">{vanAuditData.vanPlate}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">PLASİYER:</span>
                    <span className="font-bold text-black">{vanAuditData.salesRepCode}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">SAYILAN ÇEŞİT:</span>
                    <span className="font-bold text-black">{vanAuditData.items.length} Kalem</span>
                  </div>
                </>
              )}

              {slipType === 'collection' && collectionData && (
                <>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">MAKBUZ NO:</span>
                    <span className="font-black text-black">{collectionData.receiptNo}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">TARİH/SAAT:</span>
                    <span className="font-bold text-black">{nowFormatted}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black shrink-0">MÜŞTERİ:</span>
                    <span className="font-black text-black text-right break-words">{collectionData.customerName}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">CARİ KOD:</span>
                    <span className="font-bold text-black">{collectionData.customerCode}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">TAHSİLAT TÜRÜ:</span>
                    <span className="font-black text-black">{paymentLabels[collectionData.paymentMethod] || collectionData.paymentMethod}</span>
                  </div>
                  {collectionData.paymentMethod === 'cek' && (
                    <div className="text-[10px] font-bold text-black p-1.5 rounded mt-1 border border-black">
                      <div>Çek No: {collectionData.checkNo || '-'}</div>
                      <div>Banka: {collectionData.checkBank || '-'}</div>
                      <div>Vade: {collectionData.checkDueDate || '-'}</div>
                    </div>
                  )}
                </>
              )}

              {slipType === 'return' && returnData && (
                <>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">İADE NO:</span>
                    <span className="font-black text-black">{returnData.receiptNo}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">TARİH/SAAT:</span>
                    <span className="font-bold text-black">{nowFormatted}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black shrink-0">MÜŞTERİ:</span>
                    <span className="font-black text-black text-right break-words">{returnData.customerName}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">CARİ KOD:</span>
                    <span className="font-bold text-black">{returnData.customerCode}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">PLASİYER:</span>
                    <span className="font-bold text-black">{returnData.salesRepCode}</span>
                  </div>
                </>
              )}

              {slipType === 'end_of_day' && endOfDayData && (
                <>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">RAPOR TARİHİ:</span>
                    <span className="font-black text-black">{endOfDayData.date}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">PLASİYER:</span>
                    <span className="font-black text-black">{endOfDayData.salesRepName} ({endOfDayData.salesRepCode})</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-black">BASIM SAATİ:</span>
                    <span className="font-bold text-black">{nowFormatted}</span>
                  </div>
                </>
              )}
            </div>

            {/* Kalemler / Detaylar Tablosu */}
            {slipType === 'order' && orderData && (
              <div className="py-2 border-b-2 border-dashed border-black">
                <table className="w-full text-left text-[10px] text-black font-bold">
                  <thead>
                    <tr className="border-b-2 border-black text-black font-black">
                      <th className="pb-1">ÜRÜN ADI</th>
                      <th className="pb-1 text-center">MİKTAR</th>
                      <th className="pb-1 text-right">FİYAT</th>
                      <th className="pb-1 text-right">TUTAR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dotted divide-black">
                    {normalizedOrderCalc.items.map(({ item: it, lineInclVat }, idx) => (
                      <tr key={idx} className="py-1">
                        <td className="py-1.5 pr-1 break-words max-w-[140px] font-bold text-black">
                          <div>{it.productName}</div>
                          {it.isGift && (
                            <span className="text-[9px] font-black text-black uppercase block">
                              🎁 BEDELSİZ ({it.campaignTitle || 'Promosyon'})
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 text-center font-bold text-black">{it.quantity}</td>
                        <td className="py-1.5 text-right font-bold text-black whitespace-nowrap">
                          {it.isGift ? (
                            <span className="line-through text-black">{(it.originalUnitPrice || it.unitPrice).toFixed(2)}</span>
                          ) : (
                            it.unitPrice.toFixed(2)
                          )}
                        </td>
                        <td className="py-1.5 text-right font-black text-black whitespace-nowrap">
                          {it.isGift ? '0.00' : lineInclVat.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {slipType === 'return' && returnData && (
              <div className="py-2 border-b-2 border-dashed border-black">
                <table className="w-full text-left text-[10px] text-black font-bold">
                  <thead>
                    <tr className="border-b-2 border-black text-black font-black">
                      <th className="pb-1">İADE EDİLEN ÜRÜN</th>
                      <th className="pb-1 text-center">MİKTAR</th>
                      <th className="pb-1 text-right">TUTAR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dotted divide-black">
                    {returnData.items.map((it, idx) => (
                      <tr key={idx} className="py-1">
                        <td className="py-1.5 pr-1 break-words max-w-[150px] font-bold text-black">
                          <div>{it.productName}</div>
                          <div className="text-[9px] font-bold text-black">[{it.reason}]</div>
                        </td>
                        <td className="py-1.5 text-center font-bold text-black">{it.quantity} {it.unit}</td>
                        <td className="py-1.5 text-right font-black text-black whitespace-nowrap">{it.totalAmount.toFixed(2)} ₺</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {slipType === 'van_loading' && vanLoadingData && (
              <div className="py-2 border-b-2 border-dashed border-black">
                <table className="w-full text-left text-[10px] text-black font-bold">
                  <thead>
                    <tr className="border-b-2 border-black text-black font-black">
                      <th className="pb-1">YÜKLENEN ÜRÜN</th>
                      <th className="pb-1 text-center">BİRİM</th>
                      <th className="pb-1 text-right">MİKTAR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dotted divide-black">
                    {vanLoadingData.items.map((it, idx) => (
                      <tr key={idx} className="py-1">
                        <td className="py-1.5 pr-1 break-words max-w-[160px] font-bold text-black">{it.productName}</td>
                        <td className="py-1.5 text-center font-bold text-black">{it.unit}</td>
                        <td className="py-1.5 text-right font-black text-black">{it.quantity}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {slipType === 'van_audit' && vanAuditData && (
              <div className="py-2 border-b-2 border-dashed border-black">
                <table className="w-full text-left text-[10px] text-black font-bold">
                  <thead>
                    <tr className="border-b-2 border-black text-black font-black">
                      <th className="pb-1">ÜRÜN ADI</th>
                      <th className="pb-1 text-center">TEORİK</th>
                      <th className="pb-1 text-center">SAYILAN</th>
                      <th className="pb-1 text-right">FARK</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dotted divide-black">
                    {vanAuditData.items.map((it, idx) => (
                      <tr key={idx} className="py-1">
                        <td className="py-1.5 pr-1 break-words max-w-[130px] font-bold text-black">{it.productName}</td>
                        <td className="py-1.5 text-center font-bold text-black">{it.theoreticalStock}</td>
                        <td className="py-1.5 text-center font-black text-black">{it.countedStock}</td>
                        <td className="py-1.5 text-right font-black text-black">
                          {it.difference > 0 ? `+${it.difference}` : it.difference}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {slipType === 'end_of_day' && endOfDayData && (
              <div className="py-2 border-b-2 border-dashed border-black space-y-2 text-[10px] text-black font-bold">
                <div>
                  <span className="font-black block border-b border-black pb-0.5 mb-1">1. SİPARİŞ PERFORMANSI</span>
                  <div className="flex justify-between">
                    <span>Sipariş Sayısı:</span>
                    <span className="font-black">{endOfDayData.ordersSummary.count} Adet</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Net Sipariş Cirosu:</span>
                    <span className="font-black">{endOfDayData.ordersSummary.totalNet.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                </div>

                <div>
                  <span className="font-black block border-b border-black pb-0.5 mb-1">2. TAHSİLAT DAĞILIMI</span>
                  <div className="flex justify-between">
                    <span>Nakit Tahsilat:</span>
                    <span>{endOfDayData.collectionsSummary.cashAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺ ({endOfDayData.collectionsSummary.cashCount} Adet)</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Kredi Kartı / POS:</span>
                    <span>{endOfDayData.collectionsSummary.posAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺ ({endOfDayData.collectionsSummary.posCount} Adet)</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Müşteri Çeki:</span>
                    <span>{endOfDayData.collectionsSummary.checkAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺ ({endOfDayData.collectionsSummary.checkCount} Adet)</span>
                  </div>
                  <div className="flex justify-between font-black pt-0.5 border-t border-dotted border-black">
                    <span>Toplam Tahsilat:</span>
                    <span>{endOfDayData.collectionsSummary.totalAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                </div>

                <div>
                  <span className="font-black block border-b border-black pb-0.5 mb-1">3. RUT & ZİYARETLER</span>
                  <div className="flex justify-between">
                    <span>Ziyaret Edilen / Planlanan:</span>
                    <span>{endOfDayData.visitsSummary.completed} / {endOfDayData.visitsSummary.totalPlanned} (%{endOfDayData.visitsSummary.successRate})</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Sipariş Alınan Müşteri:</span>
                    <span>{endOfDayData.visitsSummary.withOrder} Cari</span>
                  </div>
                </div>
              </div>
            )}

            {/* Alt Toplamlar & İcmal */}
            <div className="py-2.5 border-b-2 border-dashed border-black space-y-1 text-[11px] text-black font-bold">
              {slipType === 'order' && orderData && (
                <>
                  <div className="flex justify-between text-black font-bold">
                    <span>Ara Toplam:</span>
                    <span>{orderSubtotal.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                  <div className="flex justify-between text-black font-bold">
                    <span>İskonto Oranı:</span>
                    <span>%{orderDiscountRate.toLocaleString('tr-TR', { maximumFractionDigits: 2 })}</span>
                  </div>
                  <div className="flex justify-between text-black font-bold">
                    <span>İskonto Tutarı:</span>
                    <span>{orderDiscountAmount > 0 ? '-' : ''}{orderDiscountAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                  {orderData.campaignDiscount && orderData.campaignDiscount > 0 && (
                    <div className="flex justify-between text-black font-black">
                      <span>Kampanya İndirimi:</span>
                      <span>-{orderData.campaignDiscount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                    </div>
                  )}
                  <div className="flex justify-between text-black font-bold">
                    <span>KDV Tutarı:</span>
                    <span>{orderEffectiveVat.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                  <div className="flex justify-between text-sm font-black pt-1.5 border-t-2 border-black text-black">
                    <span>GENEL TOPLAM:</span>
                    <span>{orderEffectiveGrandTotal.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>

                  {orderData.totalCampaignSavings && orderData.totalCampaignSavings > 0 && (
                    <div className="mt-2 p-1.5 border border-black rounded text-center">
                      <span className="font-black text-[10px] text-black">
                        🎁 TOPLAM KAMPANYA KAZANCINIZ: {orderData.totalCampaignSavings.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺
                      </span>
                    </div>
                  )}

                  {orderData.appliedCampaigns && orderData.appliedCampaigns.length > 0 && (
                    <div className="mt-1.5 pt-1 border-t border-dotted border-black text-[9px] text-black font-bold space-y-0.5">
                      <div className="font-black uppercase tracking-wider text-[8px] text-black">Uygulanan Kampanyalar:</div>
                      {orderData.appliedCampaigns.map((camp, cIdx) => (
                        <div key={cIdx} className="flex items-center gap-1">
                          <span>🎁</span>
                          <span className="break-words">{camp.campaignTitle}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {slipType === 'collection' && collectionData && (
                <>
                  <div className="flex justify-between text-sm font-black py-1 text-black">
                    <span>TAHSİLAT TUTARI:</span>
                    <span className="text-base">{collectionData.amount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                  <div className="p-1.5 border border-black rounded text-[10px] font-bold text-center text-black">
                    {amountToTurkishWords(collectionData.amount)}
                  </div>
                  
                  {/* Bakiye Durumu */}
                  <div className="pt-2 text-[10px] space-y-1 text-black font-bold">
                    <div className="flex justify-between">
                      <span>Önceki Bakiye:</span>
                      <span>{customerPreviousBalance.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                    </div>
                    <div className="flex justify-between font-black">
                      <span>Tahsil Edilen:</span>
                      <span>-{collectionData.amount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                    </div>
                    <div className="flex justify-between font-black text-black pt-1 border-t border-black">
                      <span>Kalan Cari Bakiye:</span>
                      <span>{Math.max(0, customerPreviousBalance - collectionData.amount).toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                    </div>
                  </div>
                </>
              )}

              {slipType === 'return' && returnData && (
                <>
                  <div className="flex justify-between text-sm font-black py-1 text-black">
                    <span>TOPLAM İADE TUTARI:</span>
                    <span className="text-base">{returnData.grandTotal.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                  <div className="p-1.5 border border-black rounded text-[10px] font-bold text-center text-black">
                    {amountToTurkishWords(returnData.grandTotal)}
                  </div>

                  <div className="pt-2 text-[10px] space-y-1 text-black font-bold">
                    <div className="flex justify-between">
                      <span>Önceki Cari Borç:</span>
                      <span>{customerPreviousBalance.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                    </div>
                    <div className="flex justify-between font-black">
                      <span>İade Düşümü:</span>
                      <span>-{returnData.grandTotal.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                    </div>
                    <div className="flex justify-between font-black text-black pt-1 border-t border-black">
                      <span>Güncellenen Cari Borç:</span>
                      <span>{Math.max(0, customerPreviousBalance - returnData.grandTotal).toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                    </div>
                  </div>
                </>
              )}

              {slipType === 'van_loading' && vanLoadingData && (
                <>
                  <div className="flex justify-between text-black font-bold">
                    <span>Yüklenen Çeşit:</span>
                    <span>{vanLoadingData.items.length} Kalem</span>
                  </div>
                  <div className="flex justify-between text-sm font-black pt-1 border-t-2 border-black text-black">
                    <span>TOPLAM YÜKLENEN ADET:</span>
                    <span className="text-base">{vanLoadingData.totalQuantity} Adet</span>
                  </div>
                  {vanLoadingData.notes && (
                    <p className="text-[10px] text-black font-bold pt-1">
                      Açıklama: {vanLoadingData.notes}
                    </p>
                  )}
                </>
              )}

              {slipType === 'van_audit' && vanAuditData && (
                <>
                  <div className="flex justify-between text-black font-bold">
                    <span>Teorik Araç Stoğu:</span>
                    <span>{vanAuditData.totalTheoretical} Adet</span>
                  </div>
                  <div className="flex justify-between text-black font-bold">
                    <span>Fiili Sayılan Stok:</span>
                    <span className="font-black">{vanAuditData.totalCounted} Adet</span>
                  </div>
                  <div className="flex justify-between text-sm font-black pt-1 border-t-2 border-black text-black">
                    <span>NET SAYIM FARKI:</span>
                    <span>
                      {vanAuditData.totalDifference > 0 ? `+${vanAuditData.totalDifference}` : vanAuditData.totalDifference} Adet
                    </span>
                  </div>
                  <div className="flex justify-between text-xs font-black text-black">
                    <span>FARK TUTARI:</span>
                    <span>{vanAuditData.totalDifferenceAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                  {vanAuditData.notes && (
                    <p className="text-[10px] text-black font-bold pt-1">
                      Sayım Notu: {vanAuditData.notes}
                    </p>
                  )}
                </>
              )}

              {slipType === 'end_of_day' && endOfDayData && (
                <div className="pt-1 border-t-2 border-black space-y-1 text-black">
                  <div className="flex justify-between text-xs font-black">
                    <span>FİİLİ NAKİT KASA:</span>
                    <span className="text-sm">{endOfDayData.netCashBalance.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</span>
                  </div>
                  <p className="text-[9px] text-black font-bold text-center">
                    Kasaya teslim edilecek net nakit para tutarıdır.
                  </p>
                </div>
              )}
            </div>

            {/* İmza Alanı */}
            <div className="py-4 border-b-2 border-dashed border-black">
              <div className="grid grid-cols-2 gap-4 text-center text-[10px] text-black">
                <div className="border-t-2 border-black pt-1">
                  <p className="font-black text-black">{signaturesConfig.leftTitle}</p>
                  <p className="text-[9px] font-bold text-black">{signaturesConfig.leftSubtitle}</p>
                </div>
                <div className="border-t-2 border-black pt-1">
                  <p className="font-black text-black">{signaturesConfig.rightTitle}</p>
                  <p className="text-[9px] font-bold text-black">{signaturesConfig.rightSubtitle}</p>
                </div>
              </div>
            </div>

            {/* Alt Bilgi & QR Simülasyonu */}
            <div className="text-center pt-3 text-[9px] text-black font-bold space-y-1.5">
              <div className="flex justify-center">
                <QrCode className="w-12 h-12 text-black stroke-[2.2]" />
              </div>
              <p className="font-black text-black text-[10px]">
                {footerPrimaryText}
              </p>
              <p className="font-bold text-black">Fatura ve resmi sevk irsaliyesi yerine geçmez.</p>
              <p className="text-[8px] font-bold text-black">Polatlar Yazılım</p>
            </div>
              </>
            )}
          </div>
        </div>

        {/* Alt Aksiyon Butonları */}
        <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col gap-2.5">
          {copiedAlert && (
            <div className="p-2.5 text-xs rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-center font-bold animate-fadeIn">
              {copiedAlert}
            </div>
          )}

          {printStatusMsg && (
            <div
              className={`p-2.5 text-xs rounded-xl flex items-center justify-center gap-1.5 font-bold animate-fadeIn ${
                printStatusMsg.type === 'success'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{printStatusMsg.text}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleShareReceiptImage}
              disabled={isSharingImage || isSharingPdf}
              className="flex items-center justify-center gap-2 py-3 px-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold text-xs sm:text-sm transition-all shadow-md active:scale-95"
            >
              {isSharingImage ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>Görsel Hazırlanıyor...</span>
                </>
              ) : (
                <>
                  <ImageIcon className="w-4 h-4 shrink-0" />
                  <span>WhatsApp Görsel Gönder</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleShareReceiptPdf}
              disabled={isSharingPdf || isSharingImage}
              className="flex items-center justify-center gap-2 py-3 px-3.5 rounded-2xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-bold text-xs sm:text-sm transition-all shadow-md active:scale-95"
            >
              {isSharingPdf ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>PDF Hazırlanıyor...</span>
                </>
              ) : (
                <>
                  <FileText className="w-4 h-4 shrink-0" />
                  <span>PDF Paylaş</span>
                </>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={handlePrint}
            disabled={isPrinting}
            className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-2xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-bold text-xs sm:text-sm transition-all shadow-md active:scale-95"
          >
            {isPrinting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Yazdırılıyor...</span>
              </>
            ) : (
              <>
                <Printer className="w-4 h-4" />
                <span>{isInvoiceSlip ? 'Yazdır / Fatura Çıkar' : 'Yazdır / Fiş Çıkar'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="w-full py-2.5 rounded-2xl text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
};
