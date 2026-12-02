import type { CompanyIssuerInfo, QuoteCurrency, QuoteItem, QuoteRecord } from '../types';
import { resolveMediaAssetUrl } from '../services/apiService';

const A4_CANVAS_W = 1240;
const A4_CANVAS_H = 1754;
const PDF_PAGE_W = 595.28;
const PDF_PAGE_H = 841.89;

const imageElementCache = new Map<string, HTMLImageElement>();
const pendingFetchSet = new Set<string>();

export function getCurrencySymbol(currency?: QuoteCurrency): string {
  if (currency === 'USD') return '$';
  if (currency === 'EUR') return '€';
  return '₺';
}

export function formatQuoteMoney(amount: number, currency: QuoteCurrency = 'TRY'): string {
  const num = Number.isFinite(amount) ? amount : 0;
  const formatted = num.toLocaleString('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${formatted} ${getCurrencySymbol(currency)}`;
}

export function formatQuoteDateTR(yyyyMmDd?: string): string {
  if (!yyyyMmDd) return '';
  const clean = yyyyMmDd.trim().slice(0, 10);
  const parts = clean.split('-');
  if (parts.length === 3) {
    return `${parts[2]}.${parts[1]}.${parts[0]}`;
  }
  return yyyyMmDd;
}

function cacheImageFromDataOrSafeUrl(key: string, dataOrSafeUrl: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (!dataOrSafeUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      imageElementCache.set(key, img);
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = dataOrSafeUrl;
  });
}

export async function preloadSingleImageForQuote(rawUrl?: string | null): Promise<HTMLImageElement | null> {
  if (!rawUrl || !rawUrl.trim()) return null;
  const key = rawUrl.trim();
  const cached = imageElementCache.get(key);
  if (cached && cached.complete && cached.naturalWidth > 0) {
    return cached;
  }

  if (key.startsWith('data:')) {
    return cacheImageFromDataOrSafeUrl(key, key);
  }

  const resolved = resolveMediaAssetUrl(key) || key;
  if (pendingFetchSet.has(key)) return null;
  pendingFetchSet.add(key);

  try {
    const resp = await fetch(resolved);
    if (resp.ok) {
      const blob = await resp.blob();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('read error'));
        reader.readAsDataURL(blob);
      });
      if (dataUrl.startsWith('data:image/')) {
        return await cacheImageFromDataOrSafeUrl(key, dataUrl);
      }
    }
  } catch {
    // Fallback to direct crossOrigin Image load
  } finally {
    pendingFetchSet.delete(key);
  }

  return cacheImageFromDataOrSafeUrl(key, resolved);
}

export async function preloadQuoteImages(
  logoDataUrl?: string | null,
  items?: Array<Pick<QuoteItem, 'image'>>
): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  if (logoDataUrl) {
    tasks.push(preloadSingleImageForQuote(logoDataUrl));
  }
  for (const it of items || []) {
    if (it?.image) {
      tasks.push(preloadSingleImageForQuote(it.image));
    }
  }
  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

function getCachedImageSync(rawUrl?: string | null): HTMLImageElement | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  const key = rawUrl.trim();
  const existing = imageElementCache.get(key);
  if (existing && existing.complete && existing.naturalWidth > 0) {
    return existing;
  }
  if (key.startsWith('data:')) {
    const img = new Image();
    img.src = key;
    if (img.complete && img.naturalWidth > 0) {
      imageElementCache.set(key, img);
      return img;
    }
    img.onload = () => {
      imageElementCache.set(key, img);
    };
  }
  return null;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | { tl: number; tr: number; br: number; bl: number }
) {
  const radii =
    typeof r === 'number' ? { tl: r, tr: r, br: r, bl: r } : r;
  ctx.beginPath();
  ctx.moveTo(x + radii.tl, y);
  ctx.lineTo(x + w - radii.tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radii.tr);
  ctx.lineTo(x + w, y + h - radii.br);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radii.br, y + h);
  ctx.lineTo(x + radii.bl, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radii.bl);
  ctx.lineTo(x, y + radii.tl);
  ctx.quadraticCurveTo(x, y, x + radii.tl, y);
  ctx.closePath();
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 8
): string[] {
  const cleaned = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  const paragraphs = cleaned.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
        if (lines.length >= maxLines) break;
      }
    }
    if (lines.length < maxLines) {
      lines.push(current);
    }
    if (lines.length >= maxLines) break;
  }

  return lines.slice(0, maxLines);
}

function drawContainedImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  alignLeft = false
) {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const scale = Math.min(boxW / iw, boxH / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = alignLeft ? boxX : boxX + (boxW - dw) / 2;
  const dy = boxY + (boxH - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
}

function createBlankA4Canvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = A4_CANVAS_W;
  canvas.height = A4_CANVAS_H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, A4_CANVAS_W, A4_CANVAS_H);
  return { canvas, ctx };
}

export function renderQuotePagesToCanvasesSync(
  quote: QuoteRecord,
  issuer: CompanyIssuerInfo,
  logoDataUrl?: string | null,
  modeOverride?: 'priced' | 'unpriced'
): HTMLCanvasElement[] {
  const effectiveMode: 'priced' | 'unpriced' = modeOverride || quote.designMode || 'priced';
  const showPrices = effectiveMode === 'priced';
  const showVatCol = showPrices && quote.showVat;
  const currency = quote.currency || 'TRY';

  const padX = 64;
  const contentW = A4_CANVAS_W - padX * 2; // 1112 px
  const bottomLimit = A4_CANVAS_H - 72;

  const pages: Array<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }> = [];
  let current = createBlankA4Canvas();
  pages.push(current);

  const logoImg = getCachedImageSync(logoDataUrl);

  // --- SAYFA 1 ÜST KURUMSAL BAŞLIK (GÖRSEL-6 KIRMIZI + SARI + YEŞİL + MAVİ ALANLAR) ---
  const drawFirstPageHeader = (ctx: CanvasRenderingContext2D): number => {
    const topY = 58;

    // 1) SOL ÜST (KIRMIZI ALAN): FİRMA LOGOSU + TABELA / MARKA İSMİ
    const logoBoxW = 360;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padX, topY);
    ctx.lineTo(padX + logoBoxW, topY);
    ctx.stroke();

    if (logoImg) {
      drawContainedImage(ctx, logoImg, padX, topY + 12, logoBoxW, 112, true);
    } else {
      const brandLabel = (issuer.brandName || issuer.legalName || 'FİRMA LOGOSU').trim();
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 30px "Inter", "Segoe UI", Arial, sans-serif';
      const brandLines = wrapCanvasLines(ctx, brandLabel, logoBoxW, 2);
      brandLines.forEach((ln, idx) => {
        ctx.fillText(ln, padX, topY + 58 + idx * 36);
      });
    }

    const logoRuleBottomY = topY + 136;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padX, logoRuleBottomY);
    ctx.lineTo(padX + logoBoxW, logoRuleBottomY);
    ctx.stroke();

    const shortBrand = (issuer.brandName || issuer.legalName || '').trim().toUpperCase();
    if (shortBrand) {
      ctx.fillStyle = '#475569';
      ctx.font = '600 17px "Inter", "Segoe UI", Arial, sans-serif';
      const subBrand = wrapCanvasLines(ctx, shortBrand, logoBoxW, 1)[0] || '';
      ctx.fillText(subBrand, padX, logoRuleBottomY + 30);
    }

    // 2) SAĞ ÜST (SARI ALAN): AKTİF FİRMA BİLGİLERİ
    const rightColX = A4_CANVAS_W - padX - 430;
    const rightColW = 430;
    let ry = topY + 18;

    const firmLegal = (issuer.legalName || issuer.brandName || 'FİRMA ÜNVANI').trim();
    ctx.fillStyle = '#334155';
    ctx.font = '700 18px "Inter", "Segoe UI", Arial, sans-serif';
    const legalLines = wrapCanvasLines(ctx, firmLegal, rightColW, 2);
    for (const ln of legalLines) {
      ctx.fillText(ln, rightColX, ry);
      ry += 25;
    }

    ctx.fillStyle = '#64748b';
    ctx.font = '400 15px "Inter", "Segoe UI", Arial, sans-serif';

    const addrParts = [
      issuer.address?.trim(),
      [issuer.district?.trim(), issuer.city?.trim()].filter(Boolean).join(' / '),
    ].filter(Boolean);
    if (addrParts.length > 0) {
      const addrLines = wrapCanvasLines(ctx, addrParts.join(' - '), rightColW, 2);
      for (const ln of addrLines) {
        ctx.fillText(ln, rightColX, ry);
        ry += 22;
      }
    }
    if (issuer.phone?.trim()) {
      ctx.fillText(`Gsm / Tel : ${issuer.phone.trim()}`, rightColX, ry);
      ry += 22;
    }
    if (issuer.web?.trim()) {
      ctx.fillText(`Web : ${issuer.web.trim()}`, rightColX, ry);
      ry += 22;
    }
    if (issuer.email?.trim()) {
      ctx.fillText(`e-Mail : ${issuer.email.trim()}`, rightColX, ry);
      ry += 22;
    }
    if (issuer.taxOffice?.trim()) {
      ctx.fillText(`Vergi Dairesi : ${issuer.taxOffice.trim()}`, rightColX, ry);
      ry += 22;
    }
    if (issuer.taxNumber?.trim()) {
      ctx.fillText(`VKN : ${issuer.taxNumber.trim()}`, rightColX, ry);
      ry += 22;
    }

    // 3) SAĞDA "Teklif" BAŞLIĞI + YATAY ÇİZGİ
    const dividerY = Math.max(logoRuleBottomY + 78, ry + 36);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '400 34px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(showPrices ? 'Teklif' : 'Ürün Listesi / Teklif', A4_CANVAS_W - padX, dividerY - 14);
    ctx.textAlign = 'left';

    if (quote.title?.trim()) {
      ctx.fillStyle = '#475569';
      ctx.font = '600 16px "Inter", "Segoe UI", Arial, sans-serif';
      const tLine = wrapCanvasLines(ctx, quote.title.trim(), 680, 1)[0] || '';
      ctx.fillText(tLine, padX, dividerY - 14);
    }

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padX, dividerY);
    ctx.lineTo(A4_CANVAS_W - padX, dividerY);
    ctx.stroke();

    // 4) SOL ORTA (YEŞİL ALAN): TEKLİF VERİLEN CARİ BİLGİLERİ
    let cy = dividerY + 36;
    const custMaxW = 600;
    ctx.fillStyle = '#1e293b';
    ctx.font = '700 20px "Inter", "Segoe UI", Arial, sans-serif';
    const custLines = wrapCanvasLines(
      ctx,
      quote.customerName?.trim() || 'MÜŞTERİ / CARİ ÜNVANI',
      custMaxW,
      2
    );
    for (const ln of custLines) {
      ctx.fillText(ln, padX, cy);
      cy += 27;
    }

    ctx.fillStyle = '#475569';
    ctx.font = '500 15px "Inter", "Segoe UI", Arial, sans-serif';
    if (quote.contactPerson?.trim()) {
      ctx.fillText(`İlgili : ${quote.contactPerson.trim()}`, padX, cy);
      cy += 23;
    }
    if (quote.customerAddress?.trim()) {
      const cAddr = wrapCanvasLines(ctx, quote.customerAddress.trim(), custMaxW, 2);
      for (const ln of cAddr) {
        ctx.fillText(ln, padX, cy);
        cy += 22;
      }
    }
    if (quote.customerPhone?.trim()) {
      ctx.fillText(`Tel : ${quote.customerPhone.trim()}`, padX, cy);
      cy += 22;
    }
    if (quote.customerTaxInfo?.trim()) {
      ctx.fillText(quote.customerTaxInfo.trim(), padX, cy);
      cy += 22;
    }

    // 5) SAĞ ORTA (MAVİ ALAN VE BELGE META): TARİH, BELGE NO, TERMİN/GEÇERLİLİK, HAZIRLAYAN
    // KURAL: preparedBy boş ise HAZIRLAYAN satırı kesinlikle basılmaz!
    let my = dividerY + 34;
    const labelRightX = A4_CANVAS_W - padX - 195;
    const valueLeftX = A4_CANVAS_W - padX - 183;

    const drawMetaRow = (label: string, val: string, boldVal = false) => {
      ctx.fillStyle = '#64748b';
      ctx.font = '600 15px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(`${label} :`, labelRightX, my);

      ctx.fillStyle = boldVal ? '#0f172a' : '#334155';
      ctx.font = boldVal
        ? '700 15px "Inter", "Segoe UI", Arial, sans-serif'
        : '500 15px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'left';
      const clipped = wrapCanvasLines(ctx, val, 185, 1)[0] || val;
      ctx.fillText(clipped, valueLeftX, my);
      my += 28;
    };

    drawMetaRow('TARİH', formatQuoteDateTR(quote.quoteDate));
    drawMetaRow('BELGE NO', quote.quoteNo || '-', true);
    if (quote.validityDate?.trim()) {
      drawMetaRow('TERMİN / GEÇERLİLİK', formatQuoteDateTR(quote.validityDate));
    }
    if (quote.preparedBy && quote.preparedBy.trim().length > 0) {
      drawMetaRow('HAZIRLAYAN', quote.preparedBy.trim());
    }

    return Math.max(cy, my) + 22;
  };

  const drawContinuationHeader = (ctx: CanvasRenderingContext2D): number => {
    let y = 56;
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 18px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.fillText(
      `${issuer.brandName || issuer.legalName || 'Teklif'} — ${quote.customerName || ''}`,
      padX,
      y
    );
    ctx.fillStyle = '#64748b';
    ctx.font = '600 15px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`BELGE NO: ${quote.quoteNo} (Devam Sayfası)`, A4_CANVAS_W - padX, y);
    ctx.textAlign = 'left';

    y += 16;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(A4_CANVAS_W - padX, y);
    ctx.stroke();
    return y + 24;
  };

  // --- MOR ALAN: ÜRÜN TABLOSU BAŞLIĞI ---
  // Priced X koordinatları (contentW = 1112, padX = 64 -> sağ kenar 1176)
  const colIdxX = padX + 26;
  const colImgX = padX + 58;
  const colDescX = padX + 154;
  const colDescW = showPrices ? (showVatCol ? 430 : 510) : 780;
  const colQtyCenterX = showPrices ? (showVatCol ? padX + 650 : padX + 735) : padX + 1020;
  const colUnitRightX = padX + 855;
  const colVatCenterX = padX + 925;
  const colTotalRightX = A4_CANVAS_W - padX - 18;

  const drawTableHeader = (ctx: CanvasRenderingContext2D, y: number): number => {
    const h = 48;
    ctx.fillStyle = '#0f172a';
    drawRoundedRect(ctx, padX, y, contentW, h, 10);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 14px "Inter", "Segoe UI", Arial, sans-serif';
    const textY = y + 29;

    ctx.textAlign = 'center';
    ctx.fillText('#', colIdxX, textY);
    ctx.fillText('GÖRSEL', colImgX + 36, textY);

    ctx.textAlign = 'left';
    ctx.fillText('ÜRÜN / HİZMET AÇIKLAMASI', colDescX, textY);

    ctx.textAlign = 'center';
    ctx.fillText('MİKTAR', colQtyCenterX, textY);

    if (showPrices) {
      ctx.textAlign = 'right';
      ctx.fillText('BİRİM FİYAT', colUnitRightX, textY);
      if (showVatCol) {
        ctx.textAlign = 'center';
        ctx.fillText('KDV', colVatCenterX, textY);
      }
      ctx.textAlign = 'right';
      ctx.fillText('TOPLAM', colTotalRightX, textY);
    }

    ctx.textAlign = 'left';
    return y + h + 6;
  };

  let y = drawFirstPageHeader(current.ctx);
  y = drawTableHeader(current.ctx, y);

  const items = quote.items || [];
  items.forEach((item, idx) => {
    const ctxMeasure = current.ctx;
    ctxMeasure.font = '600 16px "Inter", "Segoe UI", Arial, sans-serif';
    const nameLines = wrapCanvasLines(
      ctxMeasure,
      item.productName?.trim() || 'Ürün / Hizmet Kalemi',
      colDescW,
      3
    );

    ctxMeasure.font = '400 13.5px "Inter", "Segoe UI", Arial, sans-serif';
    const descLines = item.description?.trim()
      ? wrapCanvasLines(ctxMeasure, item.description.trim(), colDescW, 3)
      : [];

    const hasCode = Boolean(item.productCode?.trim());
    const hasDisc = showPrices && Number(item.discountPercent || 0) > 0;

    const textBlockH =
      nameLines.length * 22 +
      (hasCode || hasDisc ? 21 : 0) +
      descLines.length * 19;

    const rowH = Math.max(92, textBlockH + 28);

    if (y + rowH > bottomLimit) {
      current = createBlankA4Canvas();
      pages.push(current);
      y = drawContinuationHeader(current.ctx);
      y = drawTableHeader(current.ctx, y);
    }

    const ctx = current.ctx;
    if (idx % 2 === 1) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(padX, y, contentW, rowH);
    }

    // Alt ayırıcı çizgi
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, y + rowH);
    ctx.lineTo(padX + contentW, y + rowH);
    ctx.stroke();

    const midY = y + rowH / 2 + 5;

    // # Sıra No
    ctx.fillStyle = '#64748b';
    ctx.font = '600 15px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(idx + 1), colIdxX, midY);

    // Görsel Kutusu (72 x 72 px)
    const imgBoxSize = 72;
    const imgBoxY = y + (rowH - imgBoxSize) / 2;
    ctx.fillStyle = '#ffffff';
    drawRoundedRect(ctx, colImgX, imgBoxY, imgBoxSize, imgBoxSize, 10);
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const itemImg = getCachedImageSync(item.image);
    if (itemImg) {
      drawContainedImage(ctx, itemImg, colImgX + 5, imgBoxY + 5, imgBoxSize - 10, imgBoxSize - 10);
    } else {
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 11px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('GÖRSEL', colImgX + imgBoxSize / 2, imgBoxY + 34);
      ctx.fillText('YOK', colImgX + imgBoxSize / 2, imgBoxY + 49);
    }

    // Ürün Adı + Stok Kodu + Açıklama
    ctx.textAlign = 'left';
    let ty = y + (rowH - textBlockH) / 2 + 16;

    ctx.fillStyle = '#0f172a';
    ctx.font = '600 16px "Inter", "Segoe UI", Arial, sans-serif';
    for (const ln of nameLines) {
      ctx.fillText(ln, colDescX, ty);
      ty += 22;
    }

    if (hasCode || hasDisc) {
      ctx.fillStyle = '#0284c7';
      ctx.font = '600 13px "Inter", "Segoe UI", Arial, sans-serif';
      const metaBadges: string[] = [];
      if (hasCode) metaBadges.push(`Stok/Ürün Kodu: ${item.productCode.trim()}`);
      if (hasDisc) metaBadges.push(`İskonto: %${item.discountPercent}`);
      ctx.fillText(metaBadges.join('  •  '), colDescX, ty);
      ty += 20;
    }

    if (descLines.length > 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '400 13.5px "Inter", "Segoe UI", Arial, sans-serif';
      for (const ln of descLines) {
        ctx.fillText(ln, colDescX, ty);
        ty += 19;
      }
    }

    // Miktar + Birim
    const qtyStr = Number.isInteger(item.quantity)
      ? String(item.quantity)
      : Number(item.quantity).toLocaleString('tr-TR', { maximumFractionDigits: 2 });
    ctx.fillStyle = '#334155';
    ctx.font = '600 15px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${qtyStr} ${item.unit || 'Adet'}`, colQtyCenterX, midY);

    // Fiyatlı Mod Sütunları
    if (showPrices) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#475569';
      ctx.font = '500 15.5px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.fillText(formatQuoteMoney(item.unitPriceExclVat, currency), colUnitRightX, midY);

      if (showVatCol) {
        ctx.textAlign = 'center';
        ctx.fillStyle = '#94a3b8';
        ctx.font = '600 14.5px "Inter", "Segoe UI", Arial, sans-serif';
        ctx.fillText(`%${item.vatRate ?? 20}`, colVatCenterX, midY);
      }

      ctx.textAlign = 'right';
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 16px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.fillText(formatQuoteMoney(item.lineSubtotalExclVat, currency), colTotalRightX, midY);
    }

    ctx.textAlign = 'left';
    y += rowH;
  });

  // --- SAĞ ALT TOPLAM KUTUSU (SADECE FİYATLI TASARIMDA - GÖRSEL-6 BİREBİR) ---
  if (showPrices) {
    const hasDiscount = Number(quote.totalDiscount || 0) > 0.009;
    const summaryRowsCount = 1 + (hasDiscount ? 1 : 0) + (quote.showVat ? 1 : 0);
    const topPartH = summaryRowsCount * 42;
    const bannerH = 62;
    const totalBoxH = topPartH + bannerH;
    const boxW = 450;
    const boxX = A4_CANVAS_W - padX - boxW;

    if (y + 28 + totalBoxH > bottomLimit) {
      current = createBlankA4Canvas();
      pages.push(current);
      y = drawContinuationHeader(current.ctx);
    }

    y += 28;
    const ctx = current.ctx;

    // Üst açık gri alan
    ctx.fillStyle = '#f8fafc';
    drawRoundedRect(ctx, boxX, y, boxW, totalBoxH, 12);
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    let sy = y;
    const drawSubRow = (label: string, val: string, isDiscount = false) => {
      ctx.fillStyle = '#64748b';
      ctx.font = '500 15.5px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(label, boxX + 22, sy + 27);

      ctx.fillStyle = isDiscount ? '#dc2626' : '#334155';
      ctx.font = '600 16px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(val, boxX + boxW - 22, sy + 27);

      sy += 42;
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(boxX, sy);
      ctx.lineTo(boxX + boxW, sy);
      ctx.stroke();
    };

    drawSubRow('Ara Toplam:', formatQuoteMoney(quote.subtotal, currency));
    if (hasDiscount) {
      drawSubRow('İskonto Toplamı:', `-${formatQuoteMoney(quote.totalDiscount, currency)}`, true);
    }
    if (quote.showVat) {
      drawSubRow('Hesaplanan KDV:', formatQuoteMoney(quote.totalVat, currency));
    }

    // Alt Koyu Lacivert -> Turkuaz Gradyan GENEL TOPLAM Kutusu (Görsel-6)
    const grad = ctx.createLinearGradient(boxX, sy, boxX + boxW, sy);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(0.55, '#0c2d48');
    grad.addColorStop(1, '#0284c7');
    ctx.fillStyle = grad;
    drawRoundedRect(ctx, boxX, sy, boxW, bannerH, { tl: 0, tr: 0, br: 12, bl: 12 });
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    if (quote.showVat) {
      ctx.font = '700 14.5px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.fillText('GENEL TOPLAM (KDV', boxX + 22, sy + 26);
      ctx.fillText('DAHİL):', boxX + 22, sy + 46);
    } else {
      ctx.font = '700 15.5px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.fillText('GENEL TOPLAM:', boxX + 22, sy + 37);
    }

    ctx.font = '800 21px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(
      formatQuoteMoney(quote.showVat ? quote.grandTotal : quote.subtotal, currency),
      boxX + boxW - 22,
      sy + 39
    );
    ctx.textAlign = 'left';

    y = sy + bannerH;
  }

  // --- BELGE ALTI SEÇİLİ MADDELER VE ÖZEL NOT ---
  const activeClauses = (quote.clauses || []).filter(
    (c) => c.selected && (c.title?.trim() || c.content?.trim())
  );
  const extraNote = quote.extraNote?.trim() || '';

  if (activeClauses.length > 0 || extraNote) {
    if (y + 110 > bottomLimit) {
      current = createBlankA4Canvas();
      pages.push(current);
      y = drawContinuationHeader(current.ctx);
    } else {
      y += 32;
    }

    let ctx = current.ctx;
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 14.5px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.fillText('TEKLİF KOŞULLARI VE BİLGİLENDİRME NOTLARI', padX, y);
    y += 10;

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(padX + contentW, y);
    ctx.stroke();
    y += 22;

    for (const cl of activeClauses) {
      const fullLine = cl.title?.trim()
        ? `${cl.title.trim()}: ${cl.content?.trim() || ''}`
        : cl.content?.trim() || '';
      ctx.font = '400 13.5px "Inter", "Segoe UI", Arial, sans-serif';
      const lines = wrapCanvasLines(ctx, `• ${fullLine}`, contentW - 12, 4);
      const blockH = lines.length * 20 + 8;

      if (y + blockH > bottomLimit) {
        current = createBlankA4Canvas();
        pages.push(current);
        y = drawContinuationHeader(current.ctx) + 10;
        ctx = current.ctx;
      }

      ctx.fillStyle = '#334155';
      ctx.font = '500 13.5px "Inter", "Segoe UI", Arial, sans-serif';
      for (const ln of lines) {
        ctx.fillText(ln, padX + 4, y);
        y += 20;
      }
      y += 6;
    }

    if (extraNote) {
      ctx.font = '500 13.5px "Inter", "Segoe UI", Arial, sans-serif';
      const noteLines = wrapCanvasLines(ctx, `Not: ${extraNote}`, contentW - 12, 5);
      if (y + noteLines.length * 20 > bottomLimit) {
        current = createBlankA4Canvas();
        pages.push(current);
        y = drawContinuationHeader(current.ctx) + 10;
        ctx = current.ctx;
      }
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 13.5px "Inter", "Segoe UI", Arial, sans-serif';
      for (const ln of noteLines) {
        ctx.fillText(ln, padX + 4, y);
        y += 20;
      }
    }
  }

  // Çok sayfalı ise alt kısma sayfa numarası ekle
  if (pages.length > 1) {
    pages.forEach((p, i) => {
      p.ctx.fillStyle = '#94a3b8';
      p.ctx.font = '500 13px "Inter", "Segoe UI", Arial, sans-serif';
      p.ctx.textAlign = 'right';
      p.ctx.fillText(`Sayfa ${i + 1} / ${pages.length}`, A4_CANVAS_W - padX, A4_CANVAS_H - 32);
      p.ctx.textAlign = 'left';
    });
  }

  return pages.map((p) => p.canvas);
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

