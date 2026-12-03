import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  X,
  Download,
  Printer,
  Share2,
  Pencil,
  ImagePlus,
  CheckCircle2,
  FileCheck2,
} from 'lucide-react';
import type { CompanyIssuerInfo, QuoteRecord } from '../types';
import { compressImageFileToDataUrl } from '../services/quoteService';
import {
  downloadQuotePdf,
  preloadQuoteImages,
  printQuoteDocument,
  renderQuotePagesToCanvasesSync,
  shareQuotePdfDirectly,
} from '../utils/quoteExport';

interface QuotePreviewModalProps {
  isOpen: boolean;
  quote: QuoteRecord | null;
  initialMode?: 'priced' | 'unpriced';
  issuer: CompanyIssuerInfo;
  companyLogo: string | null;
  onUploadCompanyLogo?: (dataUrl: string | null) => Promise<void> | void;
  onEdit?: (quote: QuoteRecord) => void;
  onClose: () => void;
}

export const QuotePreviewModal: React.FC<QuotePreviewModalProps> = ({
  isOpen,
  quote,
  initialMode,
  issuer,
  companyLogo,
  onUploadCompanyLogo,
  onEdit,
  onClose,
}) => {
  const [viewMode, setViewMode] = useState<'priced' | 'unpriced'>('priced');
  const [pageDataUrls, setPageDataUrls] = useState<string[]>([]);
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (quote && isOpen) {
      setViewMode(initialMode || quote.designMode || 'priced');
    }
  }, [quote, initialMode, isOpen]);

  // Açıldığı anda görselleri belleğe alıp gerçek A4 PDF sayfalarını üretir
  useEffect(() => {
    if (!isOpen || !quote) return;
    let cancelled = false;
    setIsRendering(true);

    // Önce anlık senkron çizim, ardından görseller yüklendiyse tam net çizim
    try {
      const immediateCanvases = renderQuotePagesToCanvasesSync(
        quote,
        issuer,
        companyLogo,
        viewMode
      );
      setPageDataUrls(immediateCanvases.map((c) => c.toDataURL('image/png')));
    } catch {
      // ignore initial pass
    }

    preloadQuoteImages(companyLogo, quote.items)
      .then(() => {
        if (cancelled) return;
        const canvases = renderQuotePagesToCanvasesSync(quote, issuer, companyLogo, viewMode);
        setPageDataUrls(canvases.map((c) => c.toDataURL('image/png')));
      })
      .finally(() => {
        if (!cancelled) setIsRendering(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, quote, issuer, companyLogo, viewMode]);

  if (!isOpen || !quote) return null;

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
      showFeedback('Firma logosu PDF belgesine eklendi.');
    } catch (err: any) {
      showFeedback(err?.message || 'Logo yüklenemedi.');
    }
  };

  // Cep Bankacılığı Mantığı: Tıklama anında hazır PDF dosyasını işletim sisteminin Paylaş menüsüne (WhatsApp vb.) verir
  const handleNativeShare = async () => {
    const res = await shareQuotePdfDirectly(quote, issuer, companyLogo, viewMode);
    if (!res.aborted) {
      showFeedback(
        res.sharedNatively
          ? `"${res.fileName}" doğrudan paylaşıldı.`
          : `"${res.fileName}" PDF belgesi hazırlandı.`
      );
    }
  };

  const handleDownload = () => {
    const fn = downloadQuotePdf(quote, issuer, companyLogo, viewMode);
    showFeedback(`"${fn}" cihazınıza indirildi.`);
  };

  const handlePrint = () => {
    printQuoteDocument(quote, issuer, companyLogo, viewMode);
  };

  const previewNode = (
    <div className="fixed inset-0 z-[90] w-full max-w-[100vw] h-[100dvh] flex flex-col bg-slate-950/90 backdrop-blur-sm overflow-hidden animate-fadeIn">
      <input
        ref={logoInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleLogoFileChange}
      />

      {/* ÜST SADE BAŞLIK ÇUBUĞU (iPhone Dynamic Island / Saat Güvenli Alan Uyumlu) */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 pt-[calc(env(safe-area-inset-top,0px)+0.625rem)] pb-2.5 sm:py-2.5 shadow-sm">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition active:scale-95"
              title="Geri Dön"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <FileCheck2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  {quote.quoteNo} • PDF Belgesi Hazır
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {quote.customerName}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Fiyatlı / Fiyatsız Hızlı Geçiş */}
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-0.5 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setViewMode('priced')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  viewMode === 'priced'
                    ? 'bg-sky-600 text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                💰 Fiyatlı
              </button>
              <button
                type="button"
                onClick={() => setViewMode('unpriced')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  viewMode === 'unpriced'
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                📋 Fiyatsız
              </button>
            </div>

            {onUploadCompanyLogo && !companyLogo && (
              <button
                type="button"
                onClick={() => logoInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30 text-[11px] font-bold transition"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>Logo Ekle</span>
              </button>
            )}

            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(quote)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 text-[11px] font-bold transition"
                title="Teklifte Düzeltme Yap"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Düzelt</span>
              </button>
            )}

            <button
              type="button"
              onClick={handlePrint}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition"
              title="Yazdır"
            >
              <Printer className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-300 transition"
              title="Kapat"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {statusBanner && (
          <div className="max-w-4xl mx-auto mt-2 flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/25 rounded-xl px-3 py-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusBanner}</span>
          </div>
        )}
      </div>

      {/* ORTA ALAN: HAZIR A4 PDF BELGESİ GÖRÜNTÜLEYİCİ (CEP BANKACILIĞI DEKONT EKRANI GİBİ) */}
      <div className="flex-1 min-h-0 w-full max-w-full overflow-y-auto overflow-x-hidden p-3 sm:p-6 bg-slate-200/95 dark:bg-slate-950">
        <div className="max-w-[780px] mx-auto space-y-4">
          {isRendering && pageDataUrls.length === 0 ? (
            <div className="bg-white rounded-2xl p-12 text-center shadow-xl">
              <div className="w-8 h-8 border-4 border-sky-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
              <p className="text-sm font-bold text-slate-700">PDF Belgesi Hazırlanıyor...</p>
            </div>
          ) : (
            pageDataUrls.map((src, idx) => (
              <div
                key={idx}
                className="bg-white shadow-2xl rounded-xs border border-slate-300 overflow-hidden"
              >
                <img
                  src={src}
                  alt={`${quote.quoteNo} - Sayfa ${idx + 1}`}
                  className="w-full h-auto block select-none"
                />
              </div>
            ))
          )}
        </div>
      </div>

      {/* ALT BANKACILIK AKSİYON ÇUBUĞU: TEK "📤 PAYLAŞ" VE "⬇️ İNDİR" BUTONU (iPhone Home Indicator Uyumlu) */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.875rem)] sm:py-3.5 shadow-[0_-8px_24px_rgba(0,0,0,0.12)]">
        <div className="max-w-xl mx-auto grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={handleNativeShare}
            className="flex items-center justify-center gap-2 py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-sm sm:text-base font-extrabold shadow-md shadow-emerald-600/25 transition active:scale-[0.98]"
          >
            <Share2 className="w-5 h-5" />
            <span>Paylaş</span>
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="flex items-center justify-center gap-2 py-3.5 px-4 rounded-2xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-white border border-slate-200 dark:border-slate-700 text-sm sm:text-base font-extrabold transition active:scale-[0.98]"
          >
            <Download className="w-5 h-5" />
            <span>İndir</span>
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(previewNode, document.body) : previewNode;
};
