import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Download,
  Printer,
  Share2,
  Pencil,
  ImagePlus,
  CheckCircle2,
  Package,
} from 'lucide-react';
import type { CompanyIssuerInfo, QuoteRecord } from '../types';
import { resolveMediaAssetUrl } from '../services/apiService';
import { compressImageFileToDataUrl } from '../services/quoteService';
import {
  downloadQuotePdf,
  formatQuoteDateTR,
  formatQuoteMoney,
  preloadQuoteImages,
  printQuoteDocument,
  shareQuotePdfDirectly,
} from '../utils/quoteExport';

interface QuotePreviewModalProps {
  isOpen: boolean;
  quote: QuoteRecord | null;
  issuer: CompanyIssuerInfo;
  companyLogo: string | null;
  onUploadCompanyLogo?: (dataUrl: string | null) => Promise<void> | void;
  onEdit?: (quote: QuoteRecord) => void;
  onClose: () => void;
}

export const QuotePreviewModal: React.FC<QuotePreviewModalProps> = ({
  isOpen,
  quote,
  issuer,
  companyLogo,
  onUploadCompanyLogo,
  onEdit,
  onClose,
}) => {
  const [viewMode, setViewMode] = useState<'priced' | 'unpriced'>('priced');
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (quote) {
      setViewMode(quote.designMode || 'priced');
      preloadQuoteImages(companyLogo, quote.items);
    }
  }, [quote, companyLogo]);

  if (!isOpen || !quote) return null;

  const showPrices = viewMode === 'priced';
  const showVatCol = showPrices && quote.showVat;
  const currency = quote.currency || 'TRY';
  const activeClauses = (quote.clauses || []).filter(
    (c) => c.selected && (c.title?.trim() || c.content?.trim())
  );

  const showFeedback = (msg: string) => {
    setStatusBanner(msg);
    setTimeout(() => setStatusBanner(null), 4000);
  };

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onUploadCompanyLogo) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 520, 'image/png');
      await onUploadCompanyLogo(dataUrl);
      await preloadQuoteImages(dataUrl, quote.items);
      showFeedback('Firma logosu güncellendi.');
    } catch (err: any) {
      showFeedback(err?.message || 'Logo yüklenemedi.');
    }
  };

  const handleDownload = (mode: 'priced' | 'unpriced') => {
    const fn = downloadQuotePdf(quote, issuer, companyLogo, mode);
    showFeedback(`"${fn}" indirildi.`);
  };

  const handleWhatsAppShare = async () => {
    const res = await shareQuotePdfDirectly(quote, issuer, companyLogo, viewMode);
    if (!res.aborted) {
      showFeedback(
        res.sharedNatively
          ? `"${res.fileName}" doğrudan paylaşıldı.`
          : `"${res.fileName}" hazırlandı ve WhatsApp açıldı.`
      );
    }
  };

  const handlePrint = () => {
    printQuoteDocument(quote, issuer, companyLogo, viewMode);
  };

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
      {/* Üst Aksiyon ve Kontrol Çubuğu (Görsel-7 Uyumlu) */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 py-2.5 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setViewMode('priced')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  viewMode === 'priced'
                    ? 'bg-sky-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                💰 Fiyatlı Görünüm
              </button>
              <button
                type="button"
                onClick={() => setViewMode('unpriced')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  viewMode === 'unpriced'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                📋 Fiyatsız Liste
              </button>
            </div>

            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(quote)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-xs font-bold transition active:scale-95"
                title="Fiyatlarda veya ürünlerde düzeltme yap"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Düzelt</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => handleDownload('priced')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Fiyatlı PDF</span>
            </button>

            <button
              type="button"
              onClick={() => handleDownload('unpriced')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Fiyatsız Liste PDF</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition active:scale-95"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Yazdır</span>
            </button>

            <button
              type="button"
              onClick={handleWhatsAppShare}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30 text-xs font-bold transition active:scale-95"
              title="Banka dekontu gibi doğrudan PDF dosyası olarak WhatsApp'ta paylaş"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition"
              title="Önizlemeyi Kapat"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {statusBanner && (
          <div className="max-w-6xl mx-auto mt-2 flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/20 rounded-xl px-3 py-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusBanner}</span>
          </div>
        )}
      </div>

      {/* A4 Sayfa Önizleme Alanı (Görsel-6 Birebir Tasarım) */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-6 md:p-8 bg-slate-200/90 dark:bg-slate-950">
        <input
          ref={logoInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleLogoFileChange}
        />

        <div className="max-w-[860px] mx-auto bg-white text-slate-800 shadow-2xl rounded-sm border border-slate-300 px-6 sm:px-12 py-8 sm:py-11 min-h-[1120px]">
          {/* ÜST KURUMSAL BAŞLIK: KIRMIZI ALAN (LOGO) + SARI ALAN (FİRMA BİLGİSİ) */}
          <div className="flex flex-col sm:flex-row justify-between items-start gap-6">
            {/* Sol Üst: Firma Logosu (Kırmızı Alan) */}
            <div className="w-full sm:w-[270px]">
              <div className="border-t border-b border-slate-300 py-3 min-h-[96px] flex items-center justify-start relative group">
                {companyLogo ? (
                  <>
                    <img
                      src={companyLogo}
                      alt={issuer.brandName || issuer.legalName}
                      className="max-h-[82px] max-w-[250px] object-contain"
                    />
                    {onUploadCompanyLogo && (
                      <button
                        type="button"
                        onClick={() => logoInputRef.current?.click()}
                        className="opacity-0 group-hover:opacity-100 absolute right-1 top-1 px-2 py-1 rounded-md bg-slate-900/80 text-white text-[10px] font-bold transition"
                      >
                        Logoyu Değiştir
                      </button>
                    )}
                  </>
                ) : (
                  <div className="flex flex-col items-start gap-1.5 w-full">
                    <span className="text-xl font-black tracking-tight text-slate-900 leading-tight">
                      {issuer.brandName || issuer.legalName || 'FİRMA LOGOSU'}
                    </span>
                    {onUploadCompanyLogo && (
                      <button
                        type="button"
                        onClick={() => logoInputRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 text-[11px] font-bold transition"
                      >
                        <ImagePlus className="w-3.5 h-3.5" />
                        <span>Firma Logosu Ekle</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="pt-2 text-xs font-semibold tracking-wider text-slate-600 uppercase">
                {issuer.brandName || issuer.legalName}
              </div>
            </div>

            {/* Sağ Üst: Aktif Firma Bilgileri (Sarı Alan) */}
            <div className="w-full sm:max-w-[330px] text-left text-xs leading-relaxed text-slate-500 space-y-0.5">
              <div className="font-bold text-sm text-slate-700 leading-snug mb-1">
                {issuer.legalName || issuer.brandName}
              </div>
              {(issuer.address || issuer.district || issuer.city) && (
                <div>
                  {[
                    issuer.address,
                    [issuer.district, issuer.city].filter(Boolean).join(' / '),
                  ]
                    .filter(Boolean)
                    .join(' - ')}
                </div>
              )}
              {issuer.phone && <div>Gsm / Tel : {issuer.phone}</div>}
              {issuer.web && <div>Web : {issuer.web}</div>}
              {issuer.email && <div>e-Mail : {issuer.email}</div>}
              {issuer.taxOffice && <div>Vergi Dairesi : {issuer.taxOffice}</div>}
              {issuer.taxNumber && <div>VKN : {issuer.taxNumber}</div>}
            </div>
          </div>

          {/* Başlık Çizgisi */}
          <div className="mt-6 flex items-end justify-between border-b border-slate-300 pb-2">
            <div className="text-xs font-semibold text-slate-600 truncate pr-4">
              {quote.title || ''}
            </div>
            <div className="text-2xl font-light text-slate-400 tracking-wide shrink-0">
              {showPrices ? 'Teklif' : 'Ürün Listesi / Teklif'}
            </div>
          </div>

          {/* ORTA ALAN: YEŞİL ALAN (CARİ BİLGİLERİ) + MAVİ ALAN (TARİH, BELGE NO, TERMİN, HAZIRLAYAN) */}
          <div className="mt-5 flex flex-col sm:flex-row justify-between items-start gap-6">
            {/* Yeşil Alan: Teklif Verilen Cari */}
            <div className="flex-1 text-xs text-slate-600 space-y-1">
              <div className="text-sm sm:text-base font-bold text-slate-800">
                {quote.customerName || 'MÜŞTERİ / CARİ ÜNVANI'}
              </div>
              {quote.contactPerson?.trim() && (
                <div>
                  <span className="font-semibold text-slate-500">İlgili :</span>{' '}
                  {quote.contactPerson}
                </div>
              )}
              {quote.customerAddress?.trim() && <div>{quote.customerAddress}</div>}
              {quote.customerPhone?.trim() && (
                <div>
                  <span className="font-semibold text-slate-500">Tel :</span>{' '}
                  {quote.customerPhone}
                </div>
              )}
              {quote.customerTaxInfo?.trim() && <div>{quote.customerTaxInfo}</div>}
            </div>

            {/* Mavi Alan: Belge Bilgileri + Hazırlayan (Boşsa gizlenir!) */}
            <div className="shrink-0 text-xs space-y-1.5 min-w-[240px]">
              <div className="grid grid-cols-[140px_1fr] gap-2">
                <span className="text-right font-semibold text-slate-500">TARİH :</span>
                <span className="font-medium text-slate-700">
                  {formatQuoteDateTR(quote.quoteDate)}
                </span>
              </div>
              <div className="grid grid-cols-[140px_1fr] gap-2">
                <span className="text-right font-semibold text-slate-500">BELGE NO :</span>
                <span className="font-bold text-slate-900">{quote.quoteNo}</span>
              </div>
              {quote.validityDate?.trim() && (
                <div className="grid grid-cols-[140px_1fr] gap-2">
                  <span className="text-right font-semibold text-slate-500">
                    TERMİN / GEÇERLİLİK :
                  </span>
                  <span className="font-medium text-slate-700">
                    {formatQuoteDateTR(quote.validityDate)}
                  </span>
                </div>
              )}
              {quote.preparedBy && quote.preparedBy.trim().length > 0 && (
                <div className="grid grid-cols-[140px_1fr] gap-2">
                  <span className="text-right font-semibold text-slate-500">HAZIRLAYAN :</span>
                  <span className="font-semibold text-slate-800">{quote.preparedBy.trim()}</span>
                </div>
              )}
            </div>
          </div>

          {/* MOR ALAN: ÜRÜN TABLOSU */}
          <div className="mt-6 overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-900 text-white">
                  <th className="py-3 px-2.5 text-center font-bold rounded-l-lg w-9">#</th>
                  <th className="py-3 px-2 text-center font-bold w-16">GÖRSEL</th>
                  <th className="py-3 px-3 text-left font-bold">ÜRÜN / HİZMET AÇIKLAMASI</th>
                  <th
                    className={`py-3 px-3 text-center font-bold w-24 ${
                      !showPrices ? 'rounded-r-lg' : ''
                    }`}
                  >
                    MİKTAR
                  </th>
                  {showPrices && (
                    <>
                      <th className="py-3 px-3 text-right font-bold w-28">BİRİM FİYAT</th>
                      {showVatCol && (
                        <th className="py-3 px-2 text-center font-bold w-16">KDV</th>
                      )}
                      <th className="py-3 px-3 text-right font-bold rounded-r-lg w-32">TOPLAM</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {(quote.items || []).map((item, idx) => {
                  const resolvedImg = item.image
                    ? item.image.startsWith('data:')
                      ? item.image
                      : resolveMediaAssetUrl(item.image) || item.image
                    : undefined;
                  return (
                    <tr
                      key={item.id || idx}
                      className={idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}
                    >
                      <td className="py-3 px-2.5 text-center font-semibold text-slate-400">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="w-12 h-12 rounded-lg border border-slate-200 bg-white flex items-center justify-center overflow-hidden mx-auto">
                          {resolvedImg ? (
                            <img
                              src={resolvedImg}
                              alt={item.productName}
                              className="w-full h-full object-contain p-0.5"
                            />
                          ) : (
                            <Package className="w-5 h-5 text-slate-300" />
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-slate-800 text-[13px] leading-snug">
                          {item.productName || '-'}
                        </div>
                        {(item.productCode || (showPrices && item.discountPercent > 0)) && (
                          <div className="text-[11px] font-semibold text-sky-600 mt-0.5">
                            {item.productCode ? `Stok/Ürün Kodu: ${item.productCode}` : ''}
                            {showPrices && item.discountPercent > 0
                              ? `${item.productCode ? ' • ' : ''}İskonto: %${item.discountPercent}`
                              : ''}
                          </div>
                        )}
                        {item.description?.trim() && (
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {item.description}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-center font-semibold text-slate-700 whitespace-nowrap">
                        {item.quantity} {item.unit || 'Adet'}
                      </td>
                      {showPrices && (
                        <>
                          <td className="py-3 px-3 text-right font-medium text-slate-600 whitespace-nowrap">
                            {formatQuoteMoney(item.unitPriceExclVat, currency)}
                          </td>
                          {showVatCol && (
                            <td className="py-3 px-2 text-center text-slate-400 font-semibold">
                              %{item.vatRate ?? 20}
                            </td>
                          )}
                          <td className="py-3 px-3 text-right font-bold text-slate-900 whitespace-nowrap">
                            {formatQuoteMoney(item.lineSubtotalExclVat, currency)}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* SAĞ ALT TOPLAM KUTUSU (Sadece Fiyatlı Görünümde — Görsel-6) */}
          {showPrices && (
            <div className="mt-6 flex justify-end">
              <div className="w-full sm:w-[330px] rounded-xl border border-slate-200 bg-slate-50 overflow-hidden shadow-xs">
                <div className="px-4 py-2.5 flex items-center justify-between text-xs border-b border-slate-200">
                  <span className="text-slate-500 font-medium">Ara Toplam:</span>
                  <span className="font-semibold text-slate-700">
                    {formatQuoteMoney(quote.subtotal, currency)}
                  </span>
                </div>
                {quote.totalDiscount > 0.009 && (
                  <div className="px-4 py-2.5 flex items-center justify-between text-xs border-b border-slate-200">
                    <span className="text-slate-500 font-medium">İskonto Toplamı:</span>
                    <span className="font-semibold text-rose-600">
                      -{formatQuoteMoney(quote.totalDiscount, currency)}
                    </span>
                  </div>
                )}
                {quote.showVat && (
                  <div className="px-4 py-2.5 flex items-center justify-between text-xs border-b border-slate-200">
                    <span className="text-slate-500 font-medium">Hesaplanan KDV:</span>
                    <span className="font-semibold text-slate-700">
                      {formatQuoteMoney(quote.totalVat, currency)}
                    </span>
                  </div>
                )}
                <div className="px-4 py-3.5 flex items-center justify-between text-white bg-gradient-to-r from-slate-900 via-sky-950 to-sky-600">
                  <span className="text-xs font-bold leading-tight uppercase">
                    GENEL TOPLAM
                    {quote.showVat ? (
                      <>
                        <br />
                        (KDV DAHİL):
                      </>
                    ) : (
                      ':'
                    )}
                  </span>
                  <span className="text-base sm:text-lg font-extrabold tracking-tight">
                    {formatQuoteMoney(
                      quote.showVat ? quote.grandTotal : quote.subtotal,
                      currency
                    )}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* BELGE ALTI SEÇİLİ KOŞULLAR VE ÖZEL NOT */}
          {(activeClauses.length > 0 || quote.extraNote?.trim()) && (
            <div className="mt-8 pt-4 border-t border-slate-200 text-xs text-slate-600 space-y-1.5">
              <div className="font-bold text-slate-800 uppercase tracking-wide text-[11px] mb-2">
                Teklif Koşulları ve Bilgilendirme Notları
              </div>
              {activeClauses.map((cl) => (
                <div key={cl.id} className="leading-relaxed">
                  <span className="font-bold text-slate-700">• {cl.title}:</span>{' '}
                  <span>{cl.content}</span>
                </div>
              ))}
              {quote.extraNote?.trim() && (
                <div className="pt-1 font-semibold text-slate-800">
                  Not: {quote.extraNote.trim()}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
