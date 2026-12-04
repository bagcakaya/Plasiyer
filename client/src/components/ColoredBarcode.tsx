import React from 'react';

export function splitBarcodeGroups(raw?: string | null): string[] {
  const str = String(raw || '').trim();
  if (!str) return [];
  const groups: string[] = [];
  for (let i = 0; i < str.length; i += 3) {
    groups.push(str.slice(i, i + 3));
  }
  // 13 haneli EAN-13 (örn. 869-123-456-2345) gibi sonda tek hane kaldığında son grupla birleştir
  if (groups.length >= 2 && groups[groups.length - 1].length === 1) {
    const tail = groups.pop()!;
    groups[groups.length - 1] += tail;
  }
  return groups;
}

interface ColoredBarcodeProps {
  value?: string | null;
  fallback?: string;
  darkSurface?: boolean;
  className?: string;
}

export const ColoredBarcode: React.FC<ColoredBarcodeProps> = ({
  value,
  fallback,
  darkSurface = false,
  className = '',
}) => {
  const groups = splitBarcodeGroups(value);

  if (groups.length === 0) {
    if (!fallback) return null;
    return <span className={`font-extrabold ${className}`}>{fallback}</span>;
  }

  return (
    <span className={`font-mono font-extrabold tracking-tight ${className}`}>
      {groups.map((chunk, idx) => {
        const isRedGroup = idx % 2 === 1;
        const colorClass = darkSurface
          ? isRedGroup
            ? 'text-rose-400'
            : 'text-white'
          : isRedGroup
          ? 'text-red-600 dark:text-rose-400'
          : 'text-slate-900 dark:text-white';
        return (
          <span key={`${idx}-${chunk}`} className={colorClass}>
            {chunk}
          </span>
        );
      })}
    </span>
  );
};
