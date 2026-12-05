import type {
  CompanyIssuerInfo,
  Customer,
  CustomerHistoryFinancial,
} from '../types';
import { preloadSingleImageForQuote } from './quoteExport';

const A4_W = 1240;
const A4_H = 1754;
const PDF_W = 595.28;
const PDF_H = 841.89;

export interface LedgerPdfOptions {
  customer: Customer;
  issuer: CompanyIssuerInfo;
  financials: CustomerHistoryFinancial[];
  allFinancials?: CustomerHistoryFinancial[];
  selectedYear?: number | 'all';
  searchQuery?: string;
  logoDataUrl?: string | null;
}

interface PreparedLedgerRow {
  dateFormatted: string;
  dueDateFormatted: string;
  transactionType: string;
  subDetail: string;
  docNo: string;
  debit: number;
  credit: number;
  runningBalance: number;
  currency: string;
}

interface CurrencySummary {
  currency: string;
  totalDebit: number;
  totalCredit: number;
  netBalance: number;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function formatLedgerNumber(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  return safe.toLocaleString('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatLedgerBalanceLabel(balance: number): string {
  const safe = round2(balance);
  if (safe > 0.004) {
    return `${formatLedgerNumber(safe)} (B)`;
  }
  if (safe < -0.004) {
    return `${formatLedgerNumber(Math.abs(safe))} (A)`;
  }
  return '0,00';
}

function formatDateTR(iso?: string): string {
  if (!iso) return '-';
  const clean = iso.trim().slice(0, 10);
  const parts = clean.split('-');
  if (parts.length === 3) {
    return `${parts[2]}.${parts[1]}.${parts[0]}`;
  }
  return clean || '-';
}

function formatNowTimestampTR(): string {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `${dd}.${mm}.${yyyy} ${hh}:${min}`;
}

function truncateToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const clean = String(text || '').trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let sliced = clean;
  while (sliced.length > 1 && ctx.measureText(`${sliced}…`).width > maxWidth) {
    sliced = sliced.slice(0, -1);
  }
  return `${sliced}…`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function prepareLedgerData(opts: LedgerPdfOptions): {
  rows: PreparedLedgerRow[];
  summaries: CurrencySummary[];
  periodLabel: string;
} {
  const { financials, allFinancials, selectedYear = 'all', searchQuery = '' } = opts;

  // Eskiden yeniye kronolojik sırala (Tarih + Saat + ID)
  const sortedAsc = [...financials].sort((a, b) => {
    const cmp = `${a.date || ''} ${a.time || '00:00'}`.localeCompare(
      `${b.date || ''} ${b.time || '00:00'}`
    );
    if (cmp !== 0) return cmp;
    return String(a.id).localeCompare(String(b.id));
  });

  const carryByCurrency = new Map<string, number>();
  if (
    selectedYear !== 'all' &&
    !searchQuery.trim() &&
    Array.isArray(allFinancials) &&
    allFinancials.length > 0
  ) {
    for (const fn of allFinancials) {
      if (fn.year && fn.year < selectedYear) {
        const curr = (fn.currency || 'TRY').toUpperCase();
        const prev = carryByCurrency.get(curr) || 0;
        carryByCurrency.set(curr, round2(prev + (fn.debit || 0) - (fn.credit || 0)));
      }
    }
  }

  const rows: PreparedLedgerRow[] = [];
  const runningMap = new Map<string, number>();
  const totalsMap = new Map<string, { debit: number; credit: number }>();

  // Önceki yıldan devreden bakiye varsa ilk satır olarak ekle
  for (const [curr, carryBal] of carryByCurrency.entries()) {
    if (Math.abs(carryBal) >= 0.01) {
      const carryDebit = carryBal > 0 ? carryBal : 0;
      const carryCredit = carryBal < 0 ? Math.abs(carryBal) : 0;
      const startIso = `${selectedYear}-01-01`;
      runningMap.set(curr, carryBal);
      totalsMap.set(curr, { debit: carryDebit, credit: carryCredit });
      rows.push({
        dateFormatted: formatDateTR(startIso),
        dueDateFormatted: formatDateTR(startIso),
        transactionType: 'Önceki Dönemden Devir',
        subDetail: '',
        docNo: 'DEVİR',
        debit: carryDebit,
        credit: carryCredit,
        runningBalance: carryBal,
        currency: curr,
      });
    }
  }

  for (const fn of sortedAsc) {
    const curr = (fn.currency || 'TRY').toUpperCase();
    const debit = round2(fn.debit || 0);
    const credit = round2(fn.credit || 0);
    const nextRun = round2((runningMap.get(curr) || 0) + debit - credit);
    runningMap.set(curr, nextRun);

    const prevTot = totalsMap.get(curr) || { debit: 0, credit: 0 };
    totalsMap.set(curr, {
      debit: round2(prevTot.debit + debit),
      credit: round2(prevTot.credit + credit),
    });

    const subParts: string[] = [];
    if (fn.bankName) subParts.push(fn.bankName);
    else if (fn.counterAccountName) subParts.push(fn.counterAccountName);
    if (fn.installments && fn.installments > 1) {
      subParts.push(`${fn.installments} Taksit`);
    }

    rows.push({
      dateFormatted: formatDateTR(fn.date),
      dueDateFormatted: formatDateTR(fn.dueDate || fn.date),
      transactionType: fn.transactionType || 'Finans İşlemi',
      subDetail: subParts.join(' • '),
      docNo: fn.docNo || '-',
      debit,
      credit,
      runningBalance: nextRun,
      currency: curr,
    });
  }

  const summaries: CurrencySummary[] = Array.from(totalsMap.entries()).map(
    ([currency, t]) => ({
      currency,
      totalDebit: t.debit,
      totalCredit: t.credit,
      netBalance: round2(t.debit - t.credit),
    })
  );

  if (summaries.length === 0) {
    summaries.push({
      currency: 'TRY',
      totalDebit: 0,
      totalCredit: 0,
      netBalance: round2(opts.customer.balance || 0),
    });
  }

  let periodLabel = 'Tüm Dönemler';
  if (sortedAsc.length > 0) {
    const firstDate = formatDateTR(sortedAsc[0].date);
    const lastDate = formatDateTR(sortedAsc[sortedAsc.length - 1].date);
    periodLabel =
      selectedYear !== 'all'
        ? `01.01.${selectedYear} – 31.12.${selectedYear}`
        : `${firstDate} – ${lastDate}`;
  } else if (selectedYear !== 'all') {
    periodLabel = `${selectedYear} Yılı`;
  }

  return { rows, summaries, periodLabel };
}

export async function renderCustomerLedgerCanvases(
  opts: LedgerPdfOptions
): Promise<HTMLCanvasElement[]> {
  const logoImg = opts.logoDataUrl
    ? await preloadSingleImageForQuote(opts.logoDataUrl)
    : null;

  const { rows, summaries, periodLabel } = prepareLedgerData(opts);
  const generatedAt = formatNowTimestampTR();
  const marginX = 52;
  const contentW = A4_W - marginX * 2; // 1136px

  // Sütun genişlikleri (Toplam = 1136px)
  const cols = [
    { key: 'date', label: 'Tarih', w: 106, align: 'left' as const },
    { key: 'type', label: 'İşlem Türü', w: 274, align: 'left' as const },
    { key: 'docNo', label: 'Belge Numarası', w: 158, align: 'left' as const },
    { key: 'dueDate', label: 'Vade Tarihi', w: 106, align: 'left' as const },
    { key: 'debit', label: 'Borç', w: 132, align: 'right' as const },
    { key: 'credit', label: 'Alacak', w: 132, align: 'right' as const },
    { key: 'balance', label: 'Bakiye', w: 164, align: 'right' as const },
    { key: 'currency', label: 'Döviz', w: 64, align: 'center' as const },
  ];

  const FIRST_PAGE_TABLE_TOP = 376;
  const NEXT_PAGE_TABLE_TOP = 166;
  const HEADER_ROW_H = 44;
  const ROW_H = 44;
  const FOOTER_RESERVE = 86;
  const TOTALS_BLOCK_H = 72 + summaries.length * 42 + 88;

  // Sayfalama planı
  const pagesRows: PreparedLedgerRow[][] = [];
  if (rows.length === 0) {
    pagesRows.push([]);
  } else {
    let idx = 0;
    let pageIndex = 0;
    while (idx < rows.length) {
      const tableTop = pageIndex === 0 ? FIRST_PAGE_TABLE_TOP : NEXT_PAGE_TABLE_TOP;
      const availableForRows = A4_H - FOOTER_RESERVE - tableTop - HEADER_ROW_H;
      const maxRowsWithTotals = Math.max(
        4,
        Math.floor((availableForRows - TOTALS_BLOCK_H) / ROW_H)
      );
      const maxRowsFullPage = Math.max(8, Math.floor(availableForRows / ROW_H));
      const remaining = rows.length - idx;

      if (remaining <= maxRowsWithTotals) {
        pagesRows.push(rows.slice(idx));
        break;
      } else {
        const take = Math.min(remaining, maxRowsFullPage);
        pagesRows.push(rows.slice(idx, idx + take));
        idx += take;
        pageIndex++;
      }
    }
  }

  // Son sayfada toplam kutusuna yer kalmadıysa toplamlar için ek sayfa aç
  if (pagesRows.length > 0 && rows.length > 0) {
    const lastIdx = pagesRows.length - 1;
    const lastRows = pagesRows[lastIdx];
    const tableTop = lastIdx === 0 ? FIRST_PAGE_TABLE_TOP : NEXT_PAGE_TABLE_TOP;
    const usedBottom = tableTop + HEADER_ROW_H + lastRows.length * ROW_H + TOTALS_BLOCK_H;
    if (usedBottom > A4_H - FOOTER_RESERVE) {
      pagesRows.push([]);
    }
  }

  const totalPages = pagesRows.length;
  const primarySummary = summaries[0];
  const canvases: HTMLCanvasElement[] = [];

  pagesRows.forEach((pageSlice, pIdx) => {
    const canvas = document.createElement('canvas');
    canvas.width = A4_W;
    canvas.height = A4_H;
    const ctx = canvas.getContext('2d')!;

    // Beyaz A4 Zemin
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, A4_W, A4_H);

    // Üst İnce Kurumsal Şerit
    const topGrad = ctx.createLinearGradient(0, 0, A4_W, 0);
    topGrad.addColorStop(0, '#1e1b4b');
    topGrad.addColorStop(0.55, '#4338ca');
    topGrad.addColorStop(1, '#0284c7');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, A4_W, 14);

    if (pIdx === 0) {
      // 1. SAYFA KURUMSAL ÜST BAŞLIK
      let leftTextX = marginX;
      if (logoImg && logoImg.naturalWidth > 0) {
        const maxLogoW = 140;
        const maxLogoH = 68;
        const ratio = Math.min(
          maxLogoW / logoImg.naturalWidth,
          maxLogoH / logoImg.naturalHeight
        );
        const drawW = Math.round(logoImg.naturalWidth * ratio);
        const drawH = Math.round(logoImg.naturalHeight * ratio);
        ctx.drawImage(logoImg, marginX, 40, drawW, drawH);
        leftTextX = marginX + drawW + 18;
      }

      const firmTitle =
        opts.issuer.legalName || opts.issuer.brandName || 'KURUMSAL FİRMA';
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 22px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(truncateToWidth(ctx, firmTitle, 580), leftTextX, 62);

      const issuerSubParts = [
        opts.issuer.address,
        [opts.issuer.district, opts.issuer.city].filter(Boolean).join(' / '),
        opts.issuer.phone ? `Tel: ${opts.issuer.phone}` : '',
      ].filter(Boolean);
      ctx.fillStyle = '#64748b';
      ctx.font = '500 14px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      if (issuerSubParts.length > 0) {
        ctx.fillText(
          truncateToWidth(ctx, issuerSubParts.join(' • '), 580),
          leftTextX,
          86
        );
      }
      if (opts.issuer.taxOffice || opts.issuer.taxNumber) {
        ctx.fillText(
          truncateToWidth(
            ctx,
            [
              opts.issuer.taxOffice ? `V.D.: ${opts.issuer.taxOffice}` : '',
              opts.issuer.taxNumber ? `VKN: ${opts.issuer.taxNumber}` : '',
            ]
              .filter(Boolean)
              .join(' • '),
            580
          ),
          leftTextX,
          108
        );
      }

      // Sağ Üst Belge Rozeti & Tarih Aralığı
      drawRoundedRect(ctx, A4_W - marginX - 380, 38, 380, 88, 16);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#4338ca';
      ctx.font = '800 19px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('CARİ TÜM İŞLEMLER ÖZETİ', A4_W - marginX - 20, 68);

      ctx.fillStyle = '#475569';
      ctx.font = '600 14px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(`Dönem: ${periodLabel}`, A4_W - marginX - 20, 92);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(`Rapor Tarihi: ${generatedAt}`, A4_W - marginX - 20, 112);

      // CARİ BİLGİ KARTI + GÜNCEL BAKİYE ÖZETİ
      const cardY = 148;
      const cardH = 196;
      drawRoundedRect(ctx, marginX, cardY, contentW, cardH, 18);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Sol: Cari Detayları
      ctx.textAlign = 'left';
      ctx.fillStyle = '#6366f1';
      ctx.font = '800 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText('CARİ / MÜŞTERİ HESAP BİLGİLERİ', marginX + 24, cardY + 32);

      ctx.fillStyle = '#0f172a';
      ctx.font = '800 22px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        truncateToWidth(ctx, opts.customer.name || 'CARİ MÜŞTERİ', 700),
        marginX + 24,
        cardY + 66
      );

      ctx.fillStyle = '#334155';
      ctx.font = '700 15px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        `Cari Kart Kodu: ${opts.customer.code || opts.customer.id}`,
        marginX + 24,
        cardY + 96
      );

