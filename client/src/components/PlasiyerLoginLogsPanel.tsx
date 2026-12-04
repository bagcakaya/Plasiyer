import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Clock,
  RefreshCw,
  Trash2,
  User,
  Smartphone,
  Search,
  CheckCircle2,
  AlertCircle,
  Filter,
  Calendar,
  ShieldCheck,
  ShieldAlert,
  Lock,
  Unlock,
  X,
} from 'lucide-react';
import type { PlasiyerLoginLogEntry } from '../types';
import { plasiyerAuthService } from '../services/plasiyerAuthService';

interface PlasiyerLoginLogsPanelProps {
  companyCode: string;
  companyTitle?: string;
}

export const PlasiyerLoginLogsPanel: React.FC<PlasiyerLoginLogsPanelProps> = ({
  companyCode,
  companyTitle,
}) => {
  const [entries, setEntries] = useState<PlasiyerLoginLogEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [clearing, setClearing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [roleFilter, setRoleFilter] = useState<'all' | 'plasiyer' | 'violations'>('all');
  const [dateFilter, setDateFilter] = useState<'all' | 'today'>('all');
  const [selectedRepCode, setSelectedRepCode] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [showClearConfirm, setShowClearConfirm] = useState<boolean>(false);

  const cleanCompany = (companyCode || '').trim().toUpperCase();

  const loadLogs = useCallback(
    async (silent = false) => {
      if (!cleanCompany || cleanCompany === 'POLATLAR') {
        setEntries([]);
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setErrorMsg(null);
      try {
        const res = await plasiyerAuthService.fetchCompanyLoginLogs(cleanCompany);
        if (!res.success) {
          setErrorMsg(res.error || 'Giriş logları alınamadı.');
        } else {
          setEntries(res.entries || []);
        }
      } catch {
        setErrorMsg('Giriş logları yüklenirken bağlantı hatası oluştu.');
      } finally {
        setLoading(false);
      }
    },
    [cleanCompany]
  );

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const todayIso = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Istanbul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }, []);

  const totalViolationCount = useMemo(
    () => entries.filter((e) => e.status === 'blocked').length,
    [entries]
  );

  // Rol / İhlal filtresine göre baz liste
  const roleScopedEntries = useMemo(() => {
    if (roleFilter === 'violations') {
      return entries.filter((e) => e.status === 'blocked');
    }
    if (roleFilter === 'plasiyer') {
      return entries.filter((e) => e.accountRole !== 'manager');
    }
    return entries;
  }, [entries, roleFilter]);

  const successScopedEntries = useMemo(
    () =>
      roleScopedEntries.filter(
        (e) => e.status !== 'blocked' && e.eventType !== 'device_reset'
      ),
    [roleScopedEntries]
  );

  // Her plasiyerin toplam kaç kere giriş yaptığı ve kaç ihlal denemesi engellendiği özeti
  const repSummaries = useMemo(() => {
    const sourceList =
      roleFilter === 'plasiyer'
        ? entries.filter((e) => e.accountRole !== 'manager')
        : entries;

    const map = new Map<
      string,
      {
        repCode: string;
        fullName: string;
        accountRole: 'plasiyer' | 'manager';
        totalLogins: number;
        todayLogins: number;
        blockedAttempts: number;
        hasSuccessLogin: boolean;
        lastDateTR: string;
        lastTimeTR: string;
        lastLoggedAt: string;
        lastDeviceLabel: string;
      }
    >();

    for (const item of sourceList) {
      let cur = map.get(item.repCode);
      if (!cur) {
        cur = {
          repCode: item.repCode,
          fullName: item.fullName || item.repCode,
          accountRole: item.accountRole === 'manager' ? 'manager' : 'plasiyer',
          totalLogins: 0,
          todayLogins: 0,
          blockedAttempts: 0,
          hasSuccessLogin: false,
          lastDateTR: item.dateTR,
          lastTimeTR: item.timeTR,
          lastLoggedAt: item.loggedAt,
          lastDeviceLabel: item.deviceLabel || 'Web Tarayıcı',
        };
        map.set(item.repCode, cur);
      }

      if (item.status === 'blocked') {
        cur.blockedAttempts += 1;
        if (!cur.hasSuccessLogin && item.loggedAt >= cur.lastLoggedAt) {
          cur.lastLoggedAt = item.loggedAt;
          cur.lastDateTR = item.dateTR;
          cur.lastTimeTR = item.timeTR;
          cur.lastDeviceLabel = item.deviceLabel || 'Web Tarayıcı';
        }
      } else if (item.eventType !== 'device_reset') {
        cur.totalLogins += 1;
        if (item.isoDate === todayIso) {
          cur.todayLogins += 1;
        }
        if (!cur.hasSuccessLogin || item.loggedAt >= cur.lastLoggedAt) {
          cur.hasSuccessLogin = true;
          cur.lastLoggedAt = item.loggedAt;
          cur.lastDateTR = item.dateTR;
          cur.lastTimeTR = item.timeTR;
          cur.lastDeviceLabel = item.deviceLabel || 'Web Tarayıcı';
        }
      }
    }

    const list = Array.from(map.values()).filter((r) =>
      roleFilter === 'violations' ? r.blockedAttempts > 0 : true
    );

    return list.sort((a, b) =>
      roleFilter === 'violations' && b.blockedAttempts !== a.blockedAttempts
        ? b.blockedAttempts - a.blockedAttempts
        : b.totalLogins !== a.totalLogins
          ? b.totalLogins - a.totalLogins
          : a.lastLoggedAt < b.lastLoggedAt
            ? 1
            : -1
    );
  }, [entries, roleFilter, todayIso]);

  // Saat saat kronolojik liste (arama + tarih + seçili plasiyer filtreli)
  const filteredEntries = useMemo(() => {
    const q = searchTerm.trim().toLocaleLowerCase('tr-TR');
    return roleScopedEntries.filter((item) => {
      if (selectedRepCode && item.repCode !== selectedRepCode) return false;
      if (dateFilter === 'today' && item.isoDate !== todayIso) return false;
      if (!q) return true;
      return (
        item.fullName.toLocaleLowerCase('tr-TR').includes(q) ||
        item.repCode.toLocaleLowerCase('tr-TR').includes(q) ||
        (item.deviceLabel || '').toLocaleLowerCase('tr-TR').includes(q) ||
        (item.violationDetail || '').toLocaleLowerCase('tr-TR').includes(q) ||
        item.dateTR.includes(q) ||
        item.timeTR.includes(q)
      );
    });
  }, [roleScopedEntries, selectedRepCode, dateFilter, todayIso, searchTerm]);

  // Gün bazlı gruplama (Bugün, dün ve diğer tarihler)
  const groupedByDate = useMemo(() => {
    const groups: Array<{
      isoDate: string;
      dateTR: string;
      isToday: boolean;
      items: PlasiyerLoginLogEntry[];
    }> = [];
    const indexByDate = new Map<string, number>();

    for (const entry of filteredEntries) {
      const key = entry.isoDate || entry.dateTR;
      const existingIdx = indexByDate.get(key);
      if (existingIdx === undefined) {
        indexByDate.set(key, groups.length);
        groups.push({
          isoDate: entry.isoDate,
          dateTR: entry.dateTR,
          isToday: entry.isoDate === todayIso,
          items: [entry],
        });
      } else {
        groups[existingIdx].items.push(entry);
      }
    }
    return groups;
  }, [filteredEntries, todayIso]);

  const handleClearLogs = async (onlyRepCode?: string) => {
    setClearing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await plasiyerAuthService.clearCompanyLoginLogs(cleanCompany, onlyRepCode);
      if (!res.success) {
        setErrorMsg(res.error || 'Loglar temizlenemedi.');
      } else {
        setEntries(res.entries || []);
        if (onlyRepCode && selectedRepCode === onlyRepCode) {
          setSelectedRepCode('');
        }
        setShowClearConfirm(false);
        setSuccessMsg(
          onlyRepCode
            ? `"${onlyRepCode}" kullanıcısına ait tüm giriş logları temizlendi.`
            : 'Tüm plasiyer giriş logları başarıyla temizlendi.'
        );
        setTimeout(() => setSuccessMsg(null), 4000);
      }
    } finally {
      setClearing(false);
    }
  };

  const todayTotalCount = useMemo(
    () => successScopedEntries.filter((e) => e.isoDate === todayIso).length,
    [successScopedEntries, todayIso]
  );

  return (
    <div className="space-y-4 w-full max-w-full overflow-hidden">
      {/* ÜST BAŞLIK & AKSİYON KARTI */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-white truncate">
                Plasiyer Giriş Logları
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {companyTitle || cleanCompany} • Hangi plasiyerin saat kaçta ve kaç kere giriş yaptığını takip edin
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => loadLogs()}
              disabled={loading || clearing}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition active:scale-95 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Yenile</span>
            </button>

            {entries.length > 0 && (
              <button
                type="button"
                onClick={() => setShowClearConfirm((prev) => !prev)}
                disabled={clearing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs shadow-xs transition active:scale-95 disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Logları Temizle</span>
              </button>
            )}
          </div>
        </div>

        {/* GÜVENLİ TEMİZLEME ONAY KUTUSU */}
        {showClearConfirm && entries.length > 0 && (
          <div className="rounded-2xl border border-rose-300 dark:border-rose-500/40 bg-rose-50/80 dark:bg-rose-950/35 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2 text-rose-800 dark:text-rose-200">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="text-xs">
                <p className="font-extrabold">Giriş loglarını temizlemek istediğinize emin misiniz?</p>
                <p className="text-[11px] opacity-85 mt-0.5">
                  Silinen giriş kayıtları geri alınamaz; temizlendikten sonraki yeni girişler sıfırdan sayılmaya başlar.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap shrink-0">
              {selectedRepCode && (
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => handleClearLogs(selectedRepCode)}
                  className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition active:scale-95 disabled:opacity-60"
                >
                  Sadece {selectedRepCode} Loglarını Sil
                </button>
              )}
              <button
                type="button"
                disabled={clearing}
                onClick={() => handleClearLogs()}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs transition active:scale-95 disabled:opacity-60"
              >
                {clearing ? 'Temizleniyor...' : 'Evet, Tüm Logları Temizle'}
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => setShowClearConfirm(false)}
                className="px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition"
              >
                Vazgeç
              </button>
            </div>
          </div>
        )}

        {successMsg && (
          <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-xs font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* ÖZET KUTUCUKLARI */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 min-w-0">
            <span className="block text-[10px] sm:text-[11px] font-bold text-slate-400 truncate">
              TOPLAM GİRİŞ
            </span>
            <span className="text-base sm:text-xl font-black text-slate-900 dark:text-white">
              {successScopedEntries.length}
            </span>
            <span className="block text-[10px] text-slate-400 mt-0.5 truncate">başarılı oturum</span>
          </div>

          <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20 p-3 min-w-0">
            <span className="block text-[10px] sm:text-[11px] font-bold text-emerald-600 dark:text-emerald-400 truncate">
              BUGÜN GİRİŞ
            </span>
            <span className="text-base sm:text-xl font-black text-emerald-700 dark:text-emerald-300">
              {todayTotalCount}
            </span>
            <span className="block text-[10px] text-emerald-600/80 dark:text-emerald-400/70 mt-0.5 truncate">
              bugünkü başarılı
            </span>
          </div>

          <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-900/50 bg-indigo-50/50 dark:bg-indigo-950/20 p-3 min-w-0">
            <span className="block text-[10px] sm:text-[11px] font-bold text-indigo-600 dark:text-indigo-400 truncate">
              AKTİF KULLANICI
            </span>
            <span className="text-base sm:text-xl font-black text-indigo-700 dark:text-indigo-300">
              {repSummaries.length}
            </span>
            <span className="block text-[10px] text-indigo-600/80 dark:text-indigo-400/70 mt-0.5 truncate">
              farklı kullanıcı
            </span>
          </div>

          <button
            type="button"
            onClick={() =>
              setRoleFilter((prev) => (prev === 'violations' ? 'all' : 'violations'))
            }
            className={`text-left rounded-xl border p-3 min-w-0 transition ${
              totalViolationCount > 0
                ? 'border-rose-300 dark:border-rose-700/80 bg-rose-50/80 dark:bg-rose-950/35 hover:bg-rose-100/80 dark:hover:bg-rose-950/50'
                : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50'
            }`}
          >
            <span
              className={`block text-[10px] sm:text-[11px] font-bold truncate ${
                totalViolationCount > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-400'
              }`}
            >
              ENGELLENEN İHLAL
            </span>
            <span
              className={`text-base sm:text-xl font-black ${
                totalViolationCount > 0
                  ? 'text-rose-700 dark:text-rose-300'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {totalViolationCount}
            </span>
            <span
              className={`block text-[10px] mt-0.5 truncate ${
                totalViolationCount > 0
                  ? 'text-rose-600/80 dark:text-rose-400/80 font-semibold'
                  : 'text-slate-400'
              }`}
            >
              cihaz kilidi ihlali
            </span>
          </button>
        </div>

        {/* CİHAZ KİLİDİ GÜVENLİK İHLALİ UYARI BANDI */}
        {totalViolationCount > 0 && (
          <div className="rounded-2xl border-2 border-rose-500/60 bg-rose-50/90 dark:bg-rose-950/40 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-rose-900 dark:text-rose-100 min-w-0">
              <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-extrabold">
                  Cihaz Kilidi İhlal Tespiti ({totalViolationCount} Engellenen Deneme)
                </p>
                <p className="text-[11px] text-rose-800/90 dark:text-rose-200/85 mt-0.5">
                  Farklı bir cihazdan giriş yapmaya çalışan plasiyer veya kilitli bir plasiyer cihazından farklı hesapla yapılan giriş denemeleri engellendi.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                setRoleFilter((prev) => (prev === 'violations' ? 'all' : 'violations'))
              }
              className="shrink-0 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-[11px] transition active:scale-95"
            >
              {roleFilter === 'violations' ? 'Tüm Logları Göster' : 'Sadece İhlalleri Göster'}
            </button>
          </div>
        )}

        {/* FİLTRE VE ARAMA ÇUBUĞU */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-1">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700 flex-wrap">
              <button
                type="button"
                onClick={() => setRoleFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  roleFilter === 'all'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Tümü
              </button>
              <button
                type="button"
                onClick={() => setRoleFilter('plasiyer')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  roleFilter === 'plasiyer'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Sadece Plasiyerler
              </button>
              <button
                type="button"
                onClick={() => setRoleFilter('violations')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition inline-flex items-center gap-1 ${
                  roleFilter === 'violations'
                    ? 'bg-rose-600 text-white shadow-2xs'
                    : totalViolationCount > 0
                      ? 'text-rose-600 dark:text-rose-400 font-extrabold'
                      : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <ShieldAlert className="w-3 h-3" />
                <span>İhlaller ({totalViolationCount})</span>
              </button>
            </div>

            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setDateFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  dateFilter === 'all'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Tüm Günler
              </button>
              <button
                type="button"
                onClick={() => setDateFilter('today')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  dateFilter === 'today'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Bugün
              </button>
            </div>
          </div>

          <div className="relative flex-1 sm:max-w-xs min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-no-autoscroll="true"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Plasiyer adı, kod veya saat ara..."
              className="w-full min-w-0 max-w-full pl-8 pr-8 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-10 border border-slate-200 dark:border-slate-800 text-center space-y-2">
          <RefreshCw className="w-6 h-6 animate-spin text-indigo-500 mx-auto" />
          <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
            Plasiyer giriş logları yükleniyor...
          </p>
        </div>
      ) : roleScopedEntries.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-10 border border-slate-200 dark:border-slate-800 text-center space-y-2">
          <Clock className="w-9 h-9 text-slate-300 dark:text-slate-600 mx-auto" />
          <p className="text-sm font-extrabold text-slate-700 dark:text-slate-200">
            Henüz kayıtlı giriş logu bulunmuyor.
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Plasiyerler kendi kullanıcı kodu ve şifreleriyle uygulamaya giriş yaptıkça saat kaçta ve toplam kaç kez giriş yaptıkları burada otomatik listelenir.
          </p>
        </div>
      ) : (
        <>
          {/* BÖLÜM 1: PLASİYER BAZLI TOPLAM GİRİŞ SAYISI ÖZETİ ("KAÇ KERE GİRİŞ YAPMIŞ") */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <User className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <h4 className="font-extrabold text-xs sm:text-sm text-slate-900 dark:text-white">
                  Plasiyer Bazlı Giriş Sayıları (Detay için plasiyere tıklayın)
                </h4>
              </div>

              {selectedRepCode && (
                <button
                  type="button"
                  onClick={() => setSelectedRepCode('')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-[11px] font-extrabold"
                >
                  <Filter className="w-3 h-3" />
                  <span>Filtre: {selectedRepCode} (Tümünü Göster ×)</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {repSummaries.map((rep) => {
                const isSelected = selectedRepCode === rep.repCode;
                return (
                  <button
                    key={rep.repCode}
                    type="button"
                    onClick={() =>
                      setSelectedRepCode((prev) => (prev === rep.repCode ? '' : rep.repCode))
                    }
                    className={`w-full text-left p-3.5 rounded-2xl border transition flex items-center justify-between gap-3 min-w-0 ${
                      isSelected
                        ? 'border-indigo-500 bg-indigo-50/80 dark:bg-indigo-950/40 ring-2 ring-indigo-500/30'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 hover:border-indigo-300 dark:hover:border-indigo-700'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-lg bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300">
                          {rep.repCode}
                        </span>
                        <span className="font-extrabold text-xs sm:text-sm text-slate-900 dark:text-white truncate">
                          {rep.fullName}
                        </span>
                        {rep.accountRole === 'manager' && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                            <ShieldCheck className="w-2.5 h-2.5" />
                            <span>Yönetici</span>
                          </span>
                        )}
                        {rep.blockedAttempts > 0 && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-rose-600 text-white">
                            <ShieldAlert className="w-2.5 h-2.5" />
                            <span>{rep.blockedAttempts} İhlal Engellendi</span>
                          </span>
                        )}
                      </div>

                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {rep.hasSuccessLogin ? (
                          <>
                            Son Giriş:{' '}
                            <strong className="text-slate-700 dark:text-slate-200">
                              {rep.lastDateTR} • {rep.lastTimeTR}
                            </strong>{' '}
                            ({rep.lastDeviceLabel})
                          </>
                        ) : (
                          <span className="text-rose-600 dark:text-rose-400 font-semibold">
                            Son Engellenen Deneme: {rep.lastDateTR} • {rep.lastTimeTR} ({rep.lastDeviceLabel})
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <span className="inline-block px-3 py-1 rounded-xl bg-indigo-600 text-white font-black text-xs sm:text-sm shadow-2xs">
                        {rep.totalLogins} Kez
                      </span>
                      <span className="block text-[10px] font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                        Bugün: {rep.todayLogins} kez
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* BÖLÜM 2: SAAT SAAT KRONOLOJİK GİRİŞ LİSTESİ ("SAAT KAÇTA GİRİŞ YAPMIŞ") */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <h4 className="font-extrabold text-xs sm:text-sm text-slate-900 dark:text-white">
                  Saat Saat Giriş Hareketleri ({filteredEntries.length} Kayıt)
                </h4>
              </div>
            </div>

            {groupedByDate.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                Seçili filtreye uygun giriş kaydı bulunamadı.
              </div>
            ) : (
              <div className="space-y-4">
                {groupedByDate.map((group) => (
                  <div key={group.isoDate || group.dateTR} className="space-y-2">
                    <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 text-[11px] font-extrabold text-slate-700 dark:text-slate-200">
                      <span>
                        {group.isToday ? `Bugün — ${group.dateTR}` : group.dateTR}
                      </span>
                      <div className="flex items-center gap-2">
                        {group.items.some((x) => x.status === 'blocked') && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-extrabold">
                            {group.items.filter((x) => x.status === 'blocked').length} İhlal
                          </span>
                        )}
                        <span className="text-indigo-600 dark:text-indigo-400">
                          {group.items.length} Kayıt
                        </span>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                      {group.items.map((item) => {
                        const isBlocked = item.status === 'blocked';
                        const isReset = item.eventType === 'device_reset';
                        const isFirstBind = item.eventType === 'device_bound';

                        return (
                          <div
                            key={item.id}
                            className={`px-3 sm:px-4 py-2.5 flex flex-col gap-2 transition ${
                              isBlocked
                                ? 'bg-rose-50/90 dark:bg-rose-950/35 border-l-4 border-l-rose-600'
                                : isReset
                                  ? 'bg-amber-50/70 dark:bg-amber-950/25 border-l-4 border-l-amber-500'
                                  : 'bg-white dark:bg-slate-900 hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2.5">
                              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                                {/* Saat Kutusu */}
                                <div
                                  className={`shrink-0 px-2.5 py-1.5 rounded-xl font-mono text-xs sm:text-sm font-black tracking-tight border ${
                                    isBlocked
                                      ? 'bg-rose-600 text-white border-rose-700'
                                      : isReset
                                        ? 'bg-amber-600 text-white border-amber-700'
                                        : 'bg-slate-900 dark:bg-indigo-950/90 text-white dark:text-indigo-200 border-slate-800 dark:border-indigo-800/60'
                                  }`}
                                >
                                  {item.timeTR}
                                </div>

                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-extrabold text-xs sm:text-sm text-slate-900 dark:text-white truncate">
                                      {item.fullName}
                                    </span>
                                    <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                      {item.repCode}
                                    </span>
                                    {item.accountRole === 'manager' && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                        Yönetici
                                      </span>
                                    )}
                                    {isFirstBind && !isBlocked && (
                                      <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                                        <Lock className="w-2.5 h-2.5" />
                                        <span>İlk Cihaz Kilidi Tanımlandı</span>
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    <Smartphone className="w-3 h-3 shrink-0" />
                                    <span className="truncate">{item.deviceLabel || 'Web Tarayıcı'}</span>
                                    <span>•</span>
                                    <span>{item.dateTR}</span>
                                  </div>
                                </div>
                              </div>

                              <div className="shrink-0 text-right">
                                {isBlocked ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 text-white font-extrabold text-[10px] sm:text-[11px] shadow-2xs">
                                    <ShieldAlert className="w-3 h-3 shrink-0" />
                                    <span>ENGELLENDİ</span>
                                  </span>
                                ) : isReset ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-400/50 text-amber-800 dark:text-amber-200 font-extrabold text-[10px] sm:text-[11px]">
                                    <Unlock className="w-3 h-3 shrink-0" />
                                    <span>KİLİT SIFIRLANDI</span>
                                  </span>
                                ) : (
                                  <span className="inline-block px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 font-extrabold text-[11px]">
                                    #{item.loginSequence || 1}. Giriş
                                  </span>
                                )}
                              </div>
                            </div>

                            {item.violationDetail && (isBlocked || isReset || isFirstBind) && (
                              <div
                                className={`rounded-xl px-3 py-2 text-[11px] leading-snug font-semibold flex items-start gap-2 ${
                                  isBlocked
                                    ? 'bg-rose-100/90 dark:bg-rose-950/70 text-rose-900 dark:text-rose-100 border border-rose-300 dark:border-rose-800/80'
                                    : isReset
                                      ? 'bg-amber-100/70 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300/70 dark:border-amber-800/60'
                                      : 'bg-indigo-50/80 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 border border-indigo-200/70 dark:border-indigo-800/60'
                                }`}
                              >
                                {isBlocked ? (
                                  <ShieldAlert className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                                ) : isReset ? (
                                  <Unlock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                ) : (
                                  <Lock className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                                )}
                                <span>{item.violationDetail}</span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
