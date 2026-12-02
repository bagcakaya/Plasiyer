import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  X,
  Building2,
  Search,
  FileText,
  Package,
  Camera,
  Image as ImageIcon,
  Save,
  Plus,
  Minus,
  Trash2,
  Eye,
  Download,
  Check,
  Share2,
  Printer,
  Copy,
  Pencil,
  CheckSquare,
  Square,
  ListChecks,
  FolderOpen,
  ImagePlus,
  CheckCircle2,
} from 'lucide-react';
import { db } from '../db';
import { useApp } from '../context/AppContext';
import { getEffectiveCompanyCode, resolveMediaAssetUrl } from '../services/apiService';
import {
  compressImageFileToDataUrl,
  quoteService,
  recalculateQuoteItems,
} from '../services/quoteService';
import {
  downloadQuotePdf,
  formatQuoteDateTR,
  formatQuoteMoney,
  getCurrencySymbol,
  preloadQuoteImages,
  preloadSingleImageForQuote,
  printQuoteDocument,
  shareQuotePdfDirectly,
} from '../utils/quoteExport';
import { QuotePreviewModal } from './QuotePreviewModal';
import type {
  Customer,
  Product,
  QuoteClause,
  QuoteCurrency,
  QuoteItem,
  QuoteRecord,
} from '../types';

interface CustomerQuoteModalProps {
  isOpen: boolean;
  customer?: Customer | null;
  initialEditQuote?: QuoteRecord | null;
  initialTab?: 'editor' | 'saved';
  onClose: () => void;
}

const UNIT_OPTIONS = [
  'Adet',
  'Koli',
  'Paket',
  'Kutu',
  'Kg',
  'Lt',
  'Metre',
  'Set',
  'Çuval',
  'Hizmet',
];

const VAT_OPTIONS = [0, 1, 10, 20];

const toLocalIsoDate = (d: Date = new Date()): string => {
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${day}`;
};

const addDaysIso = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return toLocalIsoDate(d);
};

const createEmptyQuoteItem = (index: number): QuoteItem => ({
  id: `qi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  productCode: `URN-${String(index).padStart(3, '0')}`,
  productName: '',
  description: '',
  image: undefined,
  quantity: 1,
  unit: 'Adet',
  unitPriceExclVat: 0,
  unitPriceInclVat: 0,
  discountPercent: 0,
  vatRate: 20,
  lineSubtotalExclVat: 0,
  lineVatAmount: 0,
  lineTotalInclVat: 0,
});