/**
 * Banka uygulamalarındaki gibi (navigator.share) kullanıcı tıklama anında (User Gesture)
 * %100 SENKRON olarak A4 (çok sayfalı destekli) gerçek PDF 1.4 dosyası üretir.
 */
export function createQuotePdfBlobSync(
  quote: QuoteRecord,
  issuer: CompanyIssuerInfo,
  logoDataUrl?: string | null,
  modeOverride?: 'priced' | 'unpriced'
): Blob {
  const canvases = renderQuotePagesToCanvasesSync(quote, issuer, logoDataUrl, modeOverride);
  const pageCount = canvases.length;

  const encoder = new TextEncoder();
  const chunks: BlobPart[] = [];
  const offsets: number[] = [0];
  let byteLength = 0;

  const pushStr = (str: string) => {
    const arr = encoder.encode(str);
    chunks.push(arr as unknown as BlobPart);
    byteLength += arr.byteLength;
  };

  const pushBytes = (arr: Uint8Array) => {
    chunks.push(arr as unknown as BlobPart);
    byteLength += arr.byteLength;
  };

  const startObj = (id: number) => {
    offsets[id] = byteLength;
    pushStr(`${id} 0 obj\n`);
  };

  const endObj = () => {
    pushStr('\nendobj\n');
  };

  pushStr('%PDF-1.4\n');
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // 1: Catalog
  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  // 2: Pages
  const kidsRefs = canvases.map((_, idx) => `${3 + idx * 3} 0 R`).join(' ');
  startObj(2);
  pushStr(`<< /Type /Pages /Kids [${kidsRefs}] /Count ${pageCount} >>`);
  endObj();

  canvases.forEach((canvas, idx) => {
    const pageObjId = 3 + idx * 3;
    const imgObjId = pageObjId + 1;
    const contentObjId = pageObjId + 2;

    const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.93);
    const jpegBytes = dataUrlToUint8Array(jpegDataUrl);

    // Page Object
    startObj(pageObjId);
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE_W} ${PDF_PAGE_H}] /Resources << /ProcSet [/PDF /ImageC] /XObject << /Im${idx} ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>`
    );
    endObj();

    // Image XObject
    startObj(imgObjId);
    pushStr(
      `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`
    );
    pushBytes(jpegBytes);
    pushStr('\nendstream');
    endObj();

    // Content Stream
    const contentStream = `q\n${PDF_PAGE_W} 0 0 ${PDF_PAGE_H} 0 0 cm\n/Im${idx} Do\nQ`;
    const contentBytes = encoder.encode(contentStream);
    startObj(contentObjId);
    pushStr(`<< /Length ${contentBytes.byteLength} >>\nstream\n`);
    pushBytes(contentBytes);
    pushStr('\nendstream');
    endObj();
  });

  const totalObjSize = 3 + pageCount * 3;
  const xrefOffset = byteLength;
  pushStr(`xref\n0 ${totalObjSize}\n0000000000 65535 f \n`);
  for (let i = 1; i < totalObjSize; i++) {
    const off = String(offsets[i] || 0).padStart(10, '0');
    pushStr(`${off} 00000 n \n`);
  }

  pushStr(`trailer\n<< /Size ${totalObjSize} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(chunks, { type: 'application/pdf' });
}

