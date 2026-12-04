import { db } from '../db';
import type { QuoteClause, QuoteItem, QuoteRecord, ServerConfig } from '../types';
import {
  buildSqlHeaders,
  getEffectiveCompanyCode,
  isDemoMode,
  resolveApiBaseUrlAsync,
} from './apiService';

const LOGO_CACHE_PREFIX = 'polatlar_company_logo_v1::';
const CLAUSE_TPL_PREFIX = 'polatlar_quote_clauses_v1::';

export const DEFAULT_QUOTE_CLAUSES: QuoteClause[] = [
  {
    id: 'odeme-1',
    title: 'Ödeme Koşulları',
    content:
      '%50 sipariş onayında avans, kalan %50 bakiye ürün ve hizmet teslimatında nakit veya banka havalesi ile tahsil edilir.',
    selected: true,
  },
  {
    id: 'odeme-2',
    title: 'Ödeme Koşulları (Peşin / Kredi Kartı)',
    content:
      'Ödeme sipariş tesliminde peşin, banka havalesi/EFT veya kredi kartı tek çekim olarak tahsil edilir.',
    selected: false,
  },
  {
    id: 'teslimat',
    title: 'Teslimat Koşulları',
    content:
      'Ürünlerin teslimatı firmamız sevkiyat ekibi tarafından müşteri adresine eksiksiz olarak gerçekleştirilir.',
    selected: true,
  },
  {
    id: 'termin',
    title: 'Termin Tarihi',
    content:
      'Sipariş onayını takip eden 1 - 3 iş günü içerisinde sevkiyat ve teslimat tamamlanacaktır.',
    selected: true,
  },
  {
    id: 'gecerlilik',
    title: 'Teklif Geçerlilik Süresi',
    content:
      'İşbu fiyat teklifi düzenlenme tarihinden itibaren 7 (yedi) takvim günü süreyle geçerlidir. Döviz kurlarındaki ve üretici fiyatlarındaki olası değişimler saklıdır.',
    selected: true,
  },
  {
    id: 'garanti',
    title: 'Garanti ve İade Koşulları',
    content:
      'Teklif kapsamındaki tüm ürünler orijinal ambalajında ve üretici/distribütör garantisi altındadır.',
    selected: true,
  },
];

export function recalculateQuoteItems(
  rawItems: QuoteItem[],
  showVat: boolean
): {
  items: QuoteItem[];
  subtotal: number;
  totalDiscount: number;
  totalVat: number;
  grandTotal: number;
} {
  let grossSubtotalExcl = 0;
  let totalDiscountExcl = 0;
  let netSubtotalExcl = 0;
  let totalVat = 0;

  const items = rawItems.map((it) => {
    const qty = Math.max(0.01, Number(Number(it.quantity || 1).toFixed(4)));
    const vatRate = showVat ? Math.min(100, Math.max(0, Number(it.vatRate ?? 20))) : 0;
    const vatMult = 1 + vatRate / 100;
    const disc = Math.min(99.99, Math.max(0, Number(it.discountPercent || 0)));
    const unitExcl = Math.max(0, Number(Number(it.unitPriceExclVat || 0).toFixed(4)));
    const unitIncl = Number((unitExcl * vatMult).toFixed(2));

    const grossLineExcl = unitExcl * qty;
    const discLineExcl = grossLineExcl * (disc / 100);
    const netLineExcl = Number((grossLineExcl - discLineExcl).toFixed(2));
    const lineVat = showVat ? Number((netLineExcl * (vatRate / 100)).toFixed(2)) : 0;
    const lineIncl = Number((netLineExcl + lineVat).toFixed(2));

    grossSubtotalExcl += grossLineExcl;
    totalDiscountExcl += discLineExcl;
    netSubtotalExcl += netLineExcl;
    totalVat += lineVat;

    return {
      ...it,
      quantity: qty,
      vatRate: Number(it.vatRate ?? 20),
      discountPercent: disc,
      unitPriceExclVat: unitExcl,
      unitPriceInclVat: unitIncl,
      lineSubtotalExclVat: netLineExcl,
      lineVatAmount: lineVat,
      lineTotalInclVat: lineIncl,
    };
  });

  const subtotal = Number(netSubtotalExcl.toFixed(2));
  const totalDiscount = Number(totalDiscountExcl.toFixed(2));
  const vatRounded = Number(totalVat.toFixed(2));
  const grandTotal = Number((subtotal + vatRounded).toFixed(2));

  return {
    items,
    subtotal,
    totalDiscount,
    totalVat: vatRounded,
    grandTotal,
  };
}

