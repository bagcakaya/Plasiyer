import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ScanBarcode } from 'lucide-react';
import type { Product } from '../types';
import { ColoredBarcode, splitBarcodeGroups } from './ColoredBarcode';

const L_CODES = [
  '0001101',
  '0011001',
  '0010011',
  '0111101',
  '0100011',
  '0110001',
  '0101111',
  '0111011',
  '0110111',
  '0001011',
];

const R_CODES = L_CODES.map((c) =>
  c
    .split('')
    .map((b) => (b === '1' ? '0' : '1'))
    .join('')
);

const G_CODES = R_CODES.map((c) => c.split('').reverse().join(''));

const EAN13_PARITY = [
  'LLLLLL',
  'LLGLGG',
  'LLGGLG',
  'LLGGGL',
  'LGLLGG',
  'LGGLLG',
  'LGGGLL',
  'LGLGLG',
  'LGLGGL',
  'LGGLGL',
];

const C128_PATTERNS = [
  '11011001100', '11001101100', '11001100110', '10010011000', '10010001100', '10001001100',
  '10011001000', '10011000100', '10001100100', '11001001000', '11001000100', '11000100100',
  '10110011100', '10011011100', '10011001110', '10111001100', '10011101100', '10011100110',
  '11001110010', '11001011100', '11001001110', '11011100100', '11001110100', '11101101110',
  '11101001100', '11100101100', '11100100110', '11101100100', '11100110100', '11100110010',
  '11011011000', '11011000110', '11000110110', '10100011000', '10001011000', '10001000110',
  '10110001000', '10001101000', '10001100010', '11010001000', '11000101000', '11000100010',
  '10110111000', '10110001110', '10001101110', '10111011000', '10111000110', '10001110110',
  '11101110110', '11010001110', '11000101110', '11011101000', '11011100010', '11011101110',
  '11101011000', '11101000110', '11100010110', '11101101000', '11101100010', '11100011010',
  '11101111010', '11001000010', '11110001010', '10100110000', '10100001100', '10010110000',
  '10010000110', '10000101100', '10000100110', '10110010000', '10110000100', '10011010000',
  '10011000010', '10000110100', '10000110010', '11000010010', '11001010000', '11110111010',
  '11000010100', '10001111010', '10100111100', '10010111100', '10010011110', '10111100100',
  '10011110100', '10011110010', '11110100100', '11110010100', '11110010010', '11011011110',
  '11011110110', '11110110110', '10101111000', '10100011110', '10001011110', '10111101000',
  '10111100010', '11110101000', '11110100010', '10111011110', '10111101110', '11101011110',
  '11110101110', '11010000100', '11010010000', '11010011100', '1100011101011',
];