export function buildQuoteFileName(
  quote: QuoteRecord,
  modeOverride?: 'priced' | 'unpriced'
): string {
  const effectiveMode = modeOverride || quote.designMode || 'priced';
  const safeNo = (quote.quoteNo || 'TEKLIF').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeCust = (quote.customerName || 'CARI')
    .trim()
    .slice(0, 28)
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ_-]/g, '');
  const suffix = effectiveMode === 'unpriced' ? 'Fiyatsiz_Liste' : 'Teklif';
  return `${safeNo}_${safeCust || 'Musteri'}_${suffix}.pdf`;
}

export function downloadQuotePdf(
  quote: QuoteRecord,
  issuer: CompanyIssuerInfo,
  logoDataUrl?: string | null,
  modeOverride?: 'priced' | 'unpriced'
): string {
  const blob = createQuotePdfBlobSync(quote, issuer, logoDataUrl, modeOverride);
  const fileName = buildQuoteFileName(quote, modeOverride);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  return fileName;
}

/**
 * Bankalardaki dekont/PDF paylaşım sistemi gibi:
 * 1) HTTPS / Mobil / Localhost ortamında tıklama anında doğrudan işletim sisteminin Paylaş menüsünü
 *    yalnızca gerçek .PDF dosyası ekli olarak açar (metin mesajı göndermez).
 * 2) Düz HTTP (örn. http://81.213.219.69:4000) ortamında tarayıcı HTTP üzerinde navigator.share'i
 *    kapattığı için güvenli HTTPS paylaşım köprüsü penceresini (plasiyer.vercel.app/pdf-paylas.html)
 *    senkron açarak aynı gerçek .PDF dosya paylaşım menüsünü devreye sokar.
 */