      ctx.fillStyle = '#64748b';
      ctx.font = '500 14px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      const addrLine =
        opts.customer.address ||
        [opts.customer.district, opts.customer.city].filter(Boolean).join(' / ') ||
        '-';
      ctx.fillText(
        truncateToWidth(ctx, `Adres: ${addrLine}`, 700),
        marginX + 24,
        cardY + 124
      );

      const contactLine = [
        opts.customer.phone ? `Tel: ${opts.customer.phone}` : '',
        opts.customer.taxOffice ? `V.D.: ${opts.customer.taxOffice}` : '',
        opts.customer.taxNumber ? `Vergi/TC No: ${opts.customer.taxNumber}` : '',
      ]
        .filter(Boolean)
        .join('  •  ');
      if (contactLine) {
        ctx.fillText(
          truncateToWidth(ctx, contactLine, 700),
          marginX + 24,
          cardY + 150
        );
      }

      ctx.fillStyle = '#475569';
      ctx.font = '600 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        `Toplam Hareket Sayısı: ${rows.length} Kayıt${
          opts.searchQuery?.trim() ? ` (Filtre: "${opts.searchQuery.trim()}")` : ''
        }`,
        marginX + 24,
        cardY + 176
      );

      // Sağ: Özet Bakiye Kutusu
      const sumBoxW = 348;
      const sumBoxX = A4_W - marginX - sumBoxW - 20;
      const sumBoxY = cardY + 20;
      const sumBoxH = cardH - 40;
      drawRoundedRect(ctx, sumBoxX, sumBoxY, sumBoxW, sumBoxH, 14);
      ctx.fillStyle = '#0f172a';
      ctx.fill();

      ctx.textAlign = 'right';
      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 12px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText('TOPLAM BORÇ / ALACAK', sumBoxX + sumBoxW - 20, sumBoxY + 30);

      ctx.fillStyle = '#6ee7b7';
      ctx.font = '700 14px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        `Borç: ${formatLedgerNumber(primarySummary.totalDebit)} ${primarySummary.currency}`,
        sumBoxX + sumBoxW - 20,
        sumBoxY + 54
      );

      ctx.fillStyle = '#fda4af';
      ctx.fillText(
        `Alacak: ${formatLedgerNumber(primarySummary.totalCredit)} ${primarySummary.currency}`,
        sumBoxX + sumBoxW - 20,
        sumBoxY + 76
      );

      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sumBoxX + 20, sumBoxY + 92);
      ctx.lineTo(sumBoxX + sumBoxW - 20, sumBoxY + 92);
      ctx.stroke();

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '700 12px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText('NET HESAP BAKİYESİ', sumBoxX + sumBoxW - 20, sumBoxY + 114);

      ctx.fillStyle =
        primarySummary.netBalance > 0.004
          ? '#34d399'
          : primarySummary.netBalance < -0.004
          ? '#fb7185'
          : '#f8fafc';
      ctx.font = '800 22px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        `${formatLedgerBalanceLabel(primarySummary.netBalance)} ${primarySummary.currency}`,
        sumBoxX + sumBoxW - 20,
        sumBoxY + 142
      );
    } else {
      // DEVAM SAYFALARI KOMPAKT ÜST BAŞLIK
      ctx.textAlign = 'left';
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 18px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        truncateToWidth(
          ctx,
          `${opts.customer.code} • ${opts.customer.name} — Cari Tüm İşlemler Özeti`,
          780
        ),
        marginX,
        62
      );
      ctx.fillStyle = '#64748b';
      ctx.font = '500 14px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(`Dönem: ${periodLabel}`, marginX, 88);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#4338ca';
      ctx.font = '700 14px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(`Sayfa ${pIdx + 1} / ${totalPages}`, A4_W - marginX, 62);

      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(marginX, 112);
      ctx.lineTo(A4_W - marginX, 112);
      ctx.stroke();
    }

    // TABLO BAŞLIĞI
    const tableTop = pIdx === 0 ? FIRST_PAGE_TABLE_TOP : NEXT_PAGE_TABLE_TOP;
    let curY = tableTop;

    if (pageSlice.length > 0 || pIdx === 0) {
      drawRoundedRect(ctx, marginX, curY, contentW, HEADER_ROW_H, 10);
      ctx.fillStyle = '#1e293b';
      ctx.fill();

      let colX = marginX;
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      for (const col of cols) {
        if (col.align === 'right') {
          ctx.textAlign = 'right';
          ctx.fillText(col.label, colX + col.w - 10, curY + 27);
        } else if (col.align === 'center') {
          ctx.textAlign = 'center';
          ctx.fillText(col.label, colX + col.w / 2, curY + 27);
        } else {
          ctx.textAlign = 'left';
          ctx.fillText(col.label, colX + 10, curY + 27);
        }
        colX += col.w;
      }
      curY += HEADER_ROW_H;
    }

    // TABLO SATIRLARI
    if (rows.length === 0 && pIdx === 0) {
      drawRoundedRect(ctx, marginX, curY + 8, contentW, 74, 12);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'center';
      ctx.font = '600 15px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        'Seçili kriterde görüntülenecek cari finans işlemi bulunmamaktadır.',
        A4_W / 2,
        curY + 50
      );
      curY += 94;
    } else {
      pageSlice.forEach((r, rIdx) => {
        if (rIdx % 2 === 1) {
          ctx.fillStyle = '#f8fafc';
          ctx.fillRect(marginX, curY, contentW, ROW_H);
        }

        // Alt satır çizgisi
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(marginX, curY + ROW_H);
        ctx.lineTo(marginX + contentW, curY + ROW_H);
        ctx.stroke();

        let cx = marginX;

        // 1. Tarih
        ctx.textAlign = 'left';
        ctx.fillStyle = '#334155';
        ctx.font = '600 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
        ctx.fillText(r.dateFormatted, cx + 10, curY + 27);
        cx += cols[0].w;

        // 2. İşlem Türü (+ varsa Banka / POS alt detayı)
        if (r.subDetail) {
          ctx.fillStyle = '#0f172a';
          ctx.font = '700 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
          ctx.fillText(
            truncateToWidth(ctx, r.transactionType, cols[1].w - 16),
            cx + 10,
            curY + 19
          );
          ctx.fillStyle = '#64748b';
          ctx.font = '500 11px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
          ctx.fillText(
            truncateToWidth(ctx, r.subDetail, cols[1].w - 16),
            cx + 10,
            curY + 35
          );
        } else {
          ctx.fillStyle = '#0f172a';
          ctx.font = '700 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
          ctx.fillText(
            truncateToWidth(ctx, r.transactionType, cols[1].w - 16),
            cx + 10,
            curY + 27
          );
        }
        cx += cols[1].w;

        // 3. Belge Numarası
        ctx.fillStyle = '#475569';
        ctx.font = '600 12.5px ui-monospace, SFMono-Regular, Consolas, monospace';
        ctx.fillText(
          truncateToWidth(ctx, r.docNo, cols[2].w - 16),
          cx + 10,
          curY + 27
        );
        cx += cols[2].w;

        // 4. Vade Tarihi
        ctx.fillStyle = '#475569';
        ctx.font = '500 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
        ctx.fillText(r.dueDateFormatted, cx + 10, curY + 27);
        cx += cols[3].w;

        // 5. Borç
        ctx.textAlign = 'right';
        ctx.fillStyle = r.debit > 0 ? '#047857' : '#94a3b8';
        ctx.font =
          r.debit > 0
            ? '700 13.5px system-ui, -apple-system, "Segoe UI", Arial, sans-serif'
            : '500 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
        ctx.fillText(formatLedgerNumber(r.debit), cx + cols[4].w - 10, curY + 27);
        cx += cols[4].w;

        // 6. Alacak
        ctx.fillStyle = r.credit > 0 ? '#be123c' : '#94a3b8';
        ctx.font =
          r.credit > 0
            ? '700 13.5px system-ui, -apple-system, "Segoe UI", Arial, sans-serif'
            : '500 13px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
        ctx.fillText(formatLedgerNumber(r.credit), cx + cols[5].w - 10, curY + 27);
        cx += cols[5].w;

        // 7. Bakiye
        ctx.fillStyle = '#0f172a';
        ctx.font = '800 13.5px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
        ctx.fillText(
          formatLedgerBalanceLabel(r.runningBalance),
          cx + cols[6].w - 10,
          curY + 27
        );
        cx += cols[6].w;

        // 8. Para Birimi
        ctx.textAlign = 'center';
        ctx.fillStyle = '#334155';
        ctx.font = '700 12.5px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
        ctx.fillText(r.currency, cx + cols[7].w / 2, curY + 27);

        curY += ROW_H;
      });
    }

    // SON SAYFA ALT TOPLAMLAR BÖLÜMÜ (Görsel-3 Referanslı Kurumsal Özet Tablosu)
    if (pIdx === totalPages - 1) {
      curY += 14;
      const totStartX = marginX + cols[0].w + cols[1].w; // Belge No hizasından başla
      const totWidth = contentW - (cols[0].w + cols[1].w);

      summaries.forEach((s) => {
        drawRoundedRect(ctx, totStartX, curY, totWidth, 38, 8);
        ctx.fillStyle = '#f1f5f9';
        ctx.fill();
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.stroke();

        const labelEndX =
          marginX + cols[0].w + cols[1].w + cols[2].w + cols[3].w - 12;
        ctx.textAlign = 'right';
        ctx.fillStyle = '#334155';
        ctx.font = '800 13.5px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
        ctx.fillText(`${s.currency} Hesap Toplamı :`, labelEndX, curY + 24);

        const debitRightX = labelEndX + 12 + cols[4].w - 10;
        ctx.fillStyle = '#047857';
        ctx.fillText(formatLedgerNumber(s.totalDebit), debitRightX, curY + 24);

        const creditRightX = debitRightX + cols[5].w;
        ctx.fillStyle = '#be123c';
        ctx.fillText(formatLedgerNumber(s.totalCredit), creditRightX, curY + 24);

        const balRightX = creditRightX + cols[6].w;
        ctx.fillStyle = '#0f172a';
        ctx.fillText(formatLedgerBalanceLabel(s.netBalance), balRightX, curY + 24);

        const currCenterX = balRightX + 10 + cols[7].w / 2;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#334155';
        ctx.fillText(s.currency, currCenterX, curY + 24);

        curY += 42;
      });

      // Genel Yerel Döviz Toplamı Vurgu Barı
      drawRoundedRect(ctx, marginX, curY + 4, contentW, 48, 12);
      const barGrad = ctx.createLinearGradient(marginX, curY, marginX + contentW, curY);
      barGrad.addColorStop(0, '#0f172a');
      barGrad.addColorStop(1, '#1e1b4b');
      ctx.fillStyle = barGrad;
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 14px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        truncateToWidth(
          ctx,
          `${opts.customer.name} • Genel Bakiye Toplamı (${rows.length} Kayıt)`,
          680
        ),
        marginX + 20,
        curY + 33
      );

      ctx.textAlign = 'right';
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 18px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        `${formatLedgerBalanceLabel(primarySummary.netBalance)} ${primarySummary.currency}`,
        A4_W - marginX - 20,
        curY + 34
      );
    }

    // SAYFA ALTI BİLGİ ÇİZGİSİ
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(marginX, A4_H - 58);
    ctx.lineTo(A4_W - marginX, A4_H - 58);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 12px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
    ctx.fillText(
      `${opts.issuer.brandName || opts.issuer.legalName || 'Mobil Plasiyer B2B'} • Cari Hesap Tüm İşlemler Raporu`,
      marginX,
      A4_H - 34
    );

    ctx.textAlign = 'right';
    ctx.fillText(`Sayfa ${pIdx + 1} / ${totalPages}`, A4_W - marginX, A4_H - 34);

    canvases.push(canvas);
  });

  return canvases;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function buildPdfBlobFromCanvases(canvases: HTMLCanvasElement[]): Blob {
  const encoder = new TextEncoder();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const offsets: number[] = [0];
  let byteLen = 0;

  const pushBytes = (b: Uint8Array) => {
    const safe = new Uint8Array(b.byteLength);
    safe.set(b);
    chunks.push(safe);
    byteLen += safe.byteLength;
  };
  const pushStr = (s: string) => pushBytes(encoder.encode(s));
  const startObj = (id: number) => {
    offsets[id] = byteLen;
    pushStr(`${id} 0 obj\n`);
  };
  const endObj = () => pushStr('\nendobj\n');

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');
  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  const pageCount = canvases.length;
  const pageIds = canvases.map((_, idx) => 3 + idx * 3);
  startObj(2);
  pushStr(
    `<< /Type /Pages /Count ${pageCount} /Kids [${pageIds
      .map((id) => `${id} 0 R`)
      .join(' ')}] >>`
  );
  endObj();

  canvases.forEach((canvas, idx) => {
    const pageObjId = 3 + idx * 3;
    const imgObjId = pageObjId + 1;
    const contentObjId = pageObjId + 2;
    const jpegBytes = dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.92));

    startObj(pageObjId);
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_W} ${PDF_H}] /Resources << /ProcSet [/PDF /ImageC] /XObject << /Im${idx} ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>`
    );
    endObj();

    startObj(imgObjId);
    pushStr(
      `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`
    );
    pushBytes(jpegBytes);
    pushStr('\nendstream');
    endObj();

    const stream = `q\n${PDF_W} 0 0 ${PDF_H} 0 0 cm\n/Im${idx} Do\nQ`;
    const streamBytes = encoder.encode(stream);
    startObj(contentObjId);
    pushStr(`<< /Length ${streamBytes.byteLength} >>\nstream\n`);
    pushBytes(streamBytes);
    pushStr('\nendstream');
    endObj();
  });

  const totalObjs = 3 + pageCount * 3;
  const xrefPos = byteLen;
  pushStr(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
  for (let i = 1; i < totalObjs; i++) {
    pushStr(`${String(offsets[i] || 0).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  );

  return new Blob(chunks, { type: 'application/pdf' });
}

export function buildLedgerFileName(
  customer: Customer,
  selectedYear: number | 'all' = 'all'
): string {
  const safeCode = (customer.code || customer.id || 'CARI').replace(
    /[^a-zA-Z0-9_-]/g,
    '_'
  );
  const safeName = (customer.name || 'Musteri')
    .trim()
    .slice(0, 26)
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ_-]/g, '');
  const yrPart = selectedYear === 'all' ? 'Tum_Yillar' : String(selectedYear);
  return `Cari_Islemler_${safeCode}_${safeName}_${yrPart}.pdf`;
}

export async function downloadCustomerLedgerPdf(
  opts: LedgerPdfOptions
): Promise<string> {
  const canvases = await renderCustomerLedgerCanvases(opts);
  const blob = buildPdfBlobFromCanvases(canvases);
  const fileName = buildLedgerFileName(opts.customer, opts.selectedYear);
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

export async function shareCustomerLedgerPdfDirectly(
  opts: LedgerPdfOptions
): Promise<{ sharedNatively: boolean; fileName: string; aborted?: boolean }> {
  const canvases = await renderCustomerLedgerCanvases(opts);
  const pdfBlob = buildPdfBlobFromCanvases(canvases);
  const fileName = buildLedgerFileName(opts.customer, opts.selectedYear);
  const pdfFile = new File([pdfBlob], fileName, {
    type: 'application/pdf',
    lastModified: Date.now(),
  });

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [pdfFile] }))
  ) {
    try {
      await navigator.share({ files: [pdfFile] });
      return { sharedNatively: true, fileName };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { sharedNatively: false, fileName, aborted: true };
      }
    }
  }

  // Düz HTTP (örn. http://81.213.219.69:4000) ortamında HTTPS Paylaşım Köprüsü
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    const w = 440;
    const h = 420;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    const bridgeWin = window.open(
      'https://plasiyer.vercel.app/pdf-paylas.html',
      'PolatlarPdfShareBridge',
      `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=no`
    );

    if (bridgeWin) {
      const pdfBuffer = await pdfBlob.arrayBuffer();
      let pngBuffer: ArrayBuffer | null = null;
      if (canvases[0]) {
        const pngBytes = dataUrlToBytes(canvases[0].toDataURL('image/png'));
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
              title: `${opts.customer.code} • ${opts.customer.name} - Cari Tüm İşlemler`,
            },
            'https://plasiyer.vercel.app'
          );
        } catch {
          // ignore until ready
        }
      };

      const onMsg = (ev: MessageEvent) => {
        if (ev.source === bridgeWin && ev.data?.type === 'POLATLAR_PDF_BRIDGE_READY') {
          sendPayload();
          delivered = true;
          window.removeEventListener('message', onMsg);
        }
      };
      window.addEventListener('message', onMsg);
      setTimeout(sendPayload, 450);
      setTimeout(sendPayload, 1200);
      setTimeout(() => window.removeEventListener('message', onMsg), 10000);
      return { sharedNatively: true, fileName };
    }
  }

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

export async function printCustomerLedgerDocument(
  opts: LedgerPdfOptions
): Promise<void> {
  const canvases = await renderCustomerLedgerCanvases(opts);
  const imgTags = canvases
    .map(
      (c) =>
        `<div class="page"><img src="${c.toDataURL('image/png')}" alt="Cari Ekstre Sayfası" /></div>`
    )
    .join('');

  const printWin = window.open('', '_blank', 'width=900,height=1100');
  if (!printWin) {
    const blob = buildPdfBlobFromCanvases(canvases);
    const pdfUrl = URL.createObjectURL(blob);
    window.open(pdfUrl, '_blank');
    return;
  }

  printWin.document.open();
  printWin.document.write(`<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>${opts.customer.code} - ${opts.customer.name} Cari İşlemler</title>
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