function computeEan13CheckDigit(digits12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(digits12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10;
}

function computeEan8CheckDigit(digits7: string): number {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum += Number(digits7[i]) * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

function buildCharColorMap(text: string): string[] {
  const groups = splitBarcodeGroups(text);
  const colors: string[] = [];
  groups.forEach((g, idx) => {
    const col = idx % 2 === 1 ? '#dc2626' : '#0f172a';
    for (let i = 0; i < g.length; i++) {
      colors.push(col);
    }
  });
  return colors;
}

function encodeCode128B(text: string): string {
  const codes: number[] = [104]; // Start Code B
  let checksum = 104;
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i) - 32;
    if (code < 0 || code > 94) code = 15;
    codes.push(code);
    checksum += code * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop
  return codes.map((c) => C128_PATTERNS[c]).join('');
}

interface GeneratedBarcodeAsset {
  url: string;
  revoke: boolean;
  standard: 'EAN-13' | 'UPC-A' | 'EAN-8' | 'CODE-128';
  sizeBytes: number;
}

async function generateBarcodeWebpAsset(rawValue: string): Promise<GeneratedBarcodeAsset | null> {
  const value = String(rawValue || '').trim();
  if (!value || typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  let standard: GeneratedBarcodeAsset['standard'] = 'CODE-128';

  const is13Digits = /^\d{13}$/.test(value) && Number(value[12]) === computeEan13CheckDigit(value.slice(0, 12));
  const is12DigitsUpc = /^\d{12}$/.test(value) && Number(value[11]) === computeEan13CheckDigit('0' + value.slice(0, 11));
  const is8Digits = /^\d{8}$/.test(value) && Number(value[7]) === computeEan8CheckDigit(value.slice(0, 7));

  if (is13Digits || is12DigitsUpc) {
    standard = is12DigitsUpc ? 'UPC-A' : 'EAN-13';
    const ean13 = is12DigitsUpc ? '0' + value : value;
    const first = Number(ean13[0]);
    const parity = EAN13_PARITY[first];
    let bits = '101';
    for (let i = 1; i <= 6; i++) {
      const d = Number(ean13[i]);
      bits += parity[i - 1] === 'L' ? L_CODES[d] : G_CODES[d];
    }
    bits += '01010';
    for (let i = 7; i <= 12; i++) {
      bits += R_CODES[Number(ean13[i])];
    }
    bits += '101';

    const scale = 6; // Yüksek netlik, ~2-3 KB WEBP
    const quietLeft = 12 * scale;
    const quietRight = 10 * scale;
    const topPad = 18;
    const normalBarH = 176;
    const guardBarH = 204;
    const totalW = quietLeft + bits.length * scale + quietRight;
    const totalH = topPad + guardBarH + 44;

    canvas.width = totalW;
    canvas.height = totalH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, totalW, totalH);

    ctx.fillStyle = '#000000';
    for (let k = 0; k < bits.length; k++) {
      if (bits[k] === '1') {
        const isGuard = k < 3 || (k >= 45 && k < 50) || k >= 92;
        ctx.fillRect(quietLeft + k * scale, topPad, scale, isGuard ? guardBarH : normalBarH);
      }
    }

    const colors = buildCharColorMap(ean13);
    const textY = topPad + normalBarH + 38;
    ctx.font = '800 34px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textBaseline = 'alphabetic';

    // Sol dış ilk rakam
    ctx.textAlign = 'center';
    ctx.fillStyle = colors[0] || '#0f172a';
    ctx.fillText(ean13[0], quietLeft - 24, textY);

    // Sol 6 rakam
    for (let li = 1; li <= 6; li++) {
      const lx = quietLeft + (3 + (li - 1) * 7 + 3.5) * scale;
      ctx.fillStyle = colors[li] || '#0f172a';
      ctx.fillText(ean13[li], lx, textY);
    }

    // Sağ 6 rakam
    for (let ri = 7; ri <= 12; ri++) {
      const rx = quietLeft + (50 + (ri - 7) * 7 + 3.5) * scale;
      ctx.fillStyle = colors[ri] || '#0f172a';
      ctx.fillText(ean13[ri], rx, textY);
    }

    // Sağ quiet-zone işareti
    ctx.font = '700 28px ui-monospace, monospace';
    ctx.fillStyle = '#64748b';
    ctx.fillText('>', quietLeft + 95 * scale + 24, textY);
  } else if (is8Digits) {
    standard = 'EAN-8';
    let bits = '101';
    for (let i = 0; i < 4; i++) {
      bits += L_CODES[Number(value[i])];
    }
    bits += '01010';
    for (let i = 4; i < 8; i++) {
      bits += R_CODES[Number(value[i])];
    }
    bits += '101';

    const scale = 7;
    const quiet = 10 * scale;
    const topPad = 18;
    const normalBarH = 168;
    const guardBarH = 196;
    const totalW = quiet * 2 + bits.length * scale;
    const totalH = topPad + guardBarH + 44;

    canvas.width = totalW;
    canvas.height = totalH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, totalW, totalH);

    ctx.fillStyle = '#000000';
    for (let k = 0; k < bits.length; k++) {
      if (bits[k] === '1') {
        const isGuard = k < 3 || (k >= 31 && k < 36) || k >= 64;
        ctx.fillRect(quiet + k * scale, topPad, scale, isGuard ? guardBarH : normalBarH);
      }
    }

    const colors = buildCharColorMap(value);
    const textY = topPad + normalBarH + 38;
    ctx.font = '800 34px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    for (let li = 0; li < 4; li++) {
      const lx = quiet + (3 + li * 7 + 3.5) * scale;
      ctx.fillStyle = colors[li] || '#0f172a';
      ctx.fillText(value[li], lx, textY);
    }
    for (let ri = 4; ri < 8; ri++) {
      const rx = quiet + (36 + (ri - 4) * 7 + 3.5) * scale;
      ctx.fillStyle = colors[ri] || '#0f172a';
      ctx.fillText(value[ri], rx, textY);
    }
  } else {
    standard = 'CODE-128';
    const bits = encodeCode128B(value);
    const scale = 5;
    const quiet = 12 * scale;
    const topPad = 18;
    const barH = 172;
    const totalW = quiet * 2 + bits.length * scale;
    const totalH = topPad + barH + 54;

    canvas.width = totalW;
    canvas.height = totalH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, totalW, totalH);

    ctx.fillStyle = '#000000';
    for (let k = 0; k < bits.length; k++) {
      if (bits[k] === '1') {
        ctx.fillRect(quiet + k * scale, topPad, scale, barH);
      }
    }

    const groups = splitBarcodeGroups(value);
    ctx.font = '800 32px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    const fullWidth = ctx.measureText(value).width;
    let cursorX = (totalW - fullWidth) / 2;
    const textY = topPad + barH + 38;
    groups.forEach((g, idx) => {
      ctx.fillStyle = idx % 2 === 1 ? '#dc2626' : '#0f172a';
      ctx.fillText(g, cursorX, textY);
      cursorX += ctx.measureText(g).width;
    });
  }

  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.9);
    } else {
      resolve(null);
    }
  });

  if (blob) {
    return {
      url: URL.createObjectURL(blob),
      revoke: true,
      standard,
      sizeBytes: blob.size,
    };
  }

  const dataUrl = canvas.toDataURL('image/webp', 0.9);
  return {
    url: dataUrl,
    revoke: false,
    standard,
    sizeBytes: Math.round((dataUrl.length * 3) / 4),
  };
}