export async function shareQuotePdfDirectly(
  quote: QuoteRecord,
  issuer: CompanyIssuerInfo,
  logoDataUrl?: string | null,
  modeOverride?: 'priced' | 'unpriced'
): Promise<{ sharedNatively: boolean; fileName: string; aborted?: boolean }> {
  const canvases = renderQuotePagesToCanvasesSync(quote, issuer, logoDataUrl, modeOverride);
  const pdfBlob = createQuotePdfBlobSync(quote, issuer, logoDataUrl, modeOverride);
  const fileName = buildQuoteFileName(quote, modeOverride);
  const pdfFile = new File([pdfBlob], fileName, {
    type: 'application/pdf',
    lastModified: Date.now(),
  });

  // 1) Doğrudan Yerel Sistem Paylaşım Menüsü (HTTPS / localhost)
  // ÖNEMLİ: WhatsApp'ın dosyayı metne çevirmemesi için yalnızca { files: [pdfFile] } gönderilir!
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [pdfFile] }))
  ) {
    try {
      await navigator.share({
        files: [pdfFile],
      });
      return { sharedNatively: true, fileName };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { sharedNatively: false, fileName, aborted: true };
      }
    }
  }

  // 2) Düz HTTP (örn. http://81.213.219.69:4000) üzerindeyken Güvenli HTTPS Paylaşım Köprüsünü Aç
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    const w = 440;
    const h = 420;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    const bridgeUrl = 'https://plasiyer.vercel.app/pdf-paylas.html';
    const bridgeWin = window.open(
      bridgeUrl,
      'PolatlarPdfShareBridge',
      `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=no`
    );

    if (bridgeWin) {
      const pdfBuffer = await pdfBlob.arrayBuffer();
      let pngBuffer: ArrayBuffer | null = null;
      if (canvases[0]) {
        const pngBytes = dataUrlToUint8Array(canvases[0].toDataURL('image/png'));
        pngBuffer = pngBytes.buffer.slice(
          pngBytes.byteOffset,
          pngBytes.byteOffset + pngBytes.byteLength
        ) as ArrayBuffer;
      }

      let delivered = false;
      const sendPayload = () => {
        if (delivered || bridgeWin.closed) return;
        try {
          bridgeWin.postMessage(
            {
              type: 'POLATLAR_PDF_BRIDGE_PAYLOAD',
              pdfBuffer,
              pngBuffer,
              fileName,
              title: `${quote.quoteNo} • ${quote.customerName}`,
            },
            'https://plasiyer.vercel.app'
          );
        } catch {
          // ignore before origin ready
        }
      };

      const onBridgeMessage = (ev: MessageEvent) => {
        if (ev.source === bridgeWin && ev.data?.type === 'POLATLAR_PDF_BRIDGE_READY') {
          sendPayload();
          delivered = true;
          window.removeEventListener('message', onBridgeMessage);
        }
      };

      window.addEventListener('message', onBridgeMessage);
      setTimeout(sendPayload, 450);
      setTimeout(sendPayload, 1200);
      setTimeout(() => window.removeEventListener('message', onBridgeMessage), 10000);

      return { sharedNatively: true, fileName };
    }
  }

  // 3) Son çare: metin mesajı açmak yerine doğrudan PDF dosyasını indir
  const url = URL.createObjectURL(pdfBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 20000);

  return { sharedNatively: false, fileName };
}