export async function compressImageFileToDataUrl(
  file: File,
  maxWidth = 480,
  mimeType: 'image/png' | 'image/jpeg' = 'image/png'
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const ratio = Math.min(1, maxWidth / Math.max(img.width, 1));
        const w = Math.max(1, Math.round(img.width * ratio));
        const h = Math.max(1, Math.round(img.height * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        if (mimeType === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(
          mimeType === 'image/png'
            ? canvas.toDataURL('image/png')
            : canvas.toDataURL('image/jpeg', 0.86)
        );
      };
      img.onerror = () => reject(new Error('Görsel okunamadı.'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(new Error('Dosya okunamadı.'));
    reader.readAsDataURL(file);
  });
}

export const quoteService = {
  getCachedCompanyLogo(companyCode?: string): string | null {
    if (typeof window === 'undefined') return null;
    const key = `${LOGO_CACHE_PREFIX}${(companyCode || '01').trim().toUpperCase()}`;
    return localStorage.getItem(key) || null;
  },

  async fetchCompanyLogo(config: ServerConfig): Promise<string | null> {
    const companyCode = getEffectiveCompanyCode(config);
    const localLogo = this.getCachedCompanyLogo(companyCode);
    if (isDemoMode(config) || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      return localLogo;
    }
    try {
      const baseUrl = await resolveApiBaseUrlAsync(config, true);
      const res = await fetch(
        `${baseUrl}/company-logo?company=${encodeURIComponent(companyCode)}`,
        { headers: { ...buildSqlHeaders(config) } }
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.logo) {
          localStorage.setItem(`${LOGO_CACHE_PREFIX}${companyCode}`, String(data.logo));
          return String(data.logo);
        }
      }
    } catch {
      // ignore offline
    }
    return localLogo;
  },

  async saveCompanyLogo(config: ServerConfig, logoDataUrl: string | null): Promise<void> {
    const companyCode = getEffectiveCompanyCode(config);
    const key = `${LOGO_CACHE_PREFIX}${companyCode}`;
    if (logoDataUrl) {
      try {
        localStorage.setItem(key, logoDataUrl);
      } catch {
        // ignore storage quota
      }
    } else {
      localStorage.removeItem(key);
    }

    if (!isDemoMode(config) && (typeof navigator === 'undefined' || navigator.onLine)) {
      try {
        const baseUrl = await resolveApiBaseUrlAsync(config, true);
        await fetch(`${baseUrl}/company-logo`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildSqlHeaders(config),
          },
          body: JSON.stringify({
            companyCode,
            logo: logoDataUrl || '',
          }),
        });
      } catch {
        // ignore offline
      }
    }
  },

  getClauseTemplates(companyCode?: string): QuoteClause[] {
    if (typeof window === 'undefined') return DEFAULT_QUOTE_CLAUSES.map((c) => ({ ...c }));
    const key = `${CLAUSE_TPL_PREFIX}${(companyCode || '01').trim().toUpperCase()}`;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // ignore
    }
    return DEFAULT_QUOTE_CLAUSES.map((c) => ({ ...c }));
  },

  saveClauseTemplates(companyCode: string | undefined, clauses: QuoteClause[]): void {
    if (typeof window === 'undefined') return;
    const key = `${CLAUSE_TPL_PREFIX}${(companyCode || '01').trim().toUpperCase()}`;
    try {
      localStorage.setItem(key, JSON.stringify(clauses));
    } catch {
      // ignore
    }
  },

  async generateNextQuoteNo(companyCode?: string): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `TKL-${year}-`;
    const cCode = (companyCode || '01').trim().toUpperCase();
    const all = await db.quotes.toArray();
    let maxNum = 0;
    for (const q of all) {
      if (q.companyCode && q.companyCode.toUpperCase() !== cCode && cCode !== '01') continue;
      if (q.quoteNo && q.quoteNo.toUpperCase().startsWith(prefix)) {
        const num = parseInt(q.quoteNo.slice(prefix.length), 10);
        if (!isNaN(num) && num > maxNum) maxNum = num;
      }
    }
    return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
  },

  async pullQuotesFromServer(config: ServerConfig): Promise<void> {
    if (isDemoMode(config) || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    const companyCode = getEffectiveCompanyCode(config);
    try {
      const baseUrl = await resolveApiBaseUrlAsync(config, true);
      const res = await fetch(
        `${baseUrl}/quotes?company=${encodeURIComponent(companyCode)}`,
        { headers: { ...buildSqlHeaders(config) } }
      );
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data?.quotes)) return;

      await db.transaction('rw', db.quotes, async () => {
        const localAll = await db.quotes.toArray();
        const remoteKeys = new Set<string>();
        for (const rem of data.quotes as QuoteRecord[]) {
          if (!rem?.quoteNo) continue;
          remoteKeys.add(`${(rem.companyCode || companyCode).toUpperCase()}::${rem.quoteNo.toUpperCase()}`);
        }

        // ERP12 Masaüstü'nden daha önce çekilmiş veya silinmiş eski senkronize teklifleri yerel önbellekten temizle
        const staleIds: number[] = [];
        const byNo = new Map<string, QuoteRecord>();
        for (const lq of localAll) {
          const lComp = (lq.companyCode || companyCode).toUpperCase();
          const k = `${lComp}::${lq.quoteNo.toUpperCase()}`;
          if (
            lq.syncStatus === 'synced' &&
            lComp === companyCode.toUpperCase() &&
            !remoteKeys.has(k) &&
            lq.id
          ) {
            staleIds.push(lq.id);
            continue;
          }
          byNo.set(k, lq);
        }
        if (staleIds.length > 0) {
          await db.quotes.bulkDelete(staleIds);
        }

        for (const rem of data.quotes as QuoteRecord[]) {
          if (!rem?.quoteNo) continue;
          const k = `${(rem.companyCode || companyCode).toUpperCase()}::${rem.quoteNo.toUpperCase()}`;
          const existing = byNo.get(k);
          const mergedRem: QuoteRecord = {
            ...rem,
            companyCode: rem.companyCode || companyCode,
            syncStatus: rem.syncStatus || 'synced',
            erpDocNo: rem.erpDocNo || rem.quoteNo,
          };
          if (existing?.id) {
            if (
              existing.syncStatus !== 'pending' &&
              (!existing.updatedAt || !rem.updatedAt || rem.updatedAt >= existing.updatedAt)
            ) {
              await db.quotes.update(existing.id, { ...mergedRem, id: existing.id });
            } else if (existing.syncStatus !== 'pending' && !existing.erpDocNo) {
              await db.quotes.update(existing.id, {
                syncStatus: 'synced',
                erpDocNo: mergedRem.erpDocNo,
              });
            }
          } else {
            await db.quotes.add(mergedRem);
          }
        }
      });
    } catch {
      // ignore offline
    }
  },

  async saveQuote(quote: QuoteRecord, config: ServerConfig): Promise<QuoteRecord> {
    const companyCode = (quote.companyCode || getEffectiveCompanyCode(config)).toUpperCase();
    const nowIso = new Date().toISOString();
    const normalized: QuoteRecord = {
      ...quote,
      companyCode,
      syncStatus: isDemoMode(config) ? 'synced' : 'pending',
      createdAt: quote.createdAt || nowIso,
      updatedAt: nowIso,
    };

    const allLocal = await db.quotes.toArray();
    const existing = allLocal.find(
      (q) =>
        (normalized.id && q.id === normalized.id) ||
        (q.companyCode.toUpperCase() === companyCode &&
          q.quoteNo.toUpperCase() === normalized.quoteNo.toUpperCase())
    );

    if (existing?.id) {
      await db.quotes.update(existing.id, { ...normalized, id: existing.id });
      normalized.id = existing.id;
    } else {
      const newId = await db.quotes.add(normalized);
      normalized.id = newId;
    }

    if (!isDemoMode(config) && (typeof navigator === 'undefined' || navigator.onLine)) {
      try {
        const baseUrl = await resolveApiBaseUrlAsync(config, true);
        const res = await fetch(`${baseUrl}/quotes`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildSqlHeaders(config),
          },
          body: JSON.stringify({ quote: normalized }),
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (data?.success && normalized.id) {
            normalized.syncStatus = 'synced';
            normalized.erpDocNo = String(data.erpDocNo || normalized.quoteNo);
            await db.quotes.update(normalized.id, {
              syncStatus: 'synced',
              erpDocNo: normalized.erpDocNo,
            });
          }
        }
      } catch {
        // Çevrimdışıysa 'pending' olarak kalır; sonraki senkronizasyonda ERP12'ye gönderilir
      }
    }

    return normalized;
  },

  async pushPendingQuotesToERP(config: ServerConfig): Promise<void> {
    if (isDemoMode(config) || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    try {
      const all = await db.quotes.toArray();
      const pendings = all.filter(
        (q) => q.syncStatus === 'pending' || q.syncStatus === 'failed'
      );
      if (pendings.length === 0) return;

      const baseUrl = await resolveApiBaseUrlAsync(config, true);
      for (const pq of pendings) {
        try {
          const res = await fetch(`${baseUrl}/quotes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...buildSqlHeaders(config),
            },
            body: JSON.stringify({ quote: pq }),
          });
          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (data?.success && pq.id) {
              await db.quotes.update(pq.id, {
                syncStatus: 'synced',
                erpDocNo: String(data.erpDocNo || pq.quoteNo),
              });
            }
          }
        } catch {
          // ignore individual failure
        }
      }
    } catch {
      // ignore
    }
  },

  async deleteQuote(quote: QuoteRecord, config: ServerConfig): Promise<void> {
    if (quote.id) {
      await db.quotes.delete(quote.id);
    }
    const companyCode = (quote.companyCode || getEffectiveCompanyCode(config)).toUpperCase();
    if (!isDemoMode(config) && (typeof navigator === 'undefined' || navigator.onLine)) {
      try {
        const baseUrl = await resolveApiBaseUrlAsync(config, true);
        await fetch(
          `${baseUrl}/quotes/${encodeURIComponent(quote.quoteNo)}?company=${encodeURIComponent(companyCode)}`,
          {
            method: 'DELETE',
            headers: { ...buildSqlHeaders(config) },
          }
        );
      } catch {
        // ignore offline
      }
    }
  },
};