export const CustomerQuoteModal: React.FC<CustomerQuoteModalProps> = ({
  isOpen,
  customer,
  initialEditQuote = null,
  initialTab = 'editor',
  onClose,
}) => {
  const {
    userRole,
    isCompanyManager,
    salesRep,
    currentUser,
    serverConfig,
    companyIssuer,
    calculateCustomerPrice,
  } = useApp();

  const isManagerUser = isCompanyManager || userRole === 'admin';
  const companyCode = getEffectiveCompanyCode(serverConfig);

  // Varsayılan Hazırlayan Kuralı:
  // - Plasiyer ise giriş yapan plasiyerin Ad Soyadı
  // - Yönetici ise BOŞ ("") başlar; yönetici isterse kendi adını/soyadını veya firma adını elle yazar, yazmazsa boş geçilir!
  const getDefaultPreparedBy = (): string => {
    if (isManagerUser) return '';
    return (salesRep.name || currentUser?.name || '').trim();
  };

  const [activeModalTab, setActiveModalTab] = useState<'editor' | 'saved'>(initialTab);
  const [editingQuoteId, setEditingQuoteId] = useState<number | undefined>(undefined);
  const [createdAtIso, setCreatedAtIso] = useState<string>('');

  // Bölüm 1: Müşteri / Cari Alanları
  const [selectedCustObj, setSelectedCustObj] = useState<Customer | null>(customer || null);
  const [customerId, setCustomerId] = useState<string>(customer?.id || '');
  const [customerCode, setCustomerCode] = useState<string>(customer?.code || '');
  const [customerName, setCustomerName] = useState<string>(customer?.name || '');
  const [contactPerson, setContactPerson] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>(customer?.phone || '');
  const [customerAddress, setCustomerAddress] = useState<string>('');
  const [customerTaxInfo, setCustomerTaxInfo] = useState<string>('');

  // Bölüm 2: Teklif Bilgileri & Tasarım Formatı
  const [designMode, setDesignMode] = useState<'priced' | 'unpriced'>('priced');
  const [quoteNo, setQuoteNo] = useState<string>('TKL-2026-001');
  const [quoteTitle, setQuoteTitle] = useState<string>('');
  const [quoteDate, setQuoteDate] = useState<string>(() => toLocalIsoDate());
  const [validityDate, setValidityDate] = useState<string>(() => addDaysIso(7));
  const [currency, setCurrency] = useState<QuoteCurrency>('TRY');
  const [companyLogo, setCompanyLogo] = useState<string | null>(() =>
    quoteService.getCachedCompanyLogo(companyCode)
  );

  // Bölüm 3: Ürün / Hizmet Kalemleri
  const [showVat, setShowVat] = useState<boolean>(true);
  const [items, setItems] = useState<QuoteItem[]>(() => [createEmptyQuoteItem(1)]);
  // Kullanıcının o an yazdığı metin kutularında virgül/nokta silinmesin diye ham draft tutucu
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});

  // Bölüm 4: Belge Altı Maddeleri & Hazırlayan
  const [clauses, setClauses] = useState<QuoteClause[]>(() =>
    quoteService.getClauseTemplates(companyCode)
  );
  const [extraNote, setExtraNote] = useState<string>('');
  const [preparedBy, setPreparedBy] = useState<string>(() => getDefaultPreparedBy());

  // Alt Pencereler (Kayıtlı Cariler, Kayıtlı Ürünler, Canlı A4 Önizleme)
  const [isCustPickerOpen, setIsCustPickerOpen] = useState(false);
  const [custSearch, setCustSearch] = useState('');
  const [isProdPickerOpen, setIsProdPickerOpen] = useState(false);
  const [prodSearch, setProdSearch] = useState('');
  const [pickerQtyDrafts, setPickerQtyDrafts] = useState<Record<string, string>>({});
  const [previewQuote, setPreviewQuote] = useState<QuoteRecord | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const logoFileInputRef = useRef<HTMLInputElement | null>(null);

  const allCustomers = useLiveQuery(() => db.customers.toArray(), []) || [];
  const allProducts = useLiveQuery(() => db.products.toArray(), []) || [];
  const allSavedQuotes =
    useLiveQuery(() => db.quotes.orderBy('createdAt').reverse().toArray(), []) || [];

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 4000);
  };

  const applyCustomerFields = (cust: Customer | null) => {
    setSelectedCustObj(cust);
    if (!cust) return;
    setCustomerId(cust.id || '');
    setCustomerCode(cust.code || '');
    setCustomerName(cust.name || '');
    setCustomerPhone(cust.phone || '');
    const addrParts = [
      cust.address?.trim(),
      [cust.district?.trim(), cust.city?.trim()].filter(Boolean).join(' / '),
    ].filter(Boolean);
    setCustomerAddress(addrParts.join(' - '));
    const taxParts = [cust.taxOffice?.trim(), cust.taxNumber?.trim()].filter(Boolean);
    setCustomerTaxInfo(taxParts.join(' - '));
  };

  const loadQuoteIntoEditor = (q: QuoteRecord) => {
    setEditingQuoteId(q.id);
    setCreatedAtIso(q.createdAt || new Date().toISOString());
    setCustomerId(q.customerId || '');
    setCustomerCode(q.customerCode || '');
    setCustomerName(q.customerName || '');
    setContactPerson(q.contactPerson || '');
    setCustomerPhone(q.customerPhone || '');
    setCustomerAddress(q.customerAddress || '');
    setCustomerTaxInfo(q.customerTaxInfo || '');
    setDesignMode(q.designMode || 'priced');
    setQuoteNo(q.quoteNo || 'TKL-2026-001');
    setQuoteTitle(q.title || '');
    setQuoteDate(q.quoteDate || toLocalIsoDate());
    setValidityDate(q.validityDate || '');
    setCurrency(q.currency || 'TRY');
    setShowVat(q.showVat !== false);
    setItems(
      q.items && q.items.length > 0
        ? q.items.map((it) => ({ ...it }))
        : [createEmptyQuoteItem(1)]
    );
    setPriceDrafts({});
    setClauses(
      q.clauses && q.clauses.length > 0
        ? q.clauses.map((c) => ({ ...c }))
        : quoteService.getClauseTemplates(companyCode)
    );
    setExtraNote(q.extraNote || '');
    setPreparedBy(q.preparedBy ?? '');
    setActiveModalTab('editor');
    preloadQuoteImages(companyLogo, q.items);
  };

  const resetForNewQuote = async (cust?: Customer | null) => {
    setEditingQuoteId(undefined);
    setCreatedAtIso('');
    if (cust) {
      applyCustomerFields(cust);
    } else {
      setSelectedCustObj(null);
      setCustomerId('');
      setCustomerCode('');
      setCustomerName('');
      setCustomerPhone('');
      setCustomerAddress('');
      setCustomerTaxInfo('');
    }
    setContactPerson('');
    setDesignMode('priced');
    const nextNo = await quoteService.generateNextQuoteNo(companyCode);
    setQuoteNo(nextNo);
    setQuoteTitle('');
    setQuoteDate(toLocalIsoDate());
    setValidityDate(addDaysIso(7));
    setCurrency('TRY');
    setShowVat(true);
    setItems([createEmptyQuoteItem(1)]);
    setPriceDrafts({});
    setClauses(quoteService.getClauseTemplates(companyCode));
    setExtraNote('');
    setPreparedBy(getDefaultPreparedBy());
  };

  useEffect(() => {
    if (!isOpen) return;
    setActiveModalTab(initialTab);

    quoteService.fetchCompanyLogo(serverConfig).then((logo) => {
      if (logo) {
        setCompanyLogo(logo);
        preloadSingleImageForQuote(logo);
      }
    });
    quoteService.pullQuotesFromServer(serverConfig);

    if (initialEditQuote) {
      loadQuoteIntoEditor(initialEditQuote);
    } else {
      resetForNewQuote(customer || null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, customer?.id, initialEditQuote?.id, initialEditQuote?.quoteNo]);

  const calc = useMemo(() => recalculateQuoteItems(items, showVat), [items, showVat]);

  const scopedSavedQuotes = useMemo(() => {
    return allSavedQuotes.filter((q) => {
      if (
        companyCode &&
        companyCode !== '01' &&
        q.companyCode &&
        q.companyCode.toUpperCase() !== companyCode.toUpperCase()
      ) {
        return false;
      }
      if (!isManagerUser && salesRep.code) {
        if (
          q.salesRepCode &&
          q.salesRepCode.toUpperCase() !== salesRep.code.trim().toUpperCase()
        ) {
          return false;
        }
      }
      if (customer) {
        return (
          q.customerId === customer.id ||
          (q.customerCode && q.customerCode === customer.code) ||
          q.customerName.trim().toUpperCase() === customer.name.trim().toUpperCase()
        );
      }
      return true;
    });
  }, [allSavedQuotes, companyCode, isManagerUser, salesRep.code, customer]);

  const filteredCustomers = useMemo(() => {
    const q = custSearch.trim().toLocaleLowerCase('tr-TR');
    if (!q) return allCustomers.slice(0, 80);
    return allCustomers
      .filter(
        (c) =>
          c.name.toLocaleLowerCase('tr-TR').includes(q) ||
          c.code.toLocaleLowerCase('tr-TR').includes(q) ||
          (c.city || '').toLocaleLowerCase('tr-TR').includes(q) ||
          (c.district || '').toLocaleLowerCase('tr-TR').includes(q)
      )
      .slice(0, 80);
  }, [allCustomers, custSearch]);

  const filteredProducts = useMemo(() => {
    const q = prodSearch.trim().toLocaleLowerCase('tr-TR');
    if (!q) return allProducts.slice(0, 80);
    return allProducts
      .filter(
        (p) =>
          p.name.toLocaleLowerCase('tr-TR').includes(q) ||
          p.code.toLocaleLowerCase('tr-TR').includes(q) ||
          (p.barcode || '').toLocaleLowerCase('tr-TR').includes(q) ||
          (p.category || '').toLocaleLowerCase('tr-TR').includes(q)
      )
      .slice(0, 80);
  }, [allProducts, prodSearch]);

  if (!isOpen) return null;

  const currencySymbol = getCurrencySymbol(currency);

  const handleUploadCompanyLogo = async (dataUrl: string | null) => {
    setCompanyLogo(dataUrl);
    await quoteService.saveCompanyLogo(serverConfig, dataUrl);
    if (dataUrl) {
      await preloadSingleImageForQuote(dataUrl);
    }
  };

  const handleLogoInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const compressed = await compressImageFileToDataUrl(file, 520, 'image/png');
      await handleUploadCompanyLogo(compressed);
      showToast('Firma logosu kaydedildi.');
    } catch (err: any) {
      showToast(err?.message || 'Logo yüklenemedi.');
    }
  };

  const updateItemField = (itemId: string, patch: Partial<QuoteItem>) => {
    setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, ...patch } : it)));
  };

  const handleExclPriceChange = (item: QuoteItem, rawVal: string) => {
    const draftKey = `${item.id}:excl`;
    setPriceDrafts((prev) => {
      const next = { ...prev, [draftKey]: rawVal };
      delete next[`${item.id}:incl`];
      return next;
    });
    const parsed = parseFloat(rawVal.replace(',', '.'));
    const excl = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    const vatMult = showVat ? 1 + (item.vatRate ?? 20) / 100 : 1;
    updateItemField(item.id, {
      unitPriceExclVat: excl,
      unitPriceInclVat: Number((excl * vatMult).toFixed(2)),
    });
  };

  const handleInclPriceChange = (item: QuoteItem, rawVal: string) => {
    const draftKey = `${item.id}:incl`;
    setPriceDrafts((prev) => {
      const next = { ...prev, [draftKey]: rawVal };
      delete next[`${item.id}:excl`];
      return next;
    });
    const parsed = parseFloat(rawVal.replace(',', '.'));
    const incl = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    const vatMult = showVat ? 1 + (item.vatRate ?? 20) / 100 : 1;
    updateItemField(item.id, {
      unitPriceInclVat: incl,
      unitPriceExclVat: Number((incl / vatMult).toFixed(4)),
    });
  };

  const clearItemDraft = (itemId: string) => {
    setPriceDrafts((prev) => {
      const next = { ...prev };
      delete next[`${itemId}:excl`];
      delete next[`${itemId}:incl`];
      return next;
    });
  };

  const handleItemImageUpload = async (itemId: string, file?: File | null) => {
    if (!file) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 360, 'image/jpeg');
      updateItemField(itemId, { image: dataUrl });
      await preloadSingleImageForQuote(dataUrl);
      showToast('Ürün görseli eklendi.');
    } catch (err: any) {
      showToast(err?.message || 'Ürün görseli okunamadı.');
    }
  };

  const findQuoteItemForProduct = (prod: Product): QuoteItem | undefined => {
    return items.find(
      (it) =>
        it.productName.trim().length > 0 &&
        (it.productId === prod.id || (Boolean(prod.code) && it.productCode === prod.code))
    );
  };

  const removeQuoteItemById = (itemId: string) => {
    setItems((prev) => {
      const filtered = prev.filter((x) => x.id !== itemId);
      return filtered.length > 0 ? filtered : [createEmptyQuoteItem(1)];
    });
  };

  const clearPickerQtyDraft = (prodId: string) => {
    setPickerQtyDrafts((prev) => {
      if (!(prodId in prev)) return prev;
      const next = { ...prev };
      delete next[prodId];
      return next;
    });
  };

  const handleAddCatalogProduct = (prod: Product) => {
    clearPickerQtyDraft(prod.id);
    const existing = findQuoteItemForProduct(prod);
    if (existing) {
      updateItemField(existing.id, {
        quantity: Number((existing.quantity + 1).toFixed(4)),
      });
      return;
    }

    const priceInfo = calculateCustomerPrice(prod, selectedCustObj);
    const vatRate = prod.vatRate ?? 20;
    const vatMult = showVat ? 1 + vatRate / 100 : 1;
    // ERP12 katalog fiyatları KDV Dahil olduğu için KDV Hariç birim fiyatı otomatik ayrıştırılır
    const baseIncl = Number((priceInfo.standardPrice || prod.price1 || 0).toFixed(2));
    const baseExcl = Number((baseIncl / vatMult).toFixed(4));

    const newItem: QuoteItem = {
      id: `qi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      productId: prod.id,
      productCode: prod.code || '',
      productName: prod.name || '',
      description: prod.category || '',
      image: prod.image,
      quantity: 1,
      unit: prod.unit || 'Adet',
      unitPriceExclVat: baseExcl,
      unitPriceInclVat: baseIncl,
      discountPercent: priceInfo.discountPercent || 0,
      vatRate,
      lineSubtotalExclVat: 0,
      lineVatAmount: 0,
      lineTotalInclVat: 0,
    };

    if (prod.image) {
      preloadSingleImageForQuote(prod.image);
    }

    setItems((prev) => {
      // İlk satır tamamen boşsa onun yerine yaz, değilse sona ekle
      if (
        prev.length === 1 &&
        !prev[0].productName.trim() &&
        prev[0].unitPriceExclVat === 0
      ) {
        return [newItem];
      }
      return [...prev, newItem];
    });
  };

  const handleSaveItemToCatalog = async (item: QuoteItem) => {
    if (!item.productName.trim()) {
      showToast('Kataloğa kaydetmek için önce ürün/hizmet adı giriniz.');
      return;
    }
    const code = item.productCode.trim() || `TKL-URN-${Date.now().toString().slice(-4)}`;
    const vatMult = 1 + (item.vatRate ?? 20) / 100;
    const inclPrice = Number((item.unitPriceExclVat * vatMult).toFixed(2));

    const newProd: Product = {
      id: item.productId || code,
      code,
      barcode: code,
      name: item.productName.trim(),
      category: item.description?.trim() || 'Teklif Ürünleri',
      unit: item.unit || 'Adet',
      vatRate: item.vatRate ?? 20,
      price1: inclPrice,
      price2: inclPrice,
      price3: inclPrice,
      stockQuantity: 100,
      image: item.image,
    };

    await db.products.put(newProd);
    showToast(`"${newProd.name}" ürün kataloğuna kaydedildi.`);
  };

  const handleAddClauseTemplate = () => {
    const newClause: QuoteClause = {
      id: `cl-${Date.now()}`,
      title: 'Özel Koşul',
      content: 'Bu teklife özel koşul metnini buraya yazabilirsiniz.',
      selected: true,
    };
    const next = [...clauses, newClause];
    setClauses(next);
    quoteService.saveClauseTemplates(companyCode, next);
  };

  const toggleClauseSelected = (id: string) => {
    const next = clauses.map((c) => (c.id === id ? { ...c, selected: !c.selected } : c));
    setClauses(next);
    quoteService.saveClauseTemplates(companyCode, next);
  };

  const updateClauseField = (id: string, patch: Partial<QuoteClause>) => {
    const next = clauses.map((c) => (c.id === id ? { ...c, selected: true, ...patch } : c));
    setClauses(next);
    quoteService.saveClauseTemplates(companyCode, next);
  };

  const buildCurrentQuoteRecord = (): QuoteRecord => {
    const recalculated = recalculateQuoteItems(items, showVat);
    const nowIso = new Date().toISOString();
    return {
      id: editingQuoteId,
      quoteNo: quoteNo.trim() || `TKL-${new Date().getFullYear()}-001`,
      companyCode,
      designMode,
      title: quoteTitle.trim(),
      quoteDate: quoteDate || toLocalIsoDate(),
      validityDate: validityDate || undefined,
      currency,
      showVat,
      customerId: customerId || undefined,
      customerCode: customerCode || undefined,
      customerName: customerName.trim() || 'MÜŞTERİ / CARİ',
      contactPerson: contactPerson.trim() || undefined,
      customerPhone: customerPhone.trim() || undefined,
      customerAddress: customerAddress.trim() || undefined,
      customerTaxInfo: customerTaxInfo.trim() || undefined,
      salesRepCode: salesRep.code || currentUser?.code || '',
      preparedBy: preparedBy.trim(),
      items: recalculated.items.filter(
        (it, idx, arr) => it.productName.trim().length > 0 || arr.length === 1 || idx === 0
      ),
      subtotal: recalculated.subtotal,
      totalDiscount: recalculated.totalDiscount,
      totalVat: recalculated.totalVat,
      grandTotal: recalculated.grandTotal,
      clauses,
      extraNote: extraNote.trim() || undefined,
      createdAt: createdAtIso || nowIso,
      updatedAt: nowIso,
    };
  };

  const validateBeforeSave = (): boolean => {
    if (!customerName.trim()) {
      showToast('Lütfen Cari / Müşteri Ünvanı seçin veya yazın.');
      return false;
    }
    const hasNamedItem = items.some((it) => it.productName.trim().length > 0);
    if (!hasNamedItem) {
      showToast('Lütfen en az 1 ürün veya hizmet kalemi girin.');
      return false;
    }
    return true;
  };

  const handleSaveQuoteOnly = async (): Promise<QuoteRecord | null> => {
    if (!validateBeforeSave()) return null;
    setIsSaving(true);
    try {
      const record = buildCurrentQuoteRecord();
      const saved = await quoteService.saveQuote(record, serverConfig);
      setEditingQuoteId(saved.id);
      setCreatedAtIso(saved.createdAt);
      await preloadQuoteImages(companyLogo, saved.items);
      showToast(`"${saved.quoteNo}" numaralı teklif kaydedildi.`);
      return saved;
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAndDownloadPdf = async () => {
    const saved = await handleSaveQuoteOnly();
    if (!saved) return;
    const fn = downloadQuotePdf(saved, companyIssuer, companyLogo, saved.designMode);
    showToast(`"${fn}" kaydedildi ve indirildi.`);
  };

  const handleDirectWhatsAppFromEditor = async () => {
    if (!validateBeforeSave()) return;
    const currentRecord = buildCurrentQuoteRecord();
    // Önce senkron PDF paylaşımını kullanıcı tıklama anında tetikle (User Gesture korunur!)
    const sharePromise = shareQuotePdfDirectly(
      currentRecord,
      companyIssuer,
      companyLogo,
      currentRecord.designMode
    );
    quoteService.saveQuote(currentRecord, serverConfig).then((saved) => {
      setEditingQuoteId(saved.id);
      setCreatedAtIso(saved.createdAt);
    });
    const res = await sharePromise;
    if (!res.aborted) {
      showToast(
        res.sharedNatively
          ? `"${res.fileName}" doğrudan WhatsApp üzerinden paylaşıldı.`
          : `"${res.fileName}" indirildi ve WhatsApp açıldı.`
      );
    }
  };

  const handleDuplicateSavedQuote = async (q: QuoteRecord) => {
    const nextNo = await quoteService.generateNextQuoteNo(companyCode);
    const copy: QuoteRecord = {
      ...q,
      id: undefined,
      quoteNo: nextNo,
      quoteDate: toLocalIsoDate(),
      validityDate: addDaysIso(7),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const saved = await quoteService.saveQuote(copy, serverConfig);
    loadQuoteIntoEditor(saved);
    showToast(`Teklif "${saved.quoteNo}" numarasıyla çoğaltıldı.`);
  };

  const handleDeleteSavedQuote = async (q: QuoteRecord) => {
    if (!window.confirm(`"${q.quoteNo}" numaralı teklifi silmek istediğinize emin misiniz?`)) {
      return;
    }
    await quoteService.deleteQuote(q, serverConfig);
    if (editingQuoteId && q.id === editingQuoteId) {
      await resetForNewQuote(customer || null);
    }
    showToast(`"${q.quoteNo}" silindi.`);
  };

  const selectedClausesList = clauses.filter((c) => c.selected);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-0 sm:p-4 animate-fadeIn">
      <div className="bg-slate-50 dark:bg-slate-950 w-full h-full sm:h-auto sm:max-h-[94vh] sm:max-w-5xl sm:rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* ÜST BAŞLIK & SEKME GEÇİŞİ */}
        <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-600 dark:text-sky-400">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">
                  {editingQuoteId ? `Teklif Düzeltme (${quoteNo})` : 'Kurumsal Teklif Hazırla'}
                </h2>
                {editingQuoteId && (
                  <button
                    type="button"
                    onClick={() => resetForNewQuote(customer || null)}
                    className="px-2.5 py-0.5 rounded-full bg-sky-100 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300 text-[11px] font-bold hover:bg-sky-200 transition"
                  >
                    + Yeni Teklif Aç
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {companyIssuer.brandName || companyIssuer.legalName} • Fiyatlı & Fiyatsız PDF / WhatsApp Teklif Modülü
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setActiveModalTab('editor')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  activeModalTab === 'editor'
                    ? 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                📝 Teklif Formu
              </button>
              <button
                type="button"
                onClick={() => setActiveModalTab('saved')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                  activeModalTab === 'saved'
                    ? 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>Kayıtlı Teklifler ({scopedSavedQuotes.length})</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-300 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* BİLDİRİM BANNER */}
        {toastMsg && (
          <div className="shrink-0 bg-emerald-50 dark:bg-emerald-500/15 border-b border-emerald-200 dark:border-emerald-500/30 px-4 sm:px-6 py-2 flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}

        {/* İÇERİK GÖVDESİ */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-5">
          {activeModalTab === 'saved' ? (
            /* KAYITLI TEKLİFLER SEKMESİ (GÖRSEL-7 TÜM AKSİYON BUTONLARI) */
            <div className="space-y-3">
              {scopedSavedQuotes.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center">
                  <FileText className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
                  <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                    Henüz kayıtlı teklif bulunmuyor.
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Teklif Formu sekmesinden yeni fiyatlı veya fiyatsız teklif oluşturabilirsiniz.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveModalTab('editor')}
                    className="mt-4 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold transition"
                  >
                    + Yeni Teklif Hazırla
                  </button>
                </div>
              ) : (
                scopedSavedQuotes.map((q) => (
                  <div
                    key={q.id || q.quoteNo}
                    className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="px-2.5 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 font-extrabold text-xs">
                            {q.quoteNo}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                              q.designMode === 'unpriced'
                                ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                : 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {q.designMode === 'unpriced' ? '📋 Fiyatsız Liste' : '💰 Fiyatlı Teklif'}
                          </span>
                          <span className="text-xs text-slate-400">
                            {formatQuoteDateTR(q.quoteDate)}
                          </span>
                        </div>
                        <h4 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white mt-1">
                          {q.customerName}
                        </h4>
                        {q.title && (
                          <p className="text-xs text-slate-500 dark:text-slate-400">{q.title}</p>
                        )}
                        <div className="text-[11px] text-slate-400 mt-1">
                          {q.items?.length || 0} Kalem Ürün
                          {q.preparedBy?.trim() ? ` • Hazırlayan: ${q.preparedBy}` : ''}
                        </div>
                      </div>

                      {q.designMode !== 'unpriced' && (
                        <div className="text-right">
                          <span className="text-xs text-slate-400 block">Genel Toplam</span>
                          <span className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                            {formatQuoteMoney(
                              q.showVat ? q.grandTotal : q.subtotal,
                              q.currency || 'TRY'
                            )}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* GÖRSEL-7 BİREBİR AKSİYON BUTONLARI */}
                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            preloadQuoteImages(companyLogo, q.items);
                            setPreviewQuote(q);
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-sky-50 hover:bg-sky-100 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30 text-xs font-bold transition active:scale-95"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Önizle</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const fn = downloadQuotePdf(q, companyIssuer, companyLogo, 'priced');
                            showToast(`"${fn}" indirildi.`);
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Fiyatlı PDF</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const fn = downloadQuotePdf(q, companyIssuer, companyLogo, 'unpriced');
                            showToast(`"${fn}" indirildi.`);
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Fiyatsız Liste PDF</span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            printQuoteDocument(q, companyIssuer, companyLogo, q.designMode)
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition active:scale-95"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Yazdır</span>
                        </button>

                        <button
                          type="button"
                          onClick={async () => {
                            const res = await shareQuotePdfDirectly(
                              q,
                              companyIssuer,
                              companyLogo,
                              q.designMode
                            );
                            if (!res.aborted) {
                              showToast(
                                res.sharedNatively
                                  ? `"${res.fileName}" paylaşıldı.`
                                  : `"${res.fileName}" indirildi ve WhatsApp açıldı.`
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 text-xs font-bold transition active:scale-95"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>WhatsApp</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDuplicateSavedQuote(q)}
                          className="p-2 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition"
                          title="Teklifi Çoğalt / Kopyala"
                        >
                          <Copy className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => loadQuoteIntoEditor(q)}
                          className="inline-flex items-center gap-1 px-3 py-2 rounded-full bg-amber-50 hover:bg-amber-100 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 text-xs font-bold transition"
                          title="Fiyatlarda ve kalemlerde düzeltme yap"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Düzelt</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSavedQuote(q)}
                          className="p-2 rounded-full bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 transition"
                          title="Teklifi Sil"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            /* TEKLİF HAZIRLAMA & DÜZELTME FORMU (GÖRSEL 2, 3, 4, 5) */
            <>
              {/* BÖLÜM 1: MÜŞTERİ / CARİ SEÇİMİ (GÖRSEL-2) */}
              <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-2xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
                      1. MÜŞTERİ / CARİ SEÇİMİ (LİSTEDEN SEÇİN VEYA MANUEL YAZIN)
                    </h3>
                  </div>

                  <button
                    type="button"
                    onClick={() => setIsCustPickerOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>Kayıtlı Carilerden Seç ({allCustomers.length})</span>
                  </button>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Cari / Müşteri Ünvanı * (Seçin veya Elle Yazın)
                    </label>
                    <input
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Cari seçin veya müşteri/firma adını doğrudan buraya yazın..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                        İlgili Yetkili Kişi
                      </label>
                      <input
                        type="text"
                        value={contactPerson}
                        onChange={(e) => setContactPerson(e.target.value)}
                        placeholder="Örn: Ahmet Bey"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                        Müşteri Telefonu
                      </label>
                      <input
                        type="text"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="05XX XXX XX XX"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Müşteri Adresi (İsteğe Bağlı)
                    </label>
                    <input
                      type="text"
                      value={customerAddress}
                      onChange={(e) => setCustomerAddress(e.target.value)}
                      placeholder="Müşteri açık adresi..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Vergi Dairesi / Vergi veya T.C. No (İsteğe Bağlı)
                    </label>
                    <input
                      type="text"
                      value={customerTaxInfo}
                      onChange={(e) => setCustomerTaxInfo(e.target.value)}
                      placeholder="Örn: Kazımkarabekir V.D. - 1234567890"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                </div>
              </section>

              {/* BÖLÜM 2: TEKLİF BİLGİLERİ, TASARIM FORMATI VE FİRMA LOGOSU (GÖRSEL-3) */}
              <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-2xs space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-2 pt-1">
                    <FileText className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
                      2. TEKLİF BİLGİLERİ, TASARIM FORMATI VE AÇIKLAMA
                    </h3>
                  </div>

                  {/* Sol Üstte Çıkacak Firma Logosu Kontrolü */}
                  <div className="flex flex-col items-start sm:items-end gap-1">
                    <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5">
                      <input
                        ref={logoFileInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={handleLogoInputChange}
                      />
                      {companyLogo ? (
                        <img
                          src={companyLogo}
                          alt="Firma Logosu"
                          className="h-7 max-w-[90px] object-contain rounded-xs bg-white px-1"
                        />
                      ) : (
                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          Firma Logosu Yok
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => logoFileInputRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold transition"
                      >
                        <ImagePlus className="w-3.5 h-3.5" />
                        <span>{companyLogo ? 'Logoyu Değiştir' : 'Firma Logosu Ekle'}</span>
                      </button>
                      {companyLogo && (
                        <button
                          type="button"
                          onClick={() => handleUploadCompanyLogo(null)}
                          className="text-[11px] font-bold text-rose-500 hover:text-rose-600 px-1"
                          title="Logoyu Kaldır"
                        >
                          Kaldır
                        </button>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-400 dark:text-slate-500 font-medium px-1">
                      Firmanıza ait logoyu ekleyiniz
                    </span>
                  </div>
                </div>

                {/* Fiyatlı vs Fiyatsız Tasarım Seçici */}
                <div className="inline-flex flex-wrap rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-1 gap-1">
                  <button
                    type="button"
                    onClick={() => setDesignMode('priced')}
                    className={`px-4 py-2 rounded-xl text-xs font-extrabold transition ${
                      designMode === 'priced'
                        ? 'bg-sky-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60'
                    }`}
                  >
                    💰 Fiyatlı Teklif Tasarımı
                  </button>
                  <button
                    type="button"
                    onClick={() => setDesignMode('unpriced')}
                    className={`px-4 py-2 rounded-xl text-xs font-extrabold transition ${
                      designMode === 'unpriced'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60'
                    }`}
                  >
                    📋 Fiyatsız Liste Tasarımı (Sadece Ürün İsimleri)
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Teklif No
                    </label>
                    <input
                      type="text"
                      value={quoteNo}
                      onChange={(e) => setQuoteNo(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm font-extrabold text-sky-700 dark:text-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                  <div className="sm:col-span-8">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Teklif Konusu / Başlığı
                    </label>
                    <input
                      type="text"
                      value={quoteTitle}
                      onChange={(e) => setQuoteTitle(e.target.value)}
                      placeholder="Örn: Toptan Ürün Tedariği ve Özel Fiyat Teklifi"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Teklif Tarihi
                    </label>
                    <input
                      type="date"
                      value={quoteDate}
                      onChange={(e) => setQuoteDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Geçerlilik Tarihi
                    </label>
                    <input
                      type="date"
                      value={validityDate}
                      onChange={(e) => setValidityDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Para Birimi
                    </label>
                    <select
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value as QuoteCurrency)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    >
                      <option value="TRY">₺ TRY (Türk Lirası)</option>
                      <option value="USD">$ USD (Amerikan Doları)</option>
                      <option value="EUR">€ EUR (Euro)</option>
                    </select>
                  </div>
                </div>
              </section>

              {/* BÖLÜM 3: ÜRÜN / HİZMET KALEMLERİ VE GÖRSELLERİ (GÖRSEL-4) */}
              <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-2xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Package className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
                      3. ÜRÜN / HİZMET KALEMLERİ VE GÖRSELLERİ ({calc.items.length} KALEM)
                    </h3>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setIsProdPickerOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
                    >
                      <Package className="w-3.5 h-3.5" />
                      <span>Kayıtlı Ürünlerden Seç ({allProducts.length})</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setItems((prev) => [...prev, createEmptyQuoteItem(prev.length + 1)])
                      }
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition active:scale-95"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Yeni Satır Ekle</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-3">
                  {calc.items.map((item, idx) => {
                    const resolvedThumb = item.image
                      ? item.image.startsWith('data:')
                        ? item.image
                        : resolveMediaAssetUrl(item.image) || item.image
                      : undefined;

                    const exclDraft = priceDrafts[`${item.id}:excl`];
                    const inclDraft = priceDrafts[`${item.id}:incl`];

                    return (
                      <div
                        key={item.id}
                        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/50 p-3.5 sm:p-4 space-y-3"
                      >
                        <div className="flex flex-col md:flex-row gap-4">
                          {/* Sol: Ürün Görseli + Kamera / Galeri */}
                          <div className="shrink-0 flex flex-row md:flex-col items-center gap-2">
                            <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex flex-col items-center justify-center overflow-hidden relative">
                              {resolvedThumb ? (
                                <>
                                  <img
                                    src={resolvedThumb}
                                    alt={item.productName}
                                    className="w-full h-full object-contain p-1"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => updateItemField(item.id, { image: undefined })}
                                    className="absolute top-1 right-1 w-5 h-5 rounded-full bg-slate-900/70 text-white flex items-center justify-center text-[10px]"
                                    title="Görseli Kaldır"
                                  >
                                    ×
                                  </button>
                                </>
                              ) : (
                                <>
                                  <ImageIcon className="w-6 h-6 text-slate-300 dark:text-slate-600 mb-1" />
                                  <span className="text-[10px] font-semibold text-slate-400">
                                    Ürün Görseli
                                  </span>
                                </>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              <label className="cursor-pointer inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-sky-200 dark:border-sky-500/30 bg-sky-50/80 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 text-[11px] font-bold hover:bg-sky-100 transition">
                                <Camera className="w-3 h-3" />
                                <span>Kamera</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  capture="environment"
                                  className="hidden"
                                  onChange={(e) => {
                                    handleItemImageUpload(item.id, e.target.files?.[0]);
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                              <label className="cursor-pointer inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-purple-200 dark:border-purple-500/30 bg-purple-50/80 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300 text-[11px] font-bold hover:bg-purple-100 transition">
                                <ImageIcon className="w-3 h-3" />
                                <span>Galeri</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    handleItemImageUpload(item.id, e.target.files?.[0]);
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            </div>
                          </div>

                          {/* Sağ: Stok Kodu, Ürün Adı, Açıklama ve Fiyat Girdileri */}
                          <div className="flex-1 space-y-2.5">
                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                              <div className="sm:col-span-3">
                                <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                                  #{idx + 1} STOK KODU
                                </label>
                                <input
                                  type="text"
                                  value={item.productCode}
                                  onChange={(e) =>
                                    updateItemField(item.id, { productCode: e.target.value })
                                  }
                                  placeholder="URN-001"
                                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500"
                                />
                              </div>

                              <div className="sm:col-span-8">
                                <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                                  ÜRÜN / HİZMET ADI *
                                </label>
                                <input
                                  type="text"
                                  value={item.productName}
                                  onChange={(e) =>
                                    updateItemField(item.id, { productName: e.target.value })
                                  }
                                  placeholder="Ürün veya hizmet adını yazınız..."
                                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                                />
                              </div>

                              <div className="sm:col-span-1 flex justify-end">
                                {items.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setItems((prev) => prev.filter((x) => x.id !== item.id))
                                    }
                                    className="p-2 rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition"
                                    title="Satırı Sil"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            </div>

                            <input
                              type="text"
                              value={item.description || ''}
                              onChange={(e) =>
                                updateItemField(item.id, { description: e.target.value })
                              }
                              placeholder="Ürün teknik özellikleri, marka/model veya satır açıklaması (İsteğe bağlı)..."
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-sky-500"
                            />

                            {/* Miktar, Birim, Birim Fiyat, KDV Dahil, İskonto %, KDV % */}
                            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                              <div>
                                <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">
                                  MİKTAR
                                </label>
                                <div className="flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden focus-within:ring-2 focus-within:ring-sky-500">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPriceDrafts((prev) => {
                                        const next = { ...prev };
                                        delete next[`${item.id}:qty`];
                                        return next;
                                      });
                                      updateItemField(item.id, {
                                        quantity: Math.max(
                                          1,
                                          Number((item.quantity - 1).toFixed(4))
                                        ),
                                      });
                                    }}
                                    className="px-2 py-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition active:scale-95"
                                    title="Azalt (-)"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={
                                      priceDrafts[`${item.id}:qty`] !== undefined
                                        ? priceDrafts[`${item.id}:qty`]
                                        : String(item.quantity)
                                    }
                                    onFocus={(e) => e.currentTarget.select()}
                                    onChange={(e) => {
                                      const raw = e.target.value.replace(/[^0-9.,]/g, '');
                                      setPriceDrafts((prev) => ({
                                        ...prev,
                                        [`${item.id}:qty`]: raw,
                                      }));
                                      const parsed = parseFloat(raw.replace(',', '.'));
                                      if (Number.isFinite(parsed) && parsed > 0) {
                                        updateItemField(item.id, {
                                          quantity: Number(parsed.toFixed(4)),
                                        });
                                      }
                                    }}
                                    onBlur={() => {
                                      setPriceDrafts((prev) => {
                                        const next = { ...prev };
                                        delete next[`${item.id}:qty`];
                                        return next;
                                      });
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') e.currentTarget.blur();
                                    }}
                                    className="w-full min-w-0 py-2 text-xs font-extrabold text-center text-slate-900 dark:text-white bg-transparent focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPriceDrafts((prev) => {
                                        const next = { ...prev };
                                        delete next[`${item.id}:qty`];
                                        return next;
                                      });
                                      updateItemField(item.id, {
                                        quantity: Number((item.quantity + 1).toFixed(4)),
                                      });
                                    }}
                                    className="px-2 py-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition active:scale-95"
                                    title="Artır (+)"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>

                              <div>
                                <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">
                                  BİRİM
                                </label>
                                <select
                                  value={item.unit || 'Adet'}
                                  onChange={(e) =>
                                    updateItemField(item.id, { unit: e.target.value })
                                  }
                                  className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                                >
                                  {UNIT_OPTIONS.map((u) => (
                                    <option key={u} value={u}>
                                      {u}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              {designMode === 'priced' && (
                                <>
                                  <div>
                                    <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">
                                      BİRİM FİYAT ({currencySymbol})
                                    </label>
                                    <input
                                      type="number"
                                      min="0"
                                      step="any"
                                      value={
                                        exclDraft !== undefined
                                          ? exclDraft
                                          : Number(item.unitPriceExclVat.toFixed(2))
                                      }
                                      onChange={(e) => handleExclPriceChange(item, e.target.value)}
                                      onBlur={() => clearItemDraft(item.id)}
                                      className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-right text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-extrabold uppercase text-emerald-600 dark:text-emerald-400 mb-1">
                                      KDV DAHİL ({currencySymbol})
                                    </label>
                                    <input
                                      type="number"
                                      min="0"
                                      step="any"
                                      value={
                                        inclDraft !== undefined
                                          ? inclDraft
                                          : Number(item.unitPriceInclVat.toFixed(2))
                                      }
                                      onChange={(e) => handleInclPriceChange(item, e.target.value)}
                                      onBlur={() => clearItemDraft(item.id)}
                                      className="w-full px-3 py-2 rounded-xl border border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-500/10 text-xs font-extrabold text-right text-emerald-700 dark:text-emerald-300 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">
                                      İSKONTO %
                                    </label>
                                    <input
                                      type="number"
                                      min="0"
                                      max="99.9"
                                      step="any"
                                      value={item.discountPercent || 0}
                                      onChange={(e) =>
                                        updateItemField(item.id, {
                                          discountPercent: Math.max(
                                            0,
                                            Math.min(99.9, Number(e.target.value) || 0)
                                          ),
                                        })
                                      }
                                      className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-center text-rose-600 dark:text-rose-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">
                                      KDV %
                                    </label>
                                    <select
                                      value={item.vatRate ?? 20}
                                      onChange={(e) => {
                                        clearItemDraft(item.id);
                                        updateItemField(item.id, {
                                          vatRate: Number(e.target.value),
                                        });
                                      }}
                                      className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                                    >
                                      {VAT_OPTIONS.map((v) => (
                                        <option key={v} value={v}>
                                          %{v}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                </>
                              )}
                            </div>

                            {/* Satır Alt Çubuğu: Kataloğa Kaydet & Satır Tutarı */}
                            <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => handleSaveItemToCatalog(item)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-300 dark:border-emerald-500/30 bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-bold transition"
                              >
                                <Save className="w-3.5 h-3.5" />
                                <span>Ürünü Kataloğa Kaydet</span>
                              </button>

                              {designMode === 'priced' && (
                                <div className="text-xs text-slate-500 dark:text-slate-400">
                                  Satır Tutarı:{' '}
                                  <span className="font-extrabold text-slate-900 dark:text-white text-sm">
                                    {formatQuoteMoney(item.lineSubtotalExclVat, currency)}
                                  </span>{' '}
                                  {showVat && (
                                    <span className="font-bold text-emerald-600 dark:text-emerald-400">
                                      (KDV Dahil: {formatQuoteMoney(item.lineTotalInclVat, currency)})
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Bölüm 3 Alt Özet & KDV Seçeneği */}
                {designMode === 'priced' && (
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                    <button
                      type="button"
                      onClick={() => setShowVat((prev) => !prev)}
                      className="inline-flex items-center gap-2 text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200"
                    >
                      {showVat ? (
                        <CheckSquare className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                      ) : (
                        <Square className="w-5 h-5 text-slate-400" />
                      )}
                      <span>Teklifte KDV Hesaplansın ve Gösterilsin</span>
                    </button>

                    <div className="w-full sm:w-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 px-5 py-3.5 flex flex-wrap items-center gap-5">
                      <div>
                        <span className="block text-[11px] font-bold text-slate-400">
                          Ara Toplam
                        </span>
                        <span className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
                          {formatQuoteMoney(calc.subtotal, currency)}
                        </span>
                      </div>
                      {showVat && (
                        <div>
                          <span className="block text-[11px] font-bold text-slate-400">
                            KDV Toplamı
                          </span>
                          <span className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
                            {formatQuoteMoney(calc.totalVat, currency)}
                          </span>
                        </div>
                      )}
                      <div className="pl-4 border-l border-slate-200 dark:border-slate-700">
                        <span className="block text-[11px] font-extrabold text-sky-600 dark:text-sky-400 uppercase">
                          GENEL TOPLAM
                        </span>
                        <span className="text-lg sm:text-xl font-black text-slate-900 dark:text-white">
                          {formatQuoteMoney(
                            showVat ? calc.grandTotal : calc.subtotal,
                            currency
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {/* BÖLÜM 4: BELGE ALTI YAZI SEÇİMİ VE HAZIRLAYAN YETKİLİ (GÖRSEL-5) */}
              <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-2xs space-y-4">
                <div>
                  <div className="flex items-center gap-2">
                    <ListChecks className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
                      4. BELGE ALTI YAZI SEÇİMİ (ÖDEME KOŞULLARI, TESLİMAT, TERMİN TARİHİ VB.)
                    </h3>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Teklifin altında çıkmasını istediğiniz maddeleri işaretleyin; seçilen maddelerin metnini bu teklife özel değiştirebilirsiniz.
                  </p>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={handleAddClauseTemplate}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition active:scale-95"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ Yeni Belge Altı Şablonu Ekle</span>
                  </button>
                </div>

                {/* Seçilebilir Şablon Rozetleri */}
                <div className="flex flex-wrap gap-2">
                  {clauses.map((cl) => (
                    <button
                      key={cl.id}
                      type="button"
                      onClick={() => toggleClauseSelected(cl.id)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-bold border transition ${
                        cl.selected
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {cl.selected ? (
                        <CheckSquare className="w-3.5 h-3.5" />
                      ) : (
                        <Square className="w-3.5 h-3.5 text-slate-400" />
                      )}
                      <span>{cl.title || 'Şablon'}</span>
                    </button>
                  ))}
                </div>

                {/* Seçili Maddelerin Düzenlenebilir Listesi */}
                {selectedClausesList.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                      TEKLİFTE ÇIKACAK SEÇİLİ BELGE ALTI MADDELERİ ({selectedClausesList.length})
                    </div>
                    {selectedClausesList.map((cl) => (
                      <div
                        key={cl.id}
                        className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 p-2.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40"
                      >
                        <input
                          type="text"
                          value={cl.title}
                          onChange={(e) => updateClauseField(cl.id, { title: e.target.value })}
                          className="sm:w-56 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-extrabold text-slate-800 dark:text-slate-100"
                        />
                        <input
                          type="text"
                          value={cl.content}
                          onChange={(e) => updateClauseField(cl.id, { content: e.target.value })}
                          className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-200"
                        />
                        <button
                          type="button"
                          onClick={() => toggleClauseSelected(cl.id)}
                          className="self-end sm:self-center p-2 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 rounded-xl transition"
                          title="Tekliften Kaldır"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2">
                  <div className="sm:col-span-7">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Ekstra Belge Altı Özel Not (İsteğe Bağlı)
                    </label>
                    <input
                      type="text"
                      value={extraNote}
                      onChange={(e) => setExtraNote(e.target.value)}
                      placeholder="Bu teklife özel eklemek istediğiniz ekstra not..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>

                  <div className="sm:col-span-5">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Teklifi Hazırlayan Yetkili{' '}
                      {isManagerUser && (
                        <span className="font-normal text-slate-400">
                          (Boş bırakılırsa çıktıda görünmez)
                        </span>
                      )}
                    </label>
                    <input
                      type="text"
                      value={preparedBy}
                      onChange={(e) => setPreparedBy(e.target.value)}
                      placeholder={
                        isManagerUser
                          ? 'Ad Soyad veya Firma İsmi (İsteğe Bağlı)...'
                          : 'Hazırlayan Yetkili Adı'
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/70 text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                </div>
              </section>
            </>
          )}
        </div>

        {/* ALT AKSİYON ÇUBUĞU (GÖRSEL-5 + WHATSAPP DOĞRUDAN PDF) */}
        {activeModalTab === 'editor' && (
          <div className="shrink-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  const rec = buildCurrentQuoteRecord();
                  preloadQuoteImages(companyLogo, rec.items);
                  setPreviewQuote(rec);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-bold transition active:scale-95"
              >
                <Eye className="w-4 h-4" />
                <span>Canlı A4 Önizleme</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const rec = buildCurrentQuoteRecord();
                  printQuoteDocument(rec, companyIssuer, companyLogo, rec.designMode);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-bold transition active:scale-95"
              >
                <Printer className="w-4 h-4" />
                <span>Yazdır</span>
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handleDirectWhatsAppFromEditor}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30 text-xs sm:text-sm font-extrabold transition active:scale-95"
                title="Banka dekontu gibi doğrudan PDF dosyası olarak WhatsApp'tan gönder"
              >
                <Share2 className="w-4 h-4" />
                <span>WhatsApp PDF</span>
              </button>

              <button
                type="button"
                disabled={isSaving}
                onClick={handleSaveAndDownloadPdf}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95 disabled:opacity-60"
              >
                <Download className="w-4 h-4" />
                <span>Kaydet ve PDF İndir</span>
              </button>

              <button
                type="button"
                disabled={isSaving}
                onClick={handleSaveQuoteOnly}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95 disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                <span>{editingQuoteId ? 'Değişiklikleri Kaydet' : 'Teklifi Kaydet'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ALT PENCERE 1: KAYITLI CARİLERDEN SEÇ */}
      {isCustPickerOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4">
          <div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Kayıtlı Carilerden Seç ({allCustomers.length})
              </h4>
              <button
                type="button"
                onClick={() => setIsCustPickerOpen(false)}
                className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 border-b border-slate-100 dark:border-slate-800">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus
                  value={custSearch}
                  onChange={(e) => setCustSearch(e.target.value)}
                  placeholder="Cari adı, cari kodu veya il/ilçe ara..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {filteredCustomers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    applyCustomerFields(c);
                    setIsCustPickerOpen(false);
                  }}
                  className="w-full text-left px-4 py-3 hover:bg-sky-50 dark:hover:bg-sky-500/10 transition"
                >
                  <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                    {c.name}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {c.code} • {[c.district, c.city].filter(Boolean).join(' / ') || 'Adres belirtilmedi'}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ALT PENCERE 2: KAYITLI ÜRÜNLERDEN SEÇ */}
      {isProdPickerOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4">
          <div className="bg-white dark:bg-slate-900 w-full max-w-2xl rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Kayıtlı Ürünlerden Teklife Ekle ({allProducts.length})
                </h4>
                {items.filter((it) => it.productName.trim().length > 0).length > 0 && (
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[11px] font-extrabold">
                    {items.filter((it) => it.productName.trim().length > 0).length} Kalem Seçildi
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsProdPickerOpen(false)}
                className="px-3.5 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white shadow-xs transition"
              >
                Tamam / Kapat
              </button>
            </div>
            <div className="p-3 border-b border-slate-100 dark:border-slate-800">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus
                  value={prodSearch}
                  onChange={(e) => setProdSearch(e.target.value)}
                  placeholder="Ürün adı, stok kodu veya barkod ara..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {filteredProducts.map((p) => {
                const pImg = p.image
                  ? p.image.startsWith('data:')
                    ? p.image
                    : resolveMediaAssetUrl(p.image) || p.image
                  : undefined;
                const pPrice = calculateCustomerPrice(p, selectedCustObj);
                const existingItem = findQuoteItemForProduct(p);
                const qtyDraft = pickerQtyDrafts[p.id];

                return (
                  <div
                    key={p.id}
                    className={`px-4 py-2.5 flex items-center justify-between gap-3 transition ${
                      existingItem
                        ? 'bg-emerald-50/70 dark:bg-emerald-500/10'
                        : 'hover:bg-emerald-50/40 dark:hover:bg-emerald-500/5'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-xl border border-slate-200 dark:border-slate-700 bg-white flex items-center justify-center overflow-hidden shrink-0">
                        {pImg ? (
                          <img src={pImg} alt={p.name} className="w-full h-full object-contain" />
                        ) : (
                          <Package className="w-5 h-5 text-slate-300" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                          {p.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {p.code} • KDV %{p.vatRate ?? 20} • {p.unit || 'Adet'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
                      <div className="text-right">
                        <span className="text-xs sm:text-sm font-extrabold text-emerald-600 dark:text-emerald-400 block">
                          {formatQuoteMoney(pPrice.customerPrice, 'TRY')}
                        </span>
                        <span className="text-[10px] text-slate-400">KDV Dahil</span>
                      </div>

                      {existingItem ? (
                        <div className="inline-flex items-center rounded-xl border-2 border-emerald-500 dark:border-emerald-500/70 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
                          <button
                            type="button"
                            onClick={() => {
                              clearPickerQtyDraft(p.id);
                              if (existingItem.quantity <= 1) {
                                removeQuoteItemById(existingItem.id);
                              } else {
                                updateItemField(existingItem.id, {
                                  quantity: Number((existingItem.quantity - 1).toFixed(4)),
                                });
                              }
                            }}
                            className="w-8 h-8 flex items-center justify-center bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-extrabold transition active:scale-95"
                            title={existingItem.quantity <= 1 ? 'Tekliften Çıkar' : 'Azalt (-)'}
                          >
                            {existingItem.quantity <= 1 ? (
                              <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                            ) : (
                              <Minus className="w-3.5 h-3.5" />
                            )}
                          </button>

                          <input
                            type="text"
                            inputMode="decimal"
                            value={
                              qtyDraft !== undefined
                                ? qtyDraft
                                : String(existingItem.quantity)
                            }
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) => {
                              const raw = e.target.value.replace(/[^0-9.,]/g, '');
                              setPickerQtyDrafts((prev) => ({ ...prev, [p.id]: raw }));
                              const parsed = parseFloat(raw.replace(',', '.'));
                              if (Number.isFinite(parsed) && parsed > 0) {
                                updateItemField(existingItem.id, {
                                  quantity: Number(parsed.toFixed(4)),
                                });
                              }
                            }}
                            onBlur={() => {
                              const raw = pickerQtyDrafts[p.id];
                              clearPickerQtyDraft(p.id);
                              if (raw !== undefined) {
                                const parsed = parseFloat(raw.replace(',', '.'));
                                if (raw.trim() === '0' || (Number.isFinite(parsed) && parsed <= 0)) {
                                  removeQuoteItemById(existingItem.id);
                                } else if (Number.isFinite(parsed) && parsed > 0) {
                                  updateItemField(existingItem.id, {
                                    quantity: Number(parsed.toFixed(4)),
                                  });
                                }
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.currentTarget.blur();
                              }
                            }}
                            className="w-12 sm:w-14 h-8 text-center text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white bg-transparent focus:outline-none focus:bg-emerald-50/50 dark:focus:bg-emerald-500/10"
                            aria-label="Miktar"
                          />

                          <button
                            type="button"
                            onClick={() => {
                              clearPickerQtyDraft(p.id);
                              updateItemField(existingItem.id, {
                                quantity: Number((existingItem.quantity + 1).toFixed(4)),
                              });
                            }}
                            className="w-8 h-8 flex items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold transition active:scale-95"
                            title="Artır (+)"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleAddCatalogProduct(p)}
                          className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition active:scale-95"
                        >
                          + Ekle
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* CANLI A4 ÖNİZLEME MODALI (GÖRSEL-6 & GÖRSEL-7) */}
      <QuotePreviewModal
        isOpen={!!previewQuote}
        quote={previewQuote}
        issuer={companyIssuer}
        companyLogo={companyLogo}
        onUploadCompanyLogo={handleUploadCompanyLogo}
        onEdit={(q) => {
          setPreviewQuote(null);
          loadQuoteIntoEditor(q);
        }}
        onClose={() => setPreviewQuote(null)}
      />
    </div>
  );
};