export function printQuoteDocument(
  quote: QuoteRecord,
  issuer: CompanyIssuerInfo,
  logoDataUrl?: string | null,
  modeOverride?: 'priced' | 'unpriced'
): void {
  const canvases = renderQuotePagesToCanvasesSync(quote, issuer, logoDataUrl, modeOverride);
  const imgTags = canvases
    .map(
      (c) =>
        `<div class="page"><img src="${c.toDataURL('image/png')}" alt="Teklif Sayfası" /></div>`
    )
    .join('');

  const printWin = window.open('', '_blank', 'width=900,height=1100');
  if (!printWin) {
    // Popup engellendiyse PDF sekmesinde aç
    const blob = createQuotePdfBlobSync(quote, issuer, logoDataUrl, modeOverride);
    const pdfUrl = URL.createObjectURL(blob);
    window.open(pdfUrl, '_blank');
    return;
  }

  printWin.document.open();
  printWin.document.write(`<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>${quote.quoteNo} - ${quote.customerName}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { background: #ffffff; width: 100%; }
    .page {
      width: 210mm;
      height: 297mm;
      page-break-after: always;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      overflow: hidden;
    }
    .page:last-child { page-break-after: auto; }
    .page img { width: 100%; height: 100%; object-fit: contain; display: block; }
  </style>
</head>
<body>
  ${imgTags}
  <script>
    window.onload = function() {
      setTimeout(function() {
        window.focus();
        window.print();
      }, 250);
    };
  </script>
</body>
</html>`);
  printWin.document.close();
}