interface ProductBarcodeModalProps {
  isOpen: boolean;
  product: Product | null;
  onClose: () => void;
}

export const ProductBarcodeModal: React.FC<ProductBarcodeModalProps> = ({
  isOpen,
  product,
  onClose,
}) => {
  const [asset, setAsset] = useState<GeneratedBarcodeAsset | null>(null);

  useEffect(() => {
    if (!isOpen || !product?.barcode) {
      setAsset(null);
      return;
    }

    let cancelled = false;
    let activeUrlToRevoke: string | null = null;

    generateBarcodeWebpAsset(product.barcode).then((generated) => {
      if (cancelled) {
        if (generated?.revoke) URL.revokeObjectURL(generated.url);
        return;
      }
      if (generated?.revoke) {
        activeUrlToRevoke = generated.url;
      }
      setAsset(generated);
    });

    return () => {
      cancelled = true;
      if (activeUrlToRevoke) {
        URL.revokeObjectURL(activeUrlToRevoke);
      }
    };
  }, [isOpen, product?.barcode]);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !product || !product.barcode) return null;

  const modalContent = (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[160] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl overflow-hidden"
      >
        {/* Üst Başlık */}
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <ScanBarcode className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  Barkod Görseli
                </h3>
                {asset && (
                  <span className="px-1.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/70 dark:border-blue-800/60 text-[10px] font-extrabold shrink-0">
                    {asset.standard}
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-rose-500 dark:text-slate-400 transition cursor-pointer"
            aria-label="Kapat"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Ürün Adı & Renkli Barkod Numarası */}
        <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800/80">
          <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white leading-snug line-clamp-2">
            {product.name}
          </p>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold">Barkod:</span>
            <ColoredBarcode value={product.barcode} />
          </div>
        </div>

        {/* WEBP Optik Barkod Kartı */}
        <div className="p-4 flex flex-col items-center justify-center">
          <div className="w-full rounded-2xl bg-white border border-slate-200 p-3 flex items-center justify-center shadow-2xs min-h-[148px]">
            {asset ? (
              <img
                src={asset.url}
                alt={`Barkod ${product.barcode}`}
                className="w-full max-w-[310px] h-auto block"
              />
            ) : (
              <span className="text-xs font-semibold text-slate-400">Barkod hazırlanıyor...</span>
            )}
          </div>
        </div>

        {/* Kapat Butonu */}
        <div className="px-4 pb-4">
          <button
            type="button"
            onClick={onClose}
            className="w-full py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-extrabold transition active:scale-95 cursor-pointer"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};
