import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';

declare const __APP_BUILD_VERSION__: string;
import { db, seedInitialDataIfNeeded } from '../db';
import { syncService, type SyncResult } from '../services/syncService';
import { apiService, isDemoMode, resolveApiBaseUrl, DEFAULT_ERP_POS_CARDS } from '../services/apiService';
import { soundNotification } from '../utils/soundNotification';
import type { 
  Customer, 
  Product, 
  OrderItem, 
  Order, 
  SalesRep, 
  ServerConfig, 
  UserRole, 
  AppTheme, 
  CustomerPriceInfo,
  PaymentMethod,
  CollectionRecord,
  AppNotification,
  AuthUser,
  ReturnRecord,
  ReturnItem,
  PrintSlipParams,
  CartSummary,
  Campaign,
  SaleMode,
  VanStockItem,
  VanLoadingRecord,
  VanLoadingItem,
  VanAuditRecord,
  VanAuditItem,
  PlasiyerQuotaTarget,
  PlasiyerPerformanceSummary,
  QuoteRecord,
  CompanyIssuerInfo,
  ErpLocation,
  ErpLocationType,
  ErpPosCard,
  CustomerAgreementItem
} from '../types';
import { campaignService } from '../services/campaignService';
import { vanStockService } from '../services/vanStockService';
import { DEFAULT_QUOTA_TARGET, calculatePerformanceSummary } from '../services/quotaService';
import {
  LICENSE_EXPIRED_MESSAGE,
  LICENSE_EXPIRED_SESSION_KEY,
  plasiyerAuthService,
} from '../services/plasiyerAuthService';
import { filterCustomersForPlasiyer } from '../utils/plasiyerScope';

export interface QuotePriceOverride {
  unitPriceInclVat: number;
  discountPercent: number;
}

interface AppContextType {
  isOnline: boolean;
  theme: AppTheme;
  toggleTheme: () => void;
  
  // Kampanyalar & Promosyonlar (Aşama 7)
  campaigns: Campaign[];
  activeCampaigns: Campaign[];
  isCampaignsModalOpen: boolean;
  openCampaignsModal: () => void;
  closeCampaignsModal: () => void;
  
  // Rol, Kimlik & Giriş (Paket 2)
  isAuthenticated: boolean;
  currentUser: AuthUser | null;
  isCompanyManager: boolean;
  canEditDocs: boolean;
  canSellOutOfStock: boolean;
  canEditPrices: boolean;
  login: (user: AuthUser) => void;
  logout: () => void;
  userRole: UserRole;
  currentCustomerUser: Customer | null;
  switchUserRole: (role: UserRole, customer?: Customer | null) => void;
  
  // Plasiyer & Sunucu
  salesRep: SalesRep;
  setSalesRep: (rep: SalesRep) => void;
  serverConfig: ServerConfig;
  companyIssuer: CompanyIssuerInfo;
  updateServerConfig: (config: Partial<ServerConfig>) => void;
  selectedCustomer: Customer | null;
  selectCustomer: (customer: Customer | null) => void;
  isCustomerSelectModalOpen: boolean;
  openCustomerSelectModal: () => void;
  closeCustomerSelectModal: () => void;
  customerSelectReturnTab: 'cart' | 'catalog' | null;
  clearCustomerSelectReturnTab: () => void;
  
  // Fiyat Hesaplama & Cari Satış Fiyat Anlaşmaları (CARI_ANLASMA)
  calculateCustomerPrice: (product: Product, customCustomer?: Customer | null) => CustomerPriceInfo;
  customerAgreements: CustomerAgreementItem[];
  activeCustomerAgreements: CustomerAgreementItem[];
  cartAgreedItemsCount: number;
  hasApplicableAgreementInCart: boolean;
  isAgreementPricingEnabled: boolean;
  toggleAgreementPricing: () => void;
  
  // Kategori & Alt Kategori Filtresi (Hepsiburada Tarzı)
  selectedCategory: string;
  setSelectedCategory: (category: string) => void;
  selectedSubCategory: string;
  setSelectedSubCategory: (subCategory: string) => void;

  // Cart
  cart: OrderItem[];
  cartSummary: CartSummary;
  addToCart: (product: Product, quantity?: number) => void;
  updateCartItemQuantity: (productId: string, quantity: number) => void;
  updateCartItemDiscount: (productId: string, discountPercent: number) => void;
  updateCartItemVatRate: (productId: string, vatRate: number) => void;
  updateCartItemPrice: (productId: string, unitPrice: number) => void;
  resetCartItemPrice: (productId: string) => void;
  updateCartItemNetTotal: (productId: string, netTotal: number) => void;
  updateCartItemGrandTotal: (productId: string, grandTotal: number) => void;
  toggleCartItemSelected: (productId: string) => void;
  setAllCartItemsSelected: (selected: boolean) => void;
  removeFromCart: (productId: string) => void;
  clearCart: () => void;
  
  // Order
  submitCurrentOrder: (
    deliveryDate?: string,
    notes?: string,
    documentType?: 'order' | 'receipt' | 'invoice'
  ) => Promise<{
    success: boolean;
    orderId?: number;
    erp12DocNo?: string;
    savedOrder?: Order;
    error?: string;
  }>;
  
  // Navigation / Tab
  activeTab: 'customers' | 'catalog' | 'cart' | 'orders' | 'routes' | 'settings' | 'van_stock';
  setActiveTab: (tab: 'customers' | 'catalog' | 'cart' | 'orders' | 'routes' | 'settings' | 'van_stock') => void;
  
  // Tahsilat (Aşama 2 & ERP12 Banka POS Kartları)
  erpPosCards: ErpPosCard[];
  refreshBankPosCards: () => Promise<void>;
  createCollection: (params: {
    customerId: string;
    customerCode: string;
    customerName: string;
    amount: number;
    paymentMethod: PaymentMethod;
    notes?: string;
    checkBank?: string;
    checkNo?: string;
    checkDueDate?: string;
    posCardId?: string;
    posCardName?: string;
    posBankId?: string;
    posBankName?: string;
    posLocationName?: string;
  }) => Promise<{ success: boolean; collection?: CollectionRecord; error?: string }>;
  pendingCollectionsCount: number;

  // Tahsilat Modalı
  isCollectionModalOpen: boolean;
  collectionTargetCustomer: Customer | null;
  openCollectionModal: (customer?: Customer | null) => void;
  closeCollectionModal: () => void;

  // Kurumsal Teklif (Ürünler Ekranından Seçim -> Devam Et -> Teklif Formu)
  isQuoteSelectMode: boolean;
  quoteTargetCustomer: Customer | null;
  isQuoteModalOpen: boolean;
  editingQuoteRecord: QuoteRecord | null;
  quoteModalInitialTab: 'editor' | 'saved';
  quoteFromCartActive: boolean;
  quoteCustomPrices: Record<string, QuotePriceOverride>;
  setQuoteProductCustomPrice: (
    productId: string,
    unitPriceInclVat: number,
    discountPercent?: number
  ) => void;
  clearQuoteProductCustomPrice: (productId: string) => void;
  startQuoteProductSelection: (customer?: Customer | null) => void;
  cancelQuoteProductSelection: () => void;
  openQuoteCompletionModal: (customer?: Customer | null) => void;
  openSavedQuotesModal: (customer?: Customer | null) => void;
  openEditQuoteModal: (quote: QuoteRecord) => void;
  closeQuoteModal: (returnToCatalog?: boolean) => void;
  completeQuoteFromCart: () => void;

  // Termal Fiş Modalı
  activePrintSlip: PrintSlipParams | null;
  openPrintSlip: (params: PrintSlipParams) => void;
  closePrintSlip: () => void;

  // Bildirimler & Canlı Akış (Aşama 3)
  notifications: AppNotification[];
  unreadNotificationsCount: number;
  activeToastNotification: AppNotification | null;
  markNotificationAsRead: (id: string) => void;
  markAllNotificationsAsRead: () => void;
  dismissToastNotification: () => void;
  requestNotificationPermission: () => Promise<boolean>;

  // Faturalaştırma & Belge Düzenleme (Aşama 3)
  invoiceOrder: (order: Order, invoiceNo?: string, notes?: string) => Promise<{ success: boolean; invoiceNo?: string; error?: string }>;
  updateExistingDocument: (updatedOrder: Order, previousGrandTotal?: number) => Promise<{ success: boolean; updatedOrder?: Order; error?: string }>;

  // Sync & Otomatik Canlı Eşitleme (Aşama 6 - B)
  pendingOrdersCount: number;
  pendingReturnsCount: number;
  isSyncing: boolean;
  triggerSync: (overrideConfig?: ServerConfig) => Promise<SyncResult>;
  lastSyncTime: Date | null;
  autoSyncEnabled: boolean;
  toggleAutoSync: () => void;

  // İade & Değişim Modülü (Aşama 6 - C)
  createReturn: (params: {
    customerId: string;
    customerCode: string;
    customerName: string;
    items: ReturnItem[];
    subtotal: number;
    totalVat: number;
    grandTotal: number;
    notes?: string;
  }) => Promise<{ success: boolean; returnRecord?: ReturnRecord; error?: string }>;
  isReturnModalOpen: boolean;
  returnTargetCustomer: Customer | null;
  openReturnModal: (customer?: Customer | null) => void;
  closeReturnModal: () => void;

  // Günlük Kapanış (Z Raporu) Modalı (Aşama 6 - A)
  isDailyReportModalOpen: boolean;
  openDailyReportModal: () => void;
  closeDailyReportModal: () => void;

  // AŞAMA 8: Sıcak Satış (Araç / Şube İçi Stok, Yükleme & Sayım + Çok Şubeli Lokasyon Yönetimi)
  saleMode: SaleMode;
  setSaleMode: (mode: SaleMode) => void;
  toggleSaleMode: () => void;
  vanPlate: string;
  setVanPlate: (plate: string) => void;
  erpLocations: ErpLocation[];
  activeLocation: ErpLocation | null;
  isLoadingLocationStocks: boolean;
  refreshLocations: (overrideSelectedName?: string) => Promise<void>;
  addErpLocation: (payload: {
    name: string;
    type: ErpLocationType;
    plate?: string;
    address?: string;
    phone?: string;
  }) => Promise<ErpLocation>;
  vanStocks: VanStockItem[];
  vanLoadings: VanLoadingRecord[];
  vanAudits: VanAuditRecord[];
  loadVanStock: (items: VanLoadingItem[], notes?: string) => Promise<VanLoadingRecord>;
  auditVanStock: (items: VanAuditItem[], notes?: string) => Promise<VanAuditRecord>;
  getVanStockByCode: (productCode: string) => number;

  // AŞAMA 10: Plasiyer Kotası, Hedef & Prim Paneli
  isPerformanceModalOpen: boolean;
  openPerformanceModal: () => void;
  closePerformanceModal: () => void;
  quotaTarget: PlasiyerQuotaTarget;
  updateQuotaTarget: (target: Partial<PlasiyerQuotaTarget>) => void;
  performanceSummary: PlasiyerPerformanceSummary;

  // PWA & Android Ana Ekrana Ekleme
  isPwaInstalled: boolean;
  canInstallPwa: boolean;
  isPwaModalOpen: boolean;
  openPwaModal: () => void;
  closePwaModal: () => void;
  promptPwaInstall: () => Promise<boolean>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const DEFAULT_SALES_REP: SalesRep = {
  code: 'PLS01',
  name: 'Ahmet Yılmaz',
  title: 'Marmara Bölge Satış Temsilcisi',
};

const isRemoteHost = (): boolean => {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return (
    host.includes('vercel.app') ||
    (host !== 'localhost' && host !== '127.0.0.1' && !host.match(/^\d+\.\d+\.\d+\.\d+$/))
  );
};

const DEFAULT_SERVER_CONFIG: ServerConfig = {
  apiUrl: typeof window !== 'undefined' && isRemoteHost() ? 'demo' : `http://${typeof window !== 'undefined' ? window.location.hostname || 'localhost' : 'localhost'}:4000/api`,
  companyCode: '01',
  period: '2026',
  autoSync: true,
};

const makeIssuerCacheKey = (cfg?: Partial<ServerConfig>): string => {
  const code = (cfg?.companyCode || '01').trim().toUpperCase();
  const dbName = (cfg?.sqlDatabase || 'DEMO').trim().toUpperCase();
  return `plasiyer_issuer_v1::${code}::${dbName}`;
};

const makeLocationsCacheKey = (cfg?: Partial<ServerConfig>): string => {
  const code = (cfg?.companyCode || '01').trim().toUpperCase();
  const dbName = (cfg?.sqlDatabase || 'DEMO').trim().toUpperCase();
  return `plasiyer_erp_locations_v2::${code}::${dbName}`;
};

const makePosCardsCacheKey = (cfg?: Partial<ServerConfig>): string => {
  const code = (cfg?.companyCode || '01').trim().toUpperCase();
  const dbName = (cfg?.sqlDatabase || 'DEMO').trim().toUpperCase();
  return `plasiyer_erp_pos_cards_v2::${code}::${dbName}`;
};

const readCachedIssuer = (cfg?: Partial<ServerConfig>): CompanyIssuerInfo | null => {
  try {
    const raw = localStorage.getItem(makeIssuerCacheKey(cfg));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && (parsed.legalName || parsed.brandName)) {
      return parsed as CompanyIssuerInfo;
    }
  } catch {
    // ignore
  }
  return null;
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);

  // PWA & Android Ana Ekrana Ekleme Yönetimi
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [canInstallPwa, setCanInstallPwa] = useState<boolean>(false);
  const [isPwaInstalled, setIsPwaInstalled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return (
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as any).standalone === true
      );
    }
    return false;
  });
  const [isPwaModalOpen, setIsPwaModalOpen] = useState<boolean>(false);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setCanInstallPwa(true);
    };

    const handleAppInstalled = () => {
      setIsPwaInstalled(true);
      setCanInstallPwa(false);
      setDeferredPrompt(null);
      setIsPwaModalOpen(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const openPwaModal = () => setIsPwaModalOpen(true);
  const closePwaModal = () => setIsPwaModalOpen(false);

  const promptPwaInstall = async (): Promise<boolean> => {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          setCanInstallPwa(false);
          setDeferredPrompt(null);
          setIsPwaModalOpen(false);
          return true;
        }
      } catch (err) {
        console.error('PWA install prompt error:', err);
      }
    }
    setIsPwaModalOpen(true);
    return false;
  };

  // Tema Yönetimi (Dark / Light)
  const [theme, setTheme] = useState<AppTheme>(() => {
    const saved = localStorage.getItem('b2b_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  // Kimlik Doğrulama & Oturum Yönetimi (Paket 2)
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => {
    const saved = localStorage.getItem('plasiyer_auth_user');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        return null;
      }
    }
    return null;
  });

  const isAuthenticated = !!currentUser;

  // Rol Yönetimi: 'admin' (Yetkili Kurum), 'plasiyer' (Müşteri Firma / Saha Satış) veya 'customer' (B2B Bayi)
  const [userRole, setUserRole] = useState<UserRole>(() => {
    try {
      const savedAuth = localStorage.getItem('plasiyer_auth_user');
      if (savedAuth) {
        const parsed = JSON.parse(savedAuth) as AuthUser;
        if (parsed?.role === 'admin' || parsed?.role === 'customer' || parsed?.role === 'plasiyer') {
          return parsed.role;
        }
      }
    } catch {
      // ignore
    }
    const saved = localStorage.getItem('b2b_user_role') as UserRole;
    if (saved === 'admin' || saved === 'customer') return saved;
    return 'plasiyer';
  });

  // B2B Müşteri Girişi yaptıysa hangi müşteri
  const [currentCustomerUser, setCurrentCustomerUser] = useState<Customer | null>(() => {
    const saved = localStorage.getItem('b2b_current_customer');
    return saved ? JSON.parse(saved) : null;
  });

  const [salesRep, setSalesRep] = useState<SalesRep>(() => {
    const saved = localStorage.getItem('plasiyer_rep');
    return saved ? JSON.parse(saved) : DEFAULT_SALES_REP;
  });

  const [serverConfig, setServerConfig] = useState<ServerConfig>(() => {
    const saved = localStorage.getItem('plasiyer_server_config');
    let baseCfg: ServerConfig = DEFAULT_SERVER_CONFIG;
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        // Eski hatalı "http://<sqlHost>:4000/api" kayıtlarını otomatik olarak doğrudan '/api' yapısına geçir
        if (parsed.apiUrl && parsed.apiUrl !== 'demo' && parsed.sqlHost) {
          parsed.apiUrl = '/api';
          localStorage.setItem('plasiyer_server_config', JSON.stringify(parsed));
        }
        baseCfg = parsed;
      } catch {
        baseCfg = DEFAULT_SERVER_CONFIG;
      }
    }
    const userCompany = (currentUser?.companyCode || '').trim().toUpperCase();
    if (
      userCompany &&
      userCompany !== 'POLATLAR' &&
      (!baseCfg.companyCode || baseCfg.companyCode === '01' || isDemoMode(baseCfg))
    ) {
      const matched = plasiyerAuthService.findServerConfigByCompanyCode(userCompany);
      if (matched) {
        localStorage.setItem('plasiyer_server_config', JSON.stringify(matched));
        return matched;
      }
      const upgraded: ServerConfig = {
        ...baseCfg,
        apiUrl: '/api',
        companyCode: userCompany,
      };
      localStorage.setItem('plasiyer_server_config', JSON.stringify(upgraded));
      return upgraded;
    }
    return baseCfg;
  });

  const [liveIssuerInfo, setLiveIssuerInfo] = useState<CompanyIssuerInfo | null>(() =>
    readCachedIssuer(serverConfig)
  );

  const persistIssuerInfo = (cfg: Partial<ServerConfig>, info?: CompanyIssuerInfo | null) => {
    if (!info || (!info.legalName && !info.brandName)) return;
    try {
      localStorage.setItem(makeIssuerCacheKey(cfg), JSON.stringify(info));
    } catch {
      // ignore storage quota errors
    }
    setLiveIssuerInfo(info);
  };

  // Aktif SQL veritabanındaki düzenleyen firma bilgisini (FIRMASABITLERI) otomatik çek ve izole tut
  useEffect(() => {
    const cached = readCachedIssuer(serverConfig);
    setLiveIssuerInfo(cached);

    if (userRole === 'admin' || isDemoMode(serverConfig)) {
      return;
    }

    let cancelled = false;
    apiService
      .fetchCompanyInfo(serverConfig)
      .then((info) => {
        if (cancelled || !info || (!info.legalName && !info.brandName)) return;
        persistIssuerInfo(serverConfig, info);

        const resolvedTitle = (info.brandName || info.legalName || '').trim();
        if (resolvedTitle) {
          setServerConfig((prev) => {
            const prevTitle = (prev.companyTitle || '').trim();
            const isOsmanli =
              (prev.companyCode || '').toUpperCase().includes('OSMANLI') ||
              (prev.sqlDatabase || '').toUpperCase().includes('OSMANLI');
            const shouldUpgradeTitle =
              !prevTitle ||
              prevTitle.toUpperCase() === (prev.companyCode || '').toUpperCase() ||
              prevTitle.toUpperCase() === (prev.sqlDatabase || '').toUpperCase() ||
              (!isOsmanli &&
                (prevTitle.toLocaleUpperCase('tr-TR').includes('OSMANLI GIDA') ||
                  prevTitle.toLocaleUpperCase('tr-TR').includes('AHMET GIDA')));

            if (!shouldUpgradeTitle && prev.issuerInfo?.legalName === info.legalName) {
              return prev;
            }
            const next: ServerConfig = {
              ...prev,
              companyTitle: shouldUpgradeTitle ? resolvedTitle : prev.companyTitle,
              issuerInfo: info,
            };
            localStorage.setItem('plasiyer_server_config', JSON.stringify(next));
            return next;
          });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    serverConfig.companyCode,
    serverConfig.sqlDatabase,
    serverConfig.sqlHost,
    serverConfig.apiUrl,
    userRole,
  ]);

  const companyIssuer = useMemo<CompanyIssuerInfo>(() => {
    if (liveIssuerInfo && (liveIssuerInfo.legalName || liveIssuerInfo.brandName)) {
      return liveIssuerInfo;
    }
    const rawCode = (currentUser?.companyCode || serverConfig.companyCode || '').trim();
    const rawDb = (serverConfig.sqlDatabase || '').trim();
    if (
      serverConfig.issuerInfo &&
      (serverConfig.issuerInfo.legalName || serverConfig.issuerInfo.brandName) &&
      (!rawDb || !serverConfig.issuerInfo.dbName || serverConfig.issuerInfo.dbName.toUpperCase() === rawDb.toUpperCase())
    ) {
      return serverConfig.issuerInfo;
    }
    const isOsmanli =
      rawCode.toUpperCase().includes('OSMANLI') || rawDb.toUpperCase().includes('OSMANLI');
    const rawTitle = (serverConfig.companyTitle || '').trim();
    const isStalePlaceholder =
      !isOsmanli &&
      (rawTitle.toLocaleUpperCase('tr-TR').includes('OSMANLI GIDA') ||
        rawTitle.toLocaleUpperCase('tr-TR').includes('AHMET GIDA'));
    const fallbackName =
      (!isStalePlaceholder && rawTitle) ||
      rawDb ||
      (rawCode && rawCode !== '01' ? rawCode : '') ||
      'MERKEZ FİRMA';

    return {
      legalName: fallbackName,
      brandName: fallbackName,
      dbName: rawDb || undefined,
    };
  }, [liveIssuerInfo, serverConfig, currentUser?.companyCode]);

  // Aktif Cari: Müşteri modundaysa otomatik olarak kendisidir, plasiyer modundaysa seçtiği caridir
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(() => {
    const savedCust = localStorage.getItem('b2b_current_customer');
    const savedRole = localStorage.getItem('b2b_user_role');
    if (savedRole === 'customer' && savedCust) {
      return JSON.parse(savedCust);
    }
    return null;
  });

  const isCompanyManager = useMemo(() => {
    if (!currentUser) return false;
    if (currentUser.role === 'admin') return true;
    if (currentUser.role !== 'plasiyer') return false;
    if (currentUser.accountRole === 'manager') return true;
    if (currentUser.accountRole === 'plasiyer') return false;
    const cCode = (currentUser.companyCode || '').trim().toUpperCase();
    const rCode = (currentUser.salesRepCode || currentUser.code || '').trim().toUpperCase();
    if (cCode && rCode) {
      const matched = plasiyerAuthService
        .getLocalAccounts()
        .find((a) => a.companyCode.toUpperCase() === cCode && a.repCode.toUpperCase() === rCode);
      if (matched?.accountRole === 'manager') return true;
    }
    return false;
  }, [currentUser]);

  const canEditDocs = useMemo(() => {
    if (!currentUser) return false;
    if (currentUser.role === 'admin') return true;
    if (currentUser.role !== 'plasiyer') return false;
    const cCode = (currentUser.companyCode || '').trim().toUpperCase();
    const rCode = (currentUser.salesRepCode || currentUser.code || '').trim().toUpperCase();
    const matched = plasiyerAuthService
      .getLocalAccounts()
      .find(
        (a) =>
          (!cCode || a.companyCode.toUpperCase() === cCode) &&
          a.repCode.toUpperCase() === rCode
      );
    if (isCompanyManager) {
      return matched?.canEditDocs ?? currentUser.canEditDocs ?? true;
    }
    return Boolean(matched?.canEditDocs ?? currentUser.canEditDocs ?? false);
  }, [currentUser, isCompanyManager]);

  const canSellOutOfStock = useMemo(() => {
    if (!currentUser) return false;
    if (currentUser.role === 'admin') return true;
    if (currentUser.role !== 'plasiyer') return false;
    const cCode = (currentUser.companyCode || '').trim().toUpperCase();
    const rCode = (currentUser.salesRepCode || currentUser.code || '').trim().toUpperCase();
    const matched = plasiyerAuthService
      .getLocalAccounts()
      .find(
        (a) =>
          (!cCode || a.companyCode.toUpperCase() === cCode) &&
          a.repCode.toUpperCase() === rCode
      );
    if (isCompanyManager) {
      return matched?.canSellOutOfStock ?? currentUser.canSellOutOfStock ?? true;
    }
    return Boolean(matched?.canSellOutOfStock ?? currentUser.canSellOutOfStock ?? false);
  }, [currentUser, isCompanyManager]);

  const canEditPrices = useMemo(() => {
    if (!currentUser) return false;
    if (currentUser.role === 'admin') return true;
    if (currentUser.role !== 'plasiyer') return false;
    const cCode = (currentUser.companyCode || '').trim().toUpperCase();
    const rCode = (currentUser.salesRepCode || currentUser.code || '').trim().toUpperCase();
    const matched = plasiyerAuthService
      .getLocalAccounts()
      .find(
        (a) =>
          (!cCode || a.companyCode.toUpperCase() === cCode) &&
          a.repCode.toUpperCase() === rCode
      );
    if (isCompanyManager) {
      return matched?.canEditPrices ?? currentUser.canEditPrices ?? true;
    }
    return Boolean(matched?.canEditPrices ?? currentUser.canEditPrices ?? false);
  }, [currentUser, isCompanyManager]);

  // Plasiyer / Yönetici oturumu açıkken yetki bayraklarını (canEditDocs, canSellOutOfStock, Rut, Stok) açılışta sunucuyla sessizce eşitle
  useEffect(() => {
    if (!currentUser || currentUser.role !== 'plasiyer' || !isOnline) return;
    let cancelled = false;
    plasiyerAuthService
      .syncAccountsFromSql(serverConfig)
      .then((syncedAccounts) => {
        if (cancelled) return;
        const targetCompany = (currentUser.companyCode || serverConfig.companyCode || '')
          .trim()
          .toUpperCase();
        const activeRepCode = (currentUser.salesRepCode || currentUser.code || '')
          .trim()
          .toUpperCase();
        const matchedAcc = syncedAccounts.find(
          (a) =>
            (!targetCompany || a.companyCode.toUpperCase() === targetCompany) &&
            a.repCode.toUpperCase() === activeRepCode
        );
        if (!matchedAcc) return;
        const nextCanEdit =
          matchedAcc.accountRole === 'manager'
            ? matchedAcc.canEditDocs ?? true
            : Boolean(matchedAcc.canEditDocs);
        const nextCanSellOutOfStock =
          matchedAcc.accountRole === 'manager'
            ? matchedAcc.canSellOutOfStock ?? true
            : Boolean(matchedAcc.canSellOutOfStock);
        const nextCanEditPrices =
          matchedAcc.accountRole === 'manager'
            ? matchedAcc.canEditPrices ?? true
            : Boolean(matchedAcc.canEditPrices);
        if (
          currentUser.canEditDocs !== nextCanEdit ||
          currentUser.canSellOutOfStock !== nextCanSellOutOfStock ||
          currentUser.canEditPrices !== nextCanEditPrices ||
          Boolean(currentUser.viewAllRoutes) !== Boolean(matchedAcc.viewAllRoutes) ||
          Boolean(currentUser.viewAllStocks) !== Boolean(matchedAcc.viewAllStocks)
        ) {
          const updatedUser: AuthUser = {
            ...currentUser,
            accountRole: matchedAcc.accountRole === 'manager' ? 'manager' : 'plasiyer',
            viewAllRoutes: Boolean(matchedAcc.viewAllRoutes),
            allowedRouteRegions: matchedAcc.allowedRouteRegions,
            erpAssignedRegions: matchedAcc.erpAssignedRegions,
            viewAllStocks: Boolean(matchedAcc.viewAllStocks),
            allowedStockGroups: matchedAcc.allowedStockGroups,
            erpAssignedStockGroups: matchedAcc.erpAssignedStockGroups,
            erpForbiddenStockGroups: matchedAcc.erpForbiddenStockGroups,
            canEditDocs: nextCanEdit,
            canSellOutOfStock: nextCanSellOutOfStock,
            canEditPrices: nextCanEditPrices,
          };
          setCurrentUser(updatedUser);
          localStorage.setItem('plasiyer_auth_user', JSON.stringify(updatedUser));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentUser?.id, isOnline, serverConfig.companyCode]);

  const [rawCart, setRawCart] = useState<OrderItem[]>(() => {
    try {
      const saved = localStorage.getItem('plasiyer_cart_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });

  useEffect(() => {
    try {
      const compactCart = rawCart.map((item) => ({
        ...item,
        image: item.image && item.image.startsWith('data:') ? undefined : item.image,
      }));
      localStorage.setItem('plasiyer_cart_v1', JSON.stringify(compactCart));
    } catch {
      // ignore
    }
  }, [rawCart]);
  const [activeTab, setActiveTabState] = useState<'customers' | 'catalog' | 'cart' | 'orders' | 'routes' | 'settings' | 'van_stock'>('catalog');
  const [customerSelectReturnTab, setCustomerSelectReturnTab] = useState<'cart' | 'catalog' | null>(null);
  const [isCustomerSelectModalOpen, setIsCustomerSelectModalOpen] = useState<boolean>(false);

  const setActiveTab = (tab: 'customers' | 'catalog' | 'cart' | 'orders' | 'routes' | 'settings' | 'van_stock') => {
    setCustomerSelectReturnTab(null);
    if (tab === 'settings' && userRole === 'plasiyer' && !isCompanyManager) {
      setActiveTabState('catalog');
      return;
    }
    setActiveTabState(tab);
  };

  useEffect(() => {
    if (activeTab === 'settings' && userRole === 'plasiyer' && !isCompanyManager) {
      setActiveTabState('catalog');
    }
  }, [activeTab, userRole, isCompanyManager]);

  const clearCustomerSelectReturnTab = () => setCustomerSelectReturnTab(null);

  const openCustomerSelectModal = () => {
    setIsCustomerSelectModalOpen(false);
    setCustomerSelectReturnTab(activeTab === 'cart' ? 'cart' : 'catalog');
    setActiveTabState('customers');
  };

  const closeCustomerSelectModal = () => setIsCustomerSelectModalOpen(false);
  const [isCampaignsModalOpen, setIsCampaignsModalOpen] = useState<boolean>(false);
  const openCampaignsModal = () => setIsCampaignsModalOpen(true);
  const closeCampaignsModal = () => setIsCampaignsModalOpen(false);

  // Aşama 7: Kampanyalar şimdilik devre dışı bırakıldı (saf sepet hesaplaması)
  const dbProducts = useLiveQuery(() => db.products.toArray(), []) || [];
  const activeCampaigns = useMemo<Campaign[]>(() => [], []);

  const cartEvaluation = useMemo(() => {
    return campaignService.evaluateCart(rawCart, [], dbProducts);
  }, [rawCart, dbProducts]);

  const cart = cartEvaluation.processedCart;
  const cartSummary = cartEvaluation.summary;
  const [selectedCategory, setSelectedCategoryState] = useState<string>('all');
  const [selectedSubCategory, setSelectedSubCategory] = useState<string>('all');

  const setSelectedCategory = (category: string) => {
    setSelectedCategoryState(category);
    setSelectedSubCategory('all');
  };
  const [isSyncing, setIsSyncing] = useState<boolean>(false);

  // AŞAMA 8: Sıcak Satış & Araç / Şube İçi Stok Yönetimi (Çok Şubeli Lokasyon Desteği)
  const [saleMode, setSaleModeState] = useState<SaleMode>(() => {
    return (localStorage.getItem('plasiyer_sale_mode') as SaleMode) || 'cold';
  });
  const [vanPlate, setVanPlateState] = useState<string>(() => {
    return localStorage.getItem('plasiyer_van_plate') || '25 ADY 050';
  });
  const [allErpLocations, setErpLocations] = useState<ErpLocation[]>(() => {
    try {
      const saved =
        localStorage.getItem(makeLocationsCacheKey(serverConfig)) ||
        localStorage.getItem('plasiyer_erp_locations_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [isLoadingLocationStocks, setIsLoadingLocationStocks] = useState<boolean>(false);

  const vanStocks = useLiveQuery(() => db.vanStocks.toArray(), []) || [];
  const vanLoadings = useLiveQuery(() => db.vanLoadings.reverse().toArray(), []) || [];
  const vanAudits = useLiveQuery(() => db.vanAudits.reverse().toArray(), []) || [];

  const findAssignedLocationForUser = (locs: ErpLocation[]): ErpLocation | null => {
    if (!locs || locs.length === 0) return null;
    const repCodeUpper = (
      currentUser?.salesRepCode ||
      currentUser?.code ||
      salesRep.code ||
      ''
    )
      .trim()
      .toUpperCase();
    const userLocUpper = (currentUser?.locationName || '').trim().toUpperCase();
    const repNameUpper = (currentUser?.name || salesRep.name || '').trim().toUpperCase();

    if (repCodeUpper) {
      const byCode = locs.find(
        (l) =>
          Array.isArray(l.assignedRepCodes) &&
          l.assignedRepCodes.some((c) => c.trim().toUpperCase() === repCodeUpper)
      );
      if (byCode) return byCode;
    }

    if (userLocUpper) {
      const byLocName = locs.find(
        (l) =>
          l.name.trim().toUpperCase() === userLocUpper ||
          l.plate.trim().toUpperCase() === userLocUpper
      );
      if (byLocName) return byLocName;
    }

    if (repNameUpper) {
      const byRepName = locs.find((l) => {
        if (!l.assignedRepNames) return false;
        const names = l.assignedRepNames
          .split(',')
          .map((n) => n.trim().toUpperCase())
          .filter(Boolean);
        return names.includes(repNameUpper);
      });
      if (byRepName) return byRepName;
    }

    return null;
  };

  // Giriş yapan personelin kendisine tanımlı şubesi/aracı varsa sadece kendi şubesini/aracını göster
  const erpLocations = useMemo<ErpLocation[]>(() => {
    const assigned = findAssignedLocationForUser(allErpLocations);
    if (assigned) {
      return [assigned];
    }
    return allErpLocations;
  }, [
    allErpLocations,
    currentUser?.salesRepCode,
    currentUser?.code,
    currentUser?.locationName,
    currentUser?.name,
    salesRep.code,
    salesRep.name,
  ]);

  const activeLocation = useMemo<ErpLocation | null>(() => {
    const cleanPlate = (vanPlate || '').trim().toUpperCase();
    return (
      erpLocations.find(
        (loc) =>
          loc.name.trim().toUpperCase() === cleanPlate ||
          loc.plate.trim().toUpperCase() === cleanPlate ||
          loc.id === cleanPlate
      ) ||
      erpLocations[0] ||
      null
    );
  }, [erpLocations, vanPlate]);

  // Giriş yapan personelin tek bir tanımlı şubesi/aracı varsa vanPlate'i otomatik ona sabitle
  useEffect(() => {
    if (erpLocations.length === 1) {
      const assignedLoc = erpLocations[0];
      if (assignedLoc && assignedLoc.name && assignedLoc.name !== vanPlate) {
        setVanPlateState(assignedLoc.name);
        localStorage.setItem('plasiyer_van_plate', assignedLoc.name);
        loadStocksForLocation(assignedLoc, serverConfig);
      }
    }
  }, [erpLocations, vanPlate]);

  const setSaleMode = (mode: SaleMode) => {
    setSaleModeState(mode);
    localStorage.setItem('plasiyer_sale_mode', mode);
  };

  const toggleSaleMode = () => {
    const next = saleMode === 'cold' ? 'hot' : 'cold';
    setSaleMode(next);
  };

  const loadStocksForLocation = async (
    targetLocOrName: ErpLocation | string,
    cfg: ServerConfig = serverConfig
  ) => {
    if (userRole === 'admin' || !isOnline || isDemoMode(cfg)) return;
    const param =
      typeof targetLocOrName === 'string'
        ? targetLocOrName
        : targetLocOrName.id || targetLocOrName.name;
    const displayName =
      typeof targetLocOrName === 'string' ? targetLocOrName : targetLocOrName.name;
    if (!param) return;

    setIsLoadingLocationStocks(true);
    try {
      const stocks = await apiService.fetchLocationStocks(cfg, param);
      const normalized: VanStockItem[] = (stocks || []).map((st) => ({
        ...st,
        vanPlate: st.vanPlate || displayName,
      }));
      await db.transaction('rw', db.vanStocks, async () => {
        await db.vanStocks.clear();
        if (normalized.length > 0) {
          await db.vanStocks.bulkPut(normalized);
        }
      });
    } catch (err) {
      console.warn('Lokasyon stokları çekilemedi:', err);
    } finally {
      setIsLoadingLocationStocks(false);
    }
  };

  const refreshLocations = async (overrideSelectedName?: string) => {
    if (userRole === 'admin' || !isOnline || isDemoMode(serverConfig)) return;
    try {
      const locs = await apiService.fetchLocations(serverConfig);
      if (Array.isArray(locs) && locs.length > 0) {
        setErpLocations(locs);
        try {
          localStorage.setItem(makeLocationsCacheKey(serverConfig), JSON.stringify(locs));
        } catch {
          // ignore
        }

        // Öncelikle giriş yapan personelin kendi şubesi/aracı varsa onu seç
        let matched = findAssignedLocationForUser(locs);

        if (!matched && overrideSelectedName) {
          const desiredRaw = overrideSelectedName.trim();
          const desiredUpper = desiredRaw.toUpperCase();
          matched =
            locs.find(
              (l) =>
                l.name.trim().toUpperCase() === desiredUpper ||
                l.plate.trim().toUpperCase() === desiredUpper ||
                l.id === desiredRaw
            ) || null;
        }

        if (!matched) {
          const desiredRaw = (vanPlate || '').trim();
          const desiredUpper = desiredRaw.toUpperCase();
          matched =
            locs.find(
              (l) =>
                l.name.trim().toUpperCase() === desiredUpper ||
                l.plate.trim().toUpperCase() === desiredUpper ||
                l.id === desiredRaw
            ) || null;
        }

        if (!matched) {
          matched =
            locs.find((l) => l.type === 'arac' && l.itemCount > 0) ||
            locs.find((l) => l.type === 'arac') ||
            locs.find((l) => l.type === 'sube') ||
            locs[0];
        }

        if (matched) {
          if (matched.name !== vanPlate) {
            setVanPlateState(matched.name);
            localStorage.setItem('plasiyer_van_plate', matched.name);
          }
          await loadStocksForLocation(matched, serverConfig);
        }
      }
    } catch (err) {
      console.warn('ERP12 Lokasyon listesi çekilemedi:', err);
    }
  };

  const setVanPlate = (plate: string) => {
    const clean = plate.trim();
    if (!clean) return;
    setVanPlateState(clean);
    localStorage.setItem('plasiyer_van_plate', clean);
    const matched = erpLocations.find(
      (l) =>
        l.name.trim().toUpperCase() === clean.toUpperCase() ||
        l.plate.trim().toUpperCase() === clean.toUpperCase() ||
        l.id === clean
    );
    if (matched) {
      loadStocksForLocation(matched, serverConfig);
    } else if (!isDemoMode(serverConfig)) {
      loadStocksForLocation(clean, serverConfig);
    }
  };

  const addErpLocation = async (payload: {
    name: string;
    type: ErpLocationType;
    plate?: string;
    address?: string;
    phone?: string;
  }): Promise<ErpLocation> => {
    const cleanName = (payload.name || payload.plate || '').trim();
    if (!cleanName) {
      throw new Error('Araç plakası veya şube adı zorunludur.');
    }

    if (!isDemoMode(serverConfig) && isOnline) {
      const created = await apiService.createLocation(serverConfig, {
        ...payload,
        name: cleanName,
      });
      await refreshLocations(created.name);
      soundNotification.playOrderChime();
      return created;
    }

    // Demo / Çevrimdışı modda yerel olarak ekle
    const localLoc: ErpLocation = {
      id: 'LOC-' + Date.now(),
      parentId: '0',
      name: cleanName,
      plate: (payload.plate || cleanName).toUpperCase(),
      type: payload.type || 'arac',
      codeLabel:
        payload.type === 'merkez'
          ? '01 Merkez Depo'
          : payload.type === 'sube'
          ? `${String(erpLocations.length + 1).padStart(2, '0')} Şube Depo`
          : `${String(erpLocations.length + 1).padStart(2, '0')} Araç Depo`,
      address: payload.address || '',
      phone: payload.phone || '',
      itemCount: 0,
      totalQuantity: 0,
      assignedRepNames: '',
      hotSaleEnabled: true,
      orderEnabled: true,
    };
    const nextLocs = [...erpLocations, localLoc];
    setErpLocations(nextLocs);
    try {
      localStorage.setItem('plasiyer_erp_locations_v1', JSON.stringify(nextLocs));
    } catch {
      // ignore
    }
    setVanPlateState(localLoc.name);
    localStorage.setItem('plasiyer_van_plate', localLoc.name);
    soundNotification.playOrderChime();
    return localLoc;
  };

  const [erpPosCards, setErpPosCards] = useState<ErpPosCard[]>(() => {
    try {
      const saved = localStorage.getItem(makePosCardsCacheKey(serverConfig));
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore
    }
    const isGuneylerOrDemo =
      isDemoMode(serverConfig) ||
      (serverConfig?.sqlDatabase || '').trim().toUpperCase().includes('GUNEYLER') ||
      (serverConfig?.companyCode || '').trim().toUpperCase().includes('GUNEYLER');
    return isGuneylerOrDemo ? DEFAULT_ERP_POS_CARDS : [];
  });

  const refreshBankPosCards = async () => {
    if (userRole === 'admin') return;
    try {
      const cards = await apiService.fetchBankPosCards(serverConfig);
      if (Array.isArray(cards)) {
        setErpPosCards(cards);
        try {
          localStorage.setItem(makePosCardsCacheKey(serverConfig), JSON.stringify(cards));
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    if (userRole === 'admin') {
      return;
    }
    // Firma / Veritabanı değiştiğinde ilgili firmanın önbelleğini yükle ve canlı SQL'den çek
    try {
      const savedLocs = localStorage.getItem(makeLocationsCacheKey(serverConfig));
      setErpLocations(savedLocs ? JSON.parse(savedLocs) : []);
    } catch {
      setErpLocations([]);
    }
    try {
      const savedPos = localStorage.getItem(makePosCardsCacheKey(serverConfig));
      if (savedPos) {
        setErpPosCards(JSON.parse(savedPos));
      } else {
        const isGuneylerOrDemo =
          isDemoMode(serverConfig) ||
          (serverConfig?.sqlDatabase || '').trim().toUpperCase().includes('GUNEYLER') ||
          (serverConfig?.companyCode || '').trim().toUpperCase().includes('GUNEYLER');
        setErpPosCards(isGuneylerOrDemo ? DEFAULT_ERP_POS_CARDS : []);
      }
    } catch {
      setErpPosCards([]);
    }
    refreshBankPosCards();
    if (!isOnline || isDemoMode(serverConfig)) {
      return;
    }
    refreshLocations();
    apiService
      .fetchCustomerAgreements(serverConfig)
      .then((ags) => {
        setCustomerAgreements(ags);
      })
      .catch(() => {});
  }, [
    userRole,
    isOnline,
    serverConfig.sqlDatabase,
    serverConfig.sqlHost,
    serverConfig.companyCode,
  ]);

  const loadVanStock = async (items: VanLoadingItem[], notes?: string): Promise<VanLoadingRecord> => {
    const res = await vanStockService.recordVanLoading({
      vanPlate,
      salesRepCode: salesRep.code,
      salesRepName: salesRep.name,
      items,
      notes,
    });
    soundNotification.playOrderChime();
    return res;
  };

  const auditVanStock = async (items: VanAuditItem[], notes?: string): Promise<VanAuditRecord> => {
    const res = await vanStockService.recordVanAudit({
      vanPlate,
      salesRepCode: salesRep.code,
      salesRepName: salesRep.name,
      items,
      notes,
    });
    soundNotification.playOrderChime();
    return res;
  };

  const getVanStockByCode = (productCode: string): number => {
    const item = vanStocks.find((v) => v.productCode === productCode);
    return item ? item.currentStock : 0;
  };

  const login = (user: AuthUser) => {
    setCurrentUser(user);
    localStorage.setItem('plasiyer_auth_user', JSON.stringify(user));
    if (user.role === 'admin') {
      setUserRole('admin');
      localStorage.setItem('b2b_user_role', 'admin');
      setCurrentCustomerUser(null);
      setSelectedCustomer(null);
    } else if (user.role === 'customer') {
      setUserRole('customer');
      localStorage.setItem('b2b_user_role', 'customer');
      if (user.customerCode) {
        db.customers.where('code').equals(user.customerCode).first().then((c) => {
          if (c) {
            setCurrentCustomerUser(c);
            setSelectedCustomer(c);
            localStorage.setItem('b2b_current_customer', JSON.stringify(c));
          }
        });
      }
    } else {
      setUserRole('plasiyer');
      localStorage.setItem('b2b_user_role', 'plasiyer');
      setActiveTab('catalog');
      if (user.salesRepCode) {
        const rep: SalesRep = {
          code: user.salesRepCode,
          name: user.name,
          firstName: user.firstName,
          lastName: user.lastName,
          companyCode: user.companyCode,
          accountRole: user.accountRole === 'manager' ? 'manager' : 'plasiyer',
          title: user.accountRole === 'manager' ? 'Firma Yetkilisi' : 'Saha Satış Temsilcisi',
        };
        setSalesRep(rep);
        localStorage.setItem('plasiyer_rep', JSON.stringify(rep));
      }
      if (user.locationName && user.locationName.trim().toUpperCase() !== 'MERKEZ') {
        setVanPlate(user.locationName.trim());
      }
    }
  };

  const logout = () => {
    setCurrentUser(null);
    localStorage.removeItem('plasiyer_auth_user');
    localStorage.removeItem('b2b_user_role');
    setSelectedCustomer(null);
    setRawCart([]);
  };

  // Aktif oturumdaki müşteri firmanın lisans süresi dolmuşsa oturumu anında sonlandır ve ikaz göster
  useEffect(() => {
    if (!currentUser || currentUser.role === 'admin') return;
    const targetCompany = currentUser.companyCode || serverConfig.companyCode;
    if (!targetCompany) return;

    let cancelled = false;
    const verifyActiveLicense = async () => {
      const status = await plasiyerAuthService.checkCompanyLicenseStatus(targetCompany);
      if (cancelled) return;
      const remoteCfg = status.matchedServerConfig;
      if (remoteCfg && remoteCfg.sqlHost && remoteCfg.sqlDatabase) {
        const dbChanged =
          (remoteCfg.sqlDatabase || '').trim().toUpperCase() !==
            (serverConfig.sqlDatabase || '').trim().toUpperCase() ||
          (remoteCfg.sqlHost || '').trim() !== (serverConfig.sqlHost || '').trim() ||
          (remoteCfg.sqlPort || '1433').trim() !== (serverConfig.sqlPort || '1433').trim() ||
          (remoteCfg.sqlUser || '').trim() !== (serverConfig.sqlUser || '').trim() ||
          (!serverConfig.sqlPassword && Boolean(remoteCfg.sqlPassword));
        const pwdTokenUpdated =
          Boolean(remoteCfg.sqlPassword) &&
          (remoteCfg.sqlPassword ?? '') !== (serverConfig.sqlPassword ?? '');

        if (
          dbChanged ||
          pwdTokenUpdated ||
          (status.licenseExpireDate && status.licenseExpireDate !== serverConfig.licenseExpireDate)
        ) {
          const nextCfg: ServerConfig = {
            ...serverConfig,
            apiUrl: remoteCfg.apiUrl || '/api',
            companyCode: remoteCfg.companyCode || serverConfig.companyCode,
            companyTitle: remoteCfg.companyTitle || serverConfig.companyTitle,
            period: remoteCfg.period || serverConfig.period,
            sqlHost: remoteCfg.sqlHost,
            sqlPort: remoteCfg.sqlPort || '1433',
            sqlDatabase: remoteCfg.sqlDatabase,
            sqlUser: remoteCfg.sqlUser,
            sqlPassword: remoteCfg.sqlPassword || serverConfig.sqlPassword,
            licenseExpireDate: status.licenseExpireDate || remoteCfg.licenseExpireDate || serverConfig.licenseExpireDate,
          };
          setServerConfig(nextCfg);
          localStorage.setItem('plasiyer_server_config', JSON.stringify(nextCfg));
          if (dbChanged) {
            syncService.pullDataFromERP(nextCfg, salesRep.code).then((res) => {
              if (res.companyInfo) {
                persistIssuerInfo(nextCfg, res.companyInfo);
              }
            }).catch(() => {});
          }
        }
      } else if (status.licenseExpireDate && status.licenseExpireDate !== serverConfig.licenseExpireDate) {
        setServerConfig((prev) => {
          const next = { ...prev, licenseExpireDate: status.licenseExpireDate };
          localStorage.setItem('plasiyer_server_config', JSON.stringify(next));
          return next;
        });
      }
      if (status.licenseExpired) {
        try {
          sessionStorage.setItem(LICENSE_EXPIRED_SESSION_KEY, LICENSE_EXPIRED_MESSAGE);
        } catch {
          // ignore
        }
        logout();
        return;
      }

      // Aktif plasiyerin Rut Bölgesi ve Stok yetkilerini sunucuyla eşitle (Yönetici Ayarlardan değiştirdiyse anında yansısın)
      try {
        const activeCfg = remoteCfg && remoteCfg.sqlHost ? remoteCfg : serverConfig;
        const syncedAccounts = await plasiyerAuthService.syncAccountsFromSql(activeCfg);
        if (cancelled) return;
        const rCode = (currentUser.salesRepCode || currentUser.code || '').trim().toUpperCase();
        const cCode = (currentUser.companyCode || activeCfg.companyCode || '').trim().toUpperCase();
        const myAcc = syncedAccounts.find(
          (a) => a.companyCode.toUpperCase() === cCode && a.repCode.toUpperCase() === rCode
        );
        if (myAcc) {
          setCurrentUser((prev) => {
            if (!prev) return prev;
            const nextUser: AuthUser = {
              ...prev,
              accountRole: myAcc.accountRole === 'manager' ? 'manager' : 'plasiyer',
              locationName: myAcc.locationName ?? prev.locationName,
              viewAllRoutes: Boolean(myAcc.viewAllRoutes),
              allowedRouteRegions: myAcc.allowedRouteRegions,
              erpAssignedRegions: myAcc.erpAssignedRegions ?? prev.erpAssignedRegions,
              viewAllStocks: Boolean(myAcc.viewAllStocks),
              allowedStockGroups: myAcc.allowedStockGroups,
              erpAssignedStockGroups: myAcc.erpAssignedStockGroups ?? prev.erpAssignedStockGroups,
              erpForbiddenStockGroups: myAcc.erpForbiddenStockGroups ?? prev.erpForbiddenStockGroups,
              canEditDocs:
                myAcc.accountRole === 'manager'
                  ? myAcc.canEditDocs ?? true
                  : Boolean(myAcc.canEditDocs),
              canSellOutOfStock:
                myAcc.accountRole === 'manager'
                  ? myAcc.canSellOutOfStock ?? true
                  : Boolean(myAcc.canSellOutOfStock),
              canEditPrices:
                myAcc.accountRole === 'manager'
                  ? myAcc.canEditPrices ?? true
                  : Boolean(myAcc.canEditPrices),
            };
            const prevJson = JSON.stringify(prev);
            const nextJson = JSON.stringify(nextUser);
            if (prevJson === nextJson) return prev;
            localStorage.setItem('plasiyer_auth_user', nextJson);
            return nextUser;
          });
        }
      } catch {
        // ignore offline account refresh error
      }
    };

    verifyActiveLicense();
    const onFocus = () => {
      verifyActiveLicense();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        verifyActiveLicense();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [currentUser?.id, currentUser?.role, currentUser?.companyCode, serverConfig.companyCode]);

  // HTML class senkronizasyonu
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('b2b_theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Rol Değiştirme (Plasiyer vs Müşteri)
  const switchUserRole = (role: UserRole, customer?: Customer | null) => {
    setUserRole(role);
    localStorage.setItem('b2b_user_role', role);

    if (role === 'customer' && customer) {
      setCurrentCustomerUser(customer);
      setSelectedCustomer(customer);
      localStorage.setItem('b2b_current_customer', JSON.stringify(customer));
      setActiveTab('catalog'); // Müşteriyi doğrudan vitrine götür
    } else {
      setCurrentCustomerUser(null);
      localStorage.removeItem('b2b_current_customer');
      // Plasiyer moduna dönünce cariler sekmesine geç
      setActiveTab('customers');
    }
  };

  // Bekleyen veya ağ hatası nedeniyle tekrar denenecek sipariş sayısı için Dexie Canlı Sorgu
  const pendingOrders = useLiveQuery(
    () => db.orders.where('status').anyOf(['pending', 'failed']).toArray(),
    []
  );
  const pendingOrdersCount = pendingOrders ? pendingOrders.length : 0;

  // Bekleyen tahsilat sayısı için Dexie Canlı Sorgu
  const pendingCollections = useLiveQuery(
    () => db.collections.where('syncStatus').anyOf(['pending', 'failed']).toArray(),
    []
  );
  const pendingCollectionsCount = pendingCollections ? pendingCollections.length : 0;

  // Bekleyen iade fişi sayısı için Dexie Canlı Sorgu (Aşama 6 - C)
  const pendingReturns = useLiveQuery(
    () => db.returns.where('syncStatus').anyOf(['pending', 'failed']).toArray(),
    []
  );
  const pendingReturnsCount = pendingReturns ? pendingReturns.length : 0;

  // Tahsilat Modalı State
  const [isCollectionModalOpen, setIsCollectionModalOpen] = useState<boolean>(false);
  const [collectionTargetCustomer, setCollectionTargetCustomer] = useState<Customer | null>(null);

  const openCollectionModal = (customer?: Customer | null) => {
    setCollectionTargetCustomer(customer || selectedCustomer || null);
    setIsCollectionModalOpen(true);
    refreshBankPosCards();
  };

  const closeCollectionModal = () => {
    setIsCollectionModalOpen(false);
    setCollectionTargetCustomer(null);
  };

  // İade Modalı State (Aşama 6 - C)
  const [isReturnModalOpen, setIsReturnModalOpen] = useState<boolean>(false);
  const [returnTargetCustomer, setReturnTargetCustomer] = useState<Customer | null>(null);

  const openReturnModal = (customer?: Customer | null) => {
    setReturnTargetCustomer(customer || selectedCustomer || null);
    setIsReturnModalOpen(true);
  };

  const closeReturnModal = () => {
    setIsReturnModalOpen(false);
    setReturnTargetCustomer(null);
  };

  // Günlük Kapanış (Z Raporu) Modalı State (Aşama 6 - A)
  const [isDailyReportModalOpen, setIsDailyReportModalOpen] = useState<boolean>(false);
  const openDailyReportModal = () => setIsDailyReportModalOpen(true);
  const closeDailyReportModal = () => setIsDailyReportModalOpen(false);

  // Çift Yönlü Canlı Otomatik Senkronizasyon (Aşama 6 - B)
  const [lastSyncTime, setLastSyncTime] = useState<Date | null>(() => {
    const saved = localStorage.getItem('plasiyer_last_sync_time');
    return saved ? new Date(saved) : null;
  });
  const [autoSyncEnabled, setAutoSyncEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem('plasiyer_auto_sync');
    return saved !== 'false';
  });

  const toggleAutoSync = () => {
    setAutoSyncEnabled((prev) => {
      const next = !prev;
      localStorage.setItem('plasiyer_auto_sync', String(next));
      return next;
    });
  };

  // Termal Fiş Modalı State
  const [activePrintSlip, setActivePrintSlip] = useState<PrintSlipParams | null>(null);

  const openPrintSlip = (params: PrintSlipParams) => {
    setActivePrintSlip(params);
  };

  const closePrintSlip = () => {
    setActivePrintSlip(null);
  };

  // Bildirimler State (Aşama 3)
  const [notifications, setNotifications] = useState<AppNotification[]>(() => {
    const saved = localStorage.getItem('app_notifications');
    return saved ? JSON.parse(saved) : [];
  });
  const [activeToastNotification, setActiveToastNotification] = useState<AppNotification | null>(null);

  useEffect(() => {
    localStorage.setItem('app_notifications', JSON.stringify(notifications.slice(0, 50)));
  }, [notifications]);

  const unreadNotificationsCount = notifications.filter((n) => !n.read).length;

  const markNotificationAsRead = (id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, read: true } : n))
    );
  };

  const markAllNotificationsAsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  const dismissToastNotification = () => {
    setActiveToastNotification(null);
  };

  const requestNotificationPermission = async () => {
    return await soundNotification.requestNotificationPermission();
  };

  // SSE Canlı Bildirim Dinleyicisi (Yalnızca yerel sunucuda; Serverless bulut ortamında devre dışı)
  useEffect(() => {
    if (isDemoMode(serverConfig) || isRemoteHost()) return;

    let eventSource: EventSource | null = null;
    try {
      const streamUrl = `${resolveApiBaseUrl(serverConfig)}/notifications/stream?company=${encodeURIComponent(serverConfig.companyCode || '01')}`;
      eventSource = new EventSource(streamUrl);

      eventSource.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload.type === 'connected') return;

          const notifItem: AppNotification = {
            id: payload.id || 'notif-' + Date.now(),
            type: payload.type || 'new_order',
            title: payload.title || 'Bildirim',
            message: payload.message || '',
            timestamp: payload.timestamp || new Date().toISOString(),
            orderDocNo: payload.orderDocNo,
            orderTempId: payload.orderTempId,
            amount: payload.amount,
            customerName: payload.customerName,
            read: false,
            data: payload,
          };

          // Ses Çal & Bildirim Göster
          if (payload.type === 'new_order') {
            soundNotification.playOrderChime();
          } else if (payload.type === 'new_collection') {
            soundNotification.playPaymentChime();
          } else {
            soundNotification.playOrderChime();
          }

          soundNotification.showBrowserNotification(notifItem.title, {
            body: notifItem.message,
          });

          setActiveToastNotification(notifItem);
          setNotifications((prev) => [notifItem, ...prev.slice(0, 49)]);

          // Otomatik toast kapatma (7 sn)
          setTimeout(() => {
            setActiveToastNotification((current) => (current?.id === notifItem.id ? null : current));
          }, 7000);
        } catch (e) {
          console.error('SSE Message parsing error:', e);
        }
      };

      eventSource.onerror = () => {
        // Tarayıcı otomatik olarak yeniden bağlanacaktır
      };
    } catch (err) {
      console.warn('EventSource initialization warning:', err);
    }

    return () => {
      if (eventSource) {
        eventSource.close();
      }
    };
  }, [serverConfig.apiUrl]);

  // Plasiyer modunda kendine tanımlı rutlarda yer almayan bir cari asla seçili kalamaz;
  // ayrıca eski önbellek şemasından (erpRouteSynced olmayan) cari varsa arka planda anında taze ERP12 rut-cari şemasını çek
  useEffect(() => {
    if (!currentUser || currentUser.role !== 'plasiyer' || isCompanyManager) return;
    if (!selectedCustomer) return;
    let cancelled = false;
    (async () => {
      const latest = (await db.customers.get(selectedCustomer.id)) || selectedCustomer;
      if (cancelled) return;
      const allowed = filterCustomersForPlasiyer([latest], currentUser, isCompanyManager);
      if (allowed.length === 0) {
        setSelectedCustomer(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentUser, isCompanyManager, selectedCustomer]);

  useEffect(() => {
    if (!currentUser || isDemoMode(serverConfig)) return;
    let cancelled = false;
    (async () => {
      try {
        const sample = await db.customers.limit(1).toArray();
        const cCode = (serverConfig.companyCode || currentUser.companyCode || '')
          .trim()
          .toUpperCase();
        const hasRoutesCache =
          Boolean(cCode) && localStorage.getItem(`plasiyer_erp_routes_${cCode}`) !== null;
        const needsRouteSchemaUpgrade =
          sample.length === 0 || !sample[0]?.erpRouteSynced || !hasRoutesCache;
        if (!needsRouteSchemaUpgrade || cancelled) return;

        const repCode = (currentUser.salesRepCode || currentUser.code || '').trim();
        const [freshCusts] = await Promise.all([
          apiService.fetchCustomers(serverConfig, repCode, true).catch(() => null),
          apiService.fetchErpRoutes(serverConfig, true).catch(() => []),
        ]);
        if (cancelled || !Array.isArray(freshCusts)) return;
        await db.transaction('rw', db.customers, async () => {
          const newIds = new Set(freshCusts.map((c) => String(c.id)));
          const allKeys = await db.customers.toCollection().primaryKeys();
          const obsolete = allKeys.filter((k) => !newIds.has(String(k)));
          if (obsolete.length > 0) {
            await db.customers.bulkDelete(obsolete as string[]);
          }
          if (freshCusts.length > 0) {
            await db.customers.bulkPut(freshCusts);
          }
        });
      } catch {
        // ignore offline
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    currentUser?.id,
    currentUser?.companyCode,
    currentUser?.salesRepCode,
    serverConfig.companyCode,
    serverConfig.apiUrl,
  ]);

  // Başlangıç tohum verisi kontrolü ve mevcut yerel siparişlerin/carilerin KDV Dahil & İskonto normalizasyonu
  useEffect(() => {
    seedInitialDataIfNeeded();
    (async () => {
      try {
        const custs = await db.customers.toArray();
        for (const c of custs) {
          if (c.specialDiscount && c.specialDiscount >= 100) {
            await db.customers.update(c.id, { specialDiscount: 0 });
          }
        }
        const orders = await db.orders.toArray();
        for (const ord of orders) {
          if (!ord.id || !Array.isArray(ord.items) || ord.items.length === 0) continue;
          let rawSubExcl = 0;
          let rawDiscExcl = 0;
          let rawGrandIncl = 0;
          let changed = false;
          const fixedItems = ord.items.map((it) => {
            if (it.isGift) return it;
            const qty = Number(it.quantity || 1);
            const unitPrice = Number(it.unitPrice || 0);
            const vatRate = Number(it.vatRate ?? 20);
            const vatMult = 1 + vatRate / 100;
            const rawDisc = Number(it.discountPercent || 0);
            const safeDisc = rawDisc > 0 && rawDisc < 100 ? rawDisc : 0;
            const netPrice = unitPrice * (1 - safeDisc / 100);
            const netIncl = Number((netPrice * qty).toFixed(2));
            const grossExcl = (unitPrice * qty) / vatMult;
            const discExcl = grossExcl * (safeDisc / 100);
            const netExcl = netIncl / vatMult;
            const vatAmt = Number((netIncl - netExcl).toFixed(2));
            rawSubExcl += grossExcl;
            rawDiscExcl += discExcl;
            rawGrandIncl += netIncl;
            if (Math.abs((it.grandTotal || 0) - netIncl) > 0.01 || it.discountPercent !== safeDisc) {
              changed = true;
            }
            return {
              ...it,
              discountPercent: safeDisc,
              netPrice,
              totalAmount: netIncl,
              vatAmount: vatAmt,
              grandTotal: netIncl,
            };
          });
          const campDisc = Number(ord.campaignDiscount || 0);
          const subtotal = Number(rawSubExcl.toFixed(2));
          const totalDiscount = Number((rawDiscExcl + campDisc).toFixed(2));
          const grandTotal = Math.max(0, Number((rawGrandIncl - campDisc).toFixed(2)));
          const totalVat = Math.max(0, Number((grandTotal - (subtotal - totalDiscount)).toFixed(2)));
          if (changed || Math.abs((ord.grandTotal || 0) - grandTotal) > 0.01) {
            await db.orders.update(ord.id, {
              items: fixedItems,
              subtotal,
              totalDiscount,
              totalVat,
              grandTotal,
            });
          }
        }
      } catch {
        // ignore migration errors
      }
    })();
  }, []);

  // Online / Offline dinleyicisi & Bekleyen Kuyruğu Otomatik İletme
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      plasiyerAuthService.flushPendingLoginLogs().catch(() => {});
      if (autoSyncEnabled && !isDemoMode(serverConfig)) {
        syncService.pushPendingOrdersToERP(serverConfig);
        syncService.pushPendingCollectionsToERP(serverConfig);
        syncService.pushPendingReturnsToERP(serverConfig);
      }
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [serverConfig, autoSyncEnabled]);

  // Uygulama açılışında veya aktif SQL veritabanı değiştiğinde önce bekleyen/hatalı siparişleri gönder, ardından güncel stok, sipariş ve görselleri çek
  useEffect(() => {
    if (userRole === 'admin' || !isOnline || isDemoMode(serverConfig)) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      syncService
        .fullSync(serverConfig, salesRep.code)
        .then((res) => {
          if (cancelled) return;
          if (res.companyInfo) {
            persistIssuerInfo(serverConfig, res.companyInfo);
          }
          if (res.success) {
            const now = new Date();
            setLastSyncTime(now);
            localStorage.setItem('plasiyer_last_sync_time', now.toISOString());
          }
        })
        .catch(() => {});
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    userRole,
    isOnline,
    serverConfig.sqlDatabase,
    serverConfig.sqlHost,
    serverConfig.companyCode,
  ]);

  // Aşama 6 - B: Arka Planda Canlı Çift Yönlü Otomatik Senkronizasyon (60 sn)
  useEffect(() => {
    if (userRole === 'admin' || !autoSyncEnabled || !isOnline || isDemoMode(serverConfig)) {
      return;
    }

    const intervalId = setInterval(async () => {
      if (isSyncing) return;
      try {
        const res = await syncService.fullSync(serverConfig, salesRep.code);
        const now = new Date();
        setLastSyncTime(now);
        localStorage.setItem('plasiyer_last_sync_time', now.toISOString());

        if ((res.syncedOrdersCount || 0) > 0 || (res.syncedCollectionsCount || 0) > 0 || (res.syncedReturnsCount || 0) > 0) {
          soundNotification.playOrderChime();
          setActiveToastNotification({
            id: 'notif-auto-sync-' + Date.now(),
            type: 'system',
            title: '🔄 Otomatik Canlı Eşitleme',
            message: `${res.syncedOrdersCount || 0} sipariş, ${res.syncedCollectionsCount || 0} tahsilat, ${res.syncedReturnsCount || 0} iade merkeze aktarıldı.`,
            timestamp: now.toISOString(),
            read: false,
          });
          setTimeout(() => setActiveToastNotification(null), 5000);
        }
      } catch (err) {
        console.warn('Otomatik senkronizasyon kontrolü:', err);
      }
    }, 60000);

    return () => clearInterval(intervalId);
  }, [autoSyncEnabled, isOnline, isSyncing, serverConfig, salesRep.code]);

  // Sunucu yapılandırmasını kaydet
  const updateServerConfig = (newConfig: Partial<ServerConfig>) => {
    const updated = { ...serverConfig, ...newConfig };
    setServerConfig(updated);
    localStorage.setItem('plasiyer_server_config', JSON.stringify(updated));
    plasiyerAuthService.upsertCompanyProfileFromConfig(updated);

    // Canlı bir SQL / API bağlantısına geçiş yapıldıysa hemen ürün ve carileri SQL'den çek
    if (!isDemoMode(updated)) {
      setTimeout(() => {
        syncService.pullDataFromERP(updated, salesRep.code).then((res) => {
          const now = new Date();
          if (res.companyInfo) {
            persistIssuerInfo(updated, res.companyInfo);
          }
          if (res.success) {
            setLastSyncTime(now);
            localStorage.setItem('plasiyer_last_sync_time', now.toISOString());
            setActiveToastNotification({
              id: 'notif-sync-success-' + Date.now(),
              type: 'system',
              title: '✅ Gerçek SQL Verileri Yüklendi',
              message: `${res.productsCount || 0} adet canlı ürün ve ${res.customersCount || 0} adet cari veritabanından aktarıldı.`,
              timestamp: now.toISOString(),
              read: false,
            });
            setTimeout(() => setActiveToastNotification(null), 6000);
          } else if (res.error) {
            setActiveToastNotification({
              id: 'notif-sync-err-' + Date.now(),
              type: 'system',
              title: '⚠️ SQL Veri Çekme Uyarısı',
              message: res.error,
              timestamp: now.toISOString(),
              read: false,
            });
            setTimeout(() => setActiveToastNotification(null), 7000);
          }
        }).catch((err) => {
          console.warn('Otomatik canlı veri çekme hatası:', err);
        });
      }, 200);
    }
  };

  const getBasePriceForCustomer = (product: Product | undefined, fallbackPrice: number, cust?: Customer | null) => {
    if (!product) return fallbackPrice;
    const standardPrice = product.price1 > 0 ? product.price1 : Math.max(product.price2, product.price3, fallbackPrice, 0);
    if (!cust) return standardPrice;
    if (cust.priceList === 2 && product.price2 > 0) return product.price2;
    if (cust.priceList === 3 && product.price3 > 0) return product.price3;
    return standardPrice;
  };

  const getSafeCustomerDiscount = (cust?: Customer | null): number => {
    const raw = Number(cust?.specialDiscount || 0);
    return raw > 0 && raw < 100 ? raw : 0;
  };

  // Cari Satış Fiyat Anlaşmaları (ERP12 CARI_ANLASMA & CARI_ANLASMA_DETAY)
  const [customerAgreements, setCustomerAgreements] = useState<CustomerAgreementItem[]>(() =>
    apiService.getCachedCustomerAgreements(serverConfig)
  );
  const [isAgreementPricingEnabled, setIsAgreementPricingEnabled] = useState<boolean>(true);

  useEffect(() => {
    setCustomerAgreements(apiService.getCachedCustomerAgreements(serverConfig));
  }, [serverConfig.companyCode, serverConfig.sqlDatabase]);

  useEffect(() => {
    const onAgreementsUpdated = () => {
      setCustomerAgreements(apiService.getCachedCustomerAgreements(serverConfig));
    };
    window.addEventListener('plasiyer-customer-agreements-updated', onAgreementsUpdated);
    return () => {
      window.removeEventListener('plasiyer-customer-agreements-updated', onAgreementsUpdated);
    };
  }, [serverConfig]);

  // ERP12'de yeni Cari Anlaşması kaydedilip uygulamaya dönüldüğünde veya Sepet açıldığında anında canlı çek
  useEffect(() => {
    if (userRole === 'admin' || !isOnline || isDemoMode(serverConfig)) return;
    let lastFetchAt = 0;
    const refreshLiveAgreements = () => {
      const now = Date.now();
      if (now - lastFetchAt < 2500) return;
      lastFetchAt = now;
      apiService
        .fetchCustomerAgreements(serverConfig, true)
        .then((ags) => setCustomerAgreements(ags))
        .catch(() => {});
    };

    if (activeTab === 'cart' || selectedCustomer) {
      refreshLiveAgreements();
    }

    const onWindowFocus = () => refreshLiveAgreements();
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [userRole, isOnline, serverConfig, activeTab, selectedCustomer?.id]);

  const parseCascadingDiscountFormula = (
    formulaRaw?: string
  ): { effectivePercent: number; cleanFormula: string } => {
    const cleaned = String(formulaRaw || '')
      .trim()
      .replace(/,/g, '.');
    if (!cleaned) return { effectivePercent: 0, cleanFormula: '' };
    const parts = cleaned
      .split('+')
      .map((s) => parseFloat(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0 && n < 100);
    if (parts.length === 0) return { effectivePercent: 0, cleanFormula: '' };
    let remaining = 1;
    parts.forEach((p) => {
      remaining *= 1 - p / 100;
    });
    const effectivePercent = Number(((1 - remaining) * 100).toFixed(6));
    const cleanFormula = parts.map((p) => String(Number(p.toFixed(4)))).join('+');
    return { effectivePercent, cleanFormula };
  };

  const getAgreementsForCustomer = (
    cust: Customer | null | undefined,
    allAgreements: CustomerAgreementItem[]
  ): CustomerAgreementItem[] => {
    if (!cust || !Array.isArray(allAgreements) || allAgreements.length === 0) return [];
    const custId = (cust.id || '').trim();
    const custCodeUpper = (cust.code || '').trim().toUpperCase();
    const custGroupUpper = (cust.groupName || '').trim().toUpperCase();

    const directMatches = allAgreements.filter(
      (ag) =>
        !ag.isGroupAgreement &&
        ((custId && ag.customerId === custId) ||
          (custCodeUpper && ag.customerCode.trim().toUpperCase() === custCodeUpper))
    );
    const groupMatches = custGroupUpper
      ? allAgreements.filter(
          (ag) => ag.isGroupAgreement && (ag.groupName || '').trim().toUpperCase() === custGroupUpper
        )
      : [];

    // Doğrudan cariye özel anlaşma grup anlaşmasından önceliklidir
    return [...directMatches, ...groupMatches];
  };

  const findProductAgreementForCustomer = (
    cust: Customer | null | undefined,
    productId: string,
    productCode: string,
    allAgreements: CustomerAgreementItem[] = customerAgreements
  ): CustomerAgreementItem | null => {
    const applicable = getAgreementsForCustomer(cust, allAgreements);
    if (applicable.length === 0) return null;
    const pId = (productId || '').trim();
    const pCodeUpper = (productCode || '').trim().toUpperCase();
    return (
      applicable.find(
        (ag) =>
          (pId && ag.productId === pId) ||
          (pCodeUpper && ag.productCode.trim().toUpperCase() === pCodeUpper)
      ) || null
    );
  };

  const resolveLinePricingForCustomer = (
    matchedProd: Product | undefined,
    fallbackOriginalPrice: number,
    productId: string,
    productCode: string,
    fallbackVatRate: number,
    cust: Customer | null | undefined,
    useAgreements: boolean,
    allAgreements: CustomerAgreementItem[] = customerAgreements
  ) => {
    const basePrice = getBasePriceForCustomer(matchedProd, fallbackOriginalPrice, cust);
    const custDiscount = getSafeCustomerDiscount(cust);
    const vatRate = fallbackVatRate ?? matchedProd?.vatRate ?? 20;
    const vatMult = 1 + vatRate / 100;

    if (cust && useAgreements) {
      const ag = findProductAgreementForCustomer(cust, productId, productCode, allAgreements);
      if (ag) {
        // ERP12 CARI_ANLASMA_FIYAT_VER mantığı:
        // Kullanıcı anlaşma ekranında 'Kdv dahil fiyat' (DAHIL_FIYAT) veya 'Fiyat' (FIYAT) girer;
        // varsa ISKONTO uygulanarak ANLASMA_FIYAT (KDV hariç) ve DAHIL_ANLASMA_FIYAT (KDV dahil) otomatik oluşur.
        const { effectivePercent, cleanFormula } = parseCascadingDiscountFormula(ag.discountFormula);
        const agBaseInclVat =
          ag.basePriceInclVat > 0
            ? Number(ag.basePriceInclVat.toFixed(4))
            : ag.basePriceExclVat > 0
            ? Number((ag.basePriceExclVat * vatMult).toFixed(4))
            : basePrice;

        let agreedInclVat =
          ag.agreedPriceInclVat > 0
            ? Number(ag.agreedPriceInclVat.toFixed(4))
            : ag.agreedPriceExclVat > 0
            ? Number((ag.agreedPriceExclVat * vatMult).toFixed(4))
            : 0;
        if (agreedInclVat <= 0 && agBaseInclVat > 0) {
          agreedInclVat = Number((agBaseInclVat * (1 - effectivePercent / 100)).toFixed(4));
        }
        const agreedExclVat =
          ag.agreedPriceExclVat > 0
            ? ag.agreedPriceExclVat
            : agreedInclVat > 0
            ? Number((agreedInclVat / vatMult).toFixed(8))
            : 0;

        if (agreedInclVat > 0) {
          const hasExplicitDiscount =
            effectivePercent > 0 &&
            agBaseInclVat > agreedInclVat &&
            Math.abs(agBaseInclVat * (1 - effectivePercent / 100) - agreedInclVat) < 0.05;

          return {
            unitPrice: hasExplicitDiscount ? agBaseInclVat : agreedInclVat,
            discountPercent: hasExplicitDiscount ? effectivePercent : 0,
            netPrice: agreedInclVat,
            normalCatalogPrice: basePrice,
            isAgreedPrice: true,
            discountFormula: hasExplicitDiscount ? cleanFormula : '',
            agreementPriceExclVat: agreedExclVat,
            agreementDetailId: ag.detailId,
          };
        }
      }
    }

    const netPrice = basePrice * (1 - custDiscount / 100);
    return {
      unitPrice: basePrice,
      discountPercent: custDiscount,
      netPrice,
      normalCatalogPrice: basePrice,
      isAgreedPrice: false,
      discountFormula: undefined,
      agreementPriceExclVat: undefined,
      agreementDetailId: undefined,
    };
  };

  const recalculateCartForCustomer = (
    targetCustomer: Customer | null,
    useAgreements: boolean,
    allAgreements: CustomerAgreementItem[] = customerAgreements
  ) => {
    setRawCart((prev) => {
      if (prev.length === 0) return prev;
      let changed = false;
      const next = prev.map((item) => {
        if (item.isGift || item.isCustomPrice) return item;
        const matchedProd = dbProducts.find(
          (p) => p.id === item.productId || p.code === item.productCode
        );
        const vatRate = item.vatRate ?? matchedProd?.vatRate ?? 20;
        const vatMult = 1 + vatRate / 100;
        const resolved = resolveLinePricingForCustomer(
          matchedProd,
          item.originalUnitPrice || matchedProd?.price1 || item.unitPrice,
          item.productId,
          item.productCode,
          vatRate,
          targetCustomer,
          useAgreements,
          allAgreements
        );
        const netInclVat = Number((resolved.netPrice * item.quantity).toFixed(2));
        const netExclVat = netInclVat / vatMult;
        const vatAmount = Number((netInclVat - netExclVat).toFixed(2));

        if (
          item.unitPrice !== resolved.unitPrice ||
          item.discountPercent !== resolved.discountPercent ||
          item.netPrice !== resolved.netPrice ||
          Boolean(item.isAgreedPrice) !== Boolean(resolved.isAgreedPrice) ||
          item.agreementDetailId !== resolved.agreementDetailId
        ) {
          changed = true;
          return {
            ...item,
            unitPrice: resolved.unitPrice,
            originalUnitPrice: resolved.normalCatalogPrice,
            discountPercent: resolved.discountPercent,
            netPrice: resolved.netPrice,
            totalAmount: netInclVat,
            vatAmount,
            grandTotal: netInclVat,
            isAgreedPrice: resolved.isAgreedPrice,
            discountFormula: resolved.discountFormula,
            agreementPriceExclVat: resolved.agreementPriceExclVat,
            agreementDetailId: resolved.agreementDetailId,
          };
        }
        return item;
      });
      return changed ? next : prev;
    });
  };

  const activeOrderCustomer = userRole === 'customer' ? currentCustomerUser : selectedCustomer;

  const activeCustomerAgreements = useMemo<CustomerAgreementItem[]>(
    () => getAgreementsForCustomer(activeOrderCustomer, customerAgreements),
    [activeOrderCustomer, customerAgreements]
  );

  const cartAgreedItemsCount = useMemo<number>(() => {
    if (!activeOrderCustomer || activeCustomerAgreements.length === 0) return 0;
    return rawCart.filter(
      (item) =>
        !item.isGift &&
        Boolean(
          findProductAgreementForCustomer(
            activeOrderCustomer,
            item.productId,
            item.productCode,
            customerAgreements
          )
        )
    ).length;
  }, [activeOrderCustomer, activeCustomerAgreements, rawCart, customerAgreements]);

  const hasApplicableAgreementInCart = Boolean(
    activeOrderCustomer && activeCustomerAgreements.length > 0 && cartAgreedItemsCount > 0
  );

  // Cari anlaşmaları sunucudan güncellendiğinde veya seçili cari değiştiğinde sepetteki anlaşmalı fiyatları otomatik eşitle
  useEffect(() => {
    recalculateCartForCustomer(
      activeOrderCustomer,
      isAgreementPricingEnabled,
      customerAgreements
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    customerAgreements,
    activeOrderCustomer?.id,
    activeOrderCustomer?.code,
    isAgreementPricingEnabled,
    dbProducts.length,
  ]);

  const toggleAgreementPricing = () => {
    setIsAgreementPricingEnabled((prev) => {
      const nextVal = !prev;
      recalculateCartForCustomer(activeOrderCustomer, nextVal, customerAgreements);
      return nextVal;
    });
  };

  const selectCustomer = (customer: Customer | null) => {
    setSelectedCustomer(customer);
    setIsAgreementPricingEnabled(true);
    recalculateCartForCustomer(customer, true, customerAgreements);
  };

  // Müşteriye Özel Fiyat Hesaplama Motoru ("Size Özel" & "Anlaşmalı Fiyat" Kurgusu)
  const calculateCustomerPrice = (
    product: Product, 
    customCustomer?: Customer | null
  ): CustomerPriceInfo => {
    const targetCustomer = customCustomer !== undefined ? customCustomer : (userRole === 'customer' ? currentCustomerUser : selectedCustomer);
    const standardPrice = product.price1 > 0 ? product.price1 : Math.max(product.price2, product.price3, 1);

    if (!targetCustomer) {
      return {
        standardPrice,
        customerPrice: standardPrice,
        discountPercent: 0,
        hasSpecialPrice: false,
        savingsAmount: 0,
      };
    }

    const useAgreements =
      customCustomer !== undefined ? true : isAgreementPricingEnabled;
    const resolved = resolveLinePricingForCustomer(
      product,
      standardPrice,
      product.id,
      product.code,
      product.vatRate ?? 20,
      targetCustomer,
      useAgreements,
      customerAgreements
    );

    const finalPrice = resolved.netPrice;
    const hasSpecialPrice = finalPrice < standardPrice || Boolean(resolved.isAgreedPrice);
    const savingsAmount = Math.max(0, standardPrice - finalPrice);
    const totalDiscountPercent = standardPrice > 0 && finalPrice < standardPrice
      ? Math.round(((standardPrice - finalPrice) / standardPrice) * 100)
      : 0;

    return {
      standardPrice,
      customerPrice: finalPrice,
      discountPercent: totalDiscountPercent,
      hasSpecialPrice,
      savingsAmount,
      isAgreedPrice: resolved.isAgreedPrice,
      discountFormula: resolved.discountFormula,
      agreedPriceExclVat: resolved.agreementPriceExclVat,
      agreementDetailId: resolved.agreementDetailId,
    };
  };

  const addToCart = (product: Product, quantity = 1) => {
    const activeCust = userRole === 'customer' ? currentCustomerUser : selectedCustomer;
    const vatRate = product.vatRate ?? 20;
    const vatMult = 1 + vatRate / 100;
    const resolved = resolveLinePricingForCustomer(
      product,
      product.price1,
      product.id,
      product.code,
      vatRate,
      activeCust,
      isAgreementPricingEnabled,
      customerAgreements
    );

    setRawCart((prev) => {
      const existingIndex = prev.findIndex((i) => i.productId === product.id && !i.isGift);
      if (existingIndex > -1) {
        const item = prev[existingIndex];
        const newQty = item.quantity + quantity;
        const unitPrice = resolved.unitPrice;
        const safeDisc = resolved.discountPercent > 0 && resolved.discountPercent < 100 ? resolved.discountPercent : 0;
        const netPrice = resolved.netPrice;
        const netInclVat = Number((netPrice * newQty).toFixed(2));
        const netExclVat = netInclVat / vatMult;
        const vatAmount = Number((netInclVat - netExclVat).toFixed(2));

        const updated = [...prev];
        updated[existingIndex] = {
          ...item,
          quantity: newQty,
          unitPrice,
          discountPercent: safeDisc,
          netPrice,
          totalAmount: netInclVat,
          vatAmount,
          grandTotal: netInclVat,
          isAgreedPrice: resolved.isAgreedPrice,
          discountFormula: resolved.discountFormula,
          agreementPriceExclVat: resolved.agreementPriceExclVat,
          agreementDetailId: resolved.agreementDetailId,
          image: product.image || item.image,
          category: product.category || item.category,
          addedAt: item.addedAt || new Date().toISOString(),
          selected: true,
        };
        return updated;
      } else {
        const netInclVat = Number((resolved.netPrice * quantity).toFixed(2));
        const netExclVat = netInclVat / vatMult;
        const vatAmount = Number((netInclVat - netExclVat).toFixed(2));

        const newItem: OrderItem = {
          productId: product.id,
          productCode: product.code,
          barcode: product.barcode,
          productName: product.name,
          unit: product.unit,
          quantity,
          unitPrice: resolved.unitPrice,
          discountPercent: resolved.discountPercent,
          vatRate,
          netPrice: resolved.netPrice,
          totalAmount: netInclVat,
          vatAmount,
          grandTotal: netInclVat,
          originalUnitPrice: product.price1,
          isAgreedPrice: resolved.isAgreedPrice,
          discountFormula: resolved.discountFormula,
          agreementPriceExclVat: resolved.agreementPriceExclVat,
          agreementDetailId: resolved.agreementDetailId,
          image: product.image,
          category: product.category,
          addedAt: new Date().toISOString(),
          selected: true,
        };
        return [...prev, newItem];
      }
    });
  };

  const updateCartItemQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(productId);
      return;
    }
    setRawCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId && !item.isGift) {
          const baseUnitPrice = item.unitPrice;
          const rawDisc = item.discountPercent || 0;
          const safeDisc = rawDisc > 0 && rawDisc < 100 ? rawDisc : 0;
          const vatMult = 1 + (item.vatRate || 0) / 100;
          const netPrice = baseUnitPrice * (1 - safeDisc / 100);
          const netInclVat = Number((netPrice * quantity).toFixed(2));
          const netExclVat = netInclVat / vatMult;
          const vatAmount = Number((netInclVat - netExclVat).toFixed(2));
          return {
            ...item,
            quantity,
            discountPercent: safeDisc,
            netPrice,
            totalAmount: netInclVat,
            vatAmount,
            grandTotal: netInclVat,
          };
        }
        return item;
      })
    );
  };

  const updateCartItemDiscount = (productId: string, discountPercent: number) => {
    const safeDiscount = Math.max(0, Math.min(99.99, discountPercent));
    setRawCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId && !item.isGift) {
          const baseUnitPrice = item.unitPrice;
          const vatMult = 1 + (item.vatRate || 0) / 100;
          const netPrice = baseUnitPrice * (1 - safeDiscount / 100);
          const netInclVat = Number((netPrice * item.quantity).toFixed(2));
          const netExclVat = netInclVat / vatMult;
          const vatAmount = Number((netInclVat - netExclVat).toFixed(2));
          return {
            ...item,
            unitPrice: baseUnitPrice,
            discountPercent: safeDiscount,
            netPrice,
            totalAmount: netInclVat,
            vatAmount,
            grandTotal: netInclVat,
          };
        }
        return item;
      })
    );
  };

  const updateCartItemVatRate = (productId: string, vatRate: number) => {
    const safeVat = Math.max(0, Math.min(100, vatRate));
    setRawCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId && !item.isGift) {
          const vatMult = 1 + safeVat / 100;
          const netInclVat = item.grandTotal;
          const netExclVat = netInclVat / vatMult;
          const vatAmount = Number((netInclVat - netExclVat).toFixed(2));
          return {
            ...item,
            vatRate: safeVat,
            vatAmount,
            totalAmount: netInclVat,
            grandTotal: netInclVat,
          };
        }
        return item;
      })
    );
  };

  const updateCartItemNetTotal = (productId: string, netTotal: number) => {
    const safeNetTotal = Math.max(0, netTotal);
    setRawCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId && !item.isGift) {
          const qty = item.quantity > 0 ? item.quantity : 1;
          const baseUnitPrice = item.originalUnitPrice || item.unitPrice;
          const baseNetTotal = qty * baseUnitPrice;
          const vatMult = 1 + (item.vatRate || 0) / 100;
          const netExclVat = safeNetTotal / vatMult;
          const vatAmount = Number((safeNetTotal - netExclVat).toFixed(2));

          if (baseNetTotal <= 0) {
            const newUnit = safeNetTotal / qty;
            return {
              ...item,
              unitPrice: newUnit,
              originalUnitPrice: newUnit,
              discountPercent: 0,
              netPrice: newUnit,
              totalAmount: safeNetTotal,
              vatAmount,
              grandTotal: safeNetTotal,
            };
          }

          if (safeNetTotal <= baseNetTotal) {
            const rawDiscount = ((baseNetTotal - safeNetTotal) / baseNetTotal) * 100;
            const discountPercent = Math.round(rawDiscount * 100) / 100;
            const netPrice = safeNetTotal / qty;
            return {
              ...item,
              unitPrice: baseUnitPrice,
              originalUnitPrice: baseUnitPrice,
              discountPercent,
              netPrice,
              totalAmount: safeNetTotal,
              vatAmount,
              grandTotal: safeNetTotal,
            };
          } else {
            const newUnitPrice = safeNetTotal / qty;
            return {
              ...item,
              unitPrice: newUnitPrice,
              originalUnitPrice: baseUnitPrice,
              discountPercent: 0,
              netPrice: newUnitPrice,
              totalAmount: safeNetTotal,
              vatAmount,
              grandTotal: safeNetTotal,
            };
          }
        }
        return item;
      })
    );
  };

  const updateCartItemGrandTotal = (productId: string, grandTotal: number) => {
    updateCartItemNetTotal(productId, grandTotal);
  };

  const updateCartItemPrice = (productId: string, unitPrice: number) => {
    const safePrice = Math.max(0, Number(unitPrice.toFixed(4)));
    setRawCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId && !item.isGift) {
          const preservedOriginal =
            item.originalUnitPrice && item.originalUnitPrice > 0
              ? item.originalUnitPrice
              : item.unitPrice;
          const vatMult = 1 + (item.vatRate || 0) / 100;
          const netPrice = safePrice;
          const netInclVat = Number((netPrice * item.quantity).toFixed(2));
          const netExclVat = netInclVat / vatMult;
          const vatAmount = Number((netInclVat - netExclVat).toFixed(2));
          return {
            ...item,
            unitPrice: safePrice,
            originalUnitPrice: preservedOriginal,
            discountPercent: 0,
            discountFormula: undefined,
            isAgreedPrice: false,
            isCustomPrice: true,
            agreementPriceExclVat: undefined,
            agreementDetailId: undefined,
            netPrice,
            totalAmount: netInclVat,
            vatAmount,
            grandTotal: netInclVat,
          };
        }
        return item;
      })
    );
  };

  const resetCartItemPrice = (productId: string) => {
    const activeCust = userRole === 'customer' ? currentCustomerUser : selectedCustomer;
    setRawCart((prev) =>
      prev.map((item) => {
        if (item.productId !== productId || item.isGift) return item;
        const matchedProd = dbProducts.find(
          (p) => p.id === item.productId || p.code === item.productCode
        );
        const vatRate = item.vatRate ?? matchedProd?.vatRate ?? 20;
        const vatMult = 1 + vatRate / 100;
        const resolved = resolveLinePricingForCustomer(
          matchedProd,
          item.originalUnitPrice || matchedProd?.price1 || item.unitPrice,
          item.productId,
          item.productCode,
          vatRate,
          activeCust,
          isAgreementPricingEnabled,
          customerAgreements
        );
        const netInclVat = Number((resolved.netPrice * item.quantity).toFixed(2));
        const netExclVat = netInclVat / vatMult;
        const vatAmount = Number((netInclVat - netExclVat).toFixed(2));
        return {
          ...item,
          unitPrice: resolved.unitPrice,
          originalUnitPrice: resolved.normalCatalogPrice,
          discountPercent: resolved.discountPercent,
          discountFormula: resolved.discountFormula,
          netPrice: resolved.netPrice,
          totalAmount: netInclVat,
          vatAmount,
          grandTotal: netInclVat,
          isAgreedPrice: resolved.isAgreedPrice,
          isCustomPrice: false,
          agreementPriceExclVat: resolved.agreementPriceExclVat,
          agreementDetailId: resolved.agreementDetailId,
        };
      })
    );
  };

  const toggleCartItemSelected = (productId: string) => {
    setRawCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId && !item.isGift) {
          const currentSelected = item.selected !== false;
          return {
            ...item,
            selected: !currentSelected,
          };
        }
        return item;
      })
    );
  };

  const setAllCartItemsSelected = (selected: boolean) => {
    setRawCart((prev) =>
      prev.map((item) => (item.isGift ? item : { ...item, selected }))
    );
  };

  const removeFromCart = (productId: string) => {
    setRawCart((prev) => prev.filter((item) => item.productId !== productId && !item.isGift));
  };

  const clearCart = () => {
    setRawCart([]);
  };

  // Siparişi (IndexedDB + ERP12) veya Satış Fişini / Satış Faturasını (Sadece ERP12) Kaydet
  const submitCurrentOrder = async (
    deliveryDate?: string,
    notes?: string,
    documentType: 'order' | 'receipt' | 'invoice' = 'order'
  ) => {
    const activeCust = userRole === 'customer' ? currentCustomerUser : selectedCustomer;
    const isDirectErpDoc = documentType === 'receipt' || documentType === 'invoice';

    if (!activeCust && !isDirectErpDoc) {
      return { success: false, error: 'Lütfen sipariş için bir cari (müşteri) seçiniz.' };
    }
    if (cart.length === 0) {
      return { success: false, error: 'Sepetiniz boş. Lütfen ürün ekleyiniz.' };
    }

    const selectedCartItems = cart.filter((it) => it.selected !== false);
    if (selectedCartItems.length === 0) {
      return {
        success: false,
        error: 'İşlemi onaylamak için lütfen sepetteki ürünlerden en az birini işaretleyiniz.',
      };
    }

    try {
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const prefix =
        documentType === 'receipt' ? 'FIS-' : documentType === 'invoice' ? 'FTR-' : 'ORD-';
      const tempId = prefix + dateStr + '-' + Math.floor(1000 + Math.random() * 9000);

      const isManagerActor =
        isCompanyManager ||
        (currentUser?.code || '').trim().toUpperCase() === 'YONETICI' ||
        (currentUser?.salesRepCode || '').trim().toUpperCase() === 'YONETICI';

      const assignedUserLoc = !isManagerActor ? findAssignedLocationForUser(allErpLocations) : null;
      const effectiveAssignedLocName = (
        assignedUserLoc?.name ||
        (!isManagerActor ? currentUser?.locationName : '') ||
        ''
      ).trim();
      const hasNonMerkezAssignedLoc =
        Boolean(effectiveAssignedLocName) &&
        effectiveAssignedLocName.toUpperCase() !== 'MERKEZ';

      // AŞAMA 8: Sıcak Satış Kontrolü ve Araç Stoğu Düşümü (Yalnızca seçili ürünler için)
      if (userRole === 'plasiyer' && !isManagerActor && saleMode === 'hot') {
        const availability = await vanStockService.checkVanStockAvailability(selectedCartItems);
        if (!availability.isAvailable && !canSellOutOfStock) {
          const shortageNames = availability.shortages
            .map((s) => `${s.productName} (İstenen: ${s.requested}, Araçta: ${s.inVan})`)
            .join(', ');
          return {
            success: false,
            error: `Sıcak Satış için araçta yetersiz stok: ${shortageNames}. Lütfen miktarları düzenleyin veya Soğuk Satış moduna geçin.`,
          };
        }

        // Araç stoğundan anlık düşüm yap
        await vanStockService.recordHotSaleDeduction(
          selectedCartItems,
          effectiveAssignedLocName || vanPlate
        );
      } else if (
        userRole === 'plasiyer' &&
        !isManagerActor &&
        hasNonMerkezAssignedLoc &&
        (documentType === 'receipt' || documentType === 'invoice')
      ) {
        // Plasiyer kendi araç/şube lokasyonuna bağlıysa Fiş/Fatura kesildiğinde yerel araç stoğunu da düş
        await vanStockService
          .recordHotSaleDeduction(selectedCartItems, effectiveAssignedLocName)
          .catch(() => {});
      }

      const loggedInRepCode = (
        currentUser?.salesRepCode ||
        currentUser?.code ||
        salesRep.code ||
        ''
      ).trim();
      const loggedInRepName = (
        [currentUser?.firstName, currentUser?.lastName].filter(Boolean).join(' ').trim() ||
        currentUser?.name ||
        [salesRep.firstName, salesRep.lastName].filter(Boolean).join(' ').trim() ||
        salesRep.name ||
        ''
      ).trim();

      const activeRepCode =
        userRole === 'customer'
          ? activeCust?.salesRepCode && activeCust.salesRepCode !== '0'
            ? activeCust.salesRepCode
            : ''
          : loggedInRepCode ||
            (activeCust?.salesRepCode && activeCust.salesRepCode !== '0'
              ? activeCust.salesRepCode
              : '');
      const activeRepName = userRole === 'customer' ? '' : loggedInRepName;

      const customerLoc = [activeCust?.district, activeCust?.city].filter(Boolean).join(' / ');
      const customerFullAddress = [activeCust?.address, customerLoc].filter(Boolean).join(' • ');

      const effectiveOrderSaleType: SaleMode =
        userRole === 'plasiyer' && !isManagerActor
          ? hasNonMerkezAssignedLoc
            ? 'hot'
            : saleMode
          : 'cold';
      const effectiveOrderVanPlate =
        userRole === 'plasiyer' && !isManagerActor
          ? hasNonMerkezAssignedLoc
            ? effectiveAssignedLocName
            : saleMode === 'hot'
            ? vanPlate
            : undefined
          : undefined;

      const cleanInputNotes = (notes || '')
        .replace(/^Plasiyer tarafından Sipariş tamamlandı\s*-?\s*/i, '')
        .trim();
      const effectiveOrderNotes =
        documentType === 'order' && userRole === 'plasiyer' && !isManagerActor
          ? cleanInputNotes
            ? `Plasiyer tarafından Sipariş tamamlandı - ${cleanInputNotes}`
            : 'Plasiyer tarafından Sipariş tamamlandı'
          : notes || '';

      const newOrder: Order = {
        tempId,
        documentType,
        customerId: activeCust?.id || '',
        customerCode: activeCust?.code || '',
        customerName: activeCust?.name || 'PERAKENDE SATIŞ',
        customerTaxNumber: activeCust?.taxNumber || undefined,
        customerTaxOffice: activeCust?.taxOffice || undefined,
        customerAddress: customerFullAddress || undefined,
        salesRepCode: activeRepCode,
        salesRepName: activeRepName || undefined,
        actorRole: isManagerActor ? 'manager' : 'plasiyer',
        orderDate: now.toISOString(),
        deliveryDate: deliveryDate || new Date(Date.now() + 86400000).toISOString().slice(0, 10),
        notes: effectiveOrderNotes,
        items: selectedCartItems.map(({ image: _img, ...it }) => ({
          ...it,
          saleType: effectiveOrderSaleType,
        })),
        subtotal: cartSummary.subtotal,
        totalDiscount: cartSummary.totalDiscount,
        totalVat: cartSummary.totalVat,
        grandTotal: cartSummary.grandTotal,
        campaignDiscount: cartSummary.campaignDiscountAmount,
        totalCampaignSavings: cartSummary.totalCampaignSavings,
        appliedCampaigns: cartSummary.appliedCampaigns,
        saleType: effectiveOrderSaleType,
        vanPlate: effectiveOrderVanPlate,
        vanWarehouseCode: effectiveOrderVanPlate
          ? effectiveAssignedLocName || '02 ARAÇ DEPOSU'
          : undefined,
        ...(documentType === 'invoice'
          ? {
              invoiceStatus: 'invoiced',
              invoiceNo: tempId,
              invoicedAt: now.toISOString(),
            }
          : {}),
        status: 'pending',
        createdAt: now.toISOString(),
      };

      // FİŞ OLUŞTUR veya FATURA OLUŞTUR: Sadece ERP12'ye gönder (Plasiyer yerel siparişlerine kaydetme)
      if (isDirectErpDoc) {
        const erpRes = await apiService.sendOrder(serverConfig, newOrder);
        const resolvedDocNo = erpRes.docNo || tempId;
        const completedOrder: Order = {
          ...newOrder,
          erp12DocNo: resolvedDocNo,
          ...(documentType === 'invoice' ? { invoiceNo: resolvedDocNo } : {}),
          status: 'synced',
          syncedAt: new Date().toISOString(),
        };

        const savedDocId = await db.orders.add(completedOrder);
        completedOrder.id = savedDocId;

        if (activeCust?.id) {
          const cust = await db.customers.get(activeCust.id);
          if (cust) {
            const newBal = Number(((cust.balance || 0) + cartSummary.grandTotal).toFixed(2));
            await db.customers.update(activeCust.id, { balance: newBal });
          }
        }

        if (assignedUserLoc && isOnline && !isDemoMode(serverConfig)) {
          loadStocksForLocation(assignedUserLoc, serverConfig).catch(() => {});
        }

        // Seçili ürünleri sepetten çıkar ve aktif cariyi kapatarak yeni cariye hazır hale getir
        setRawCart((prev) => prev.filter((item) => !item.isGift && item.selected === false));
        if (userRole === 'plasiyer') {
          selectCustomer(null);
        }
        soundNotification.playOrderChime();

        return {
          success: true,
          erp12DocNo: resolvedDocNo,
          savedOrder: completedOrder,
        };
      }

      // SİPARİŞ ONAYLA: 1. IndexedDB'ye kaydet
      const orderId = await db.orders.add(newOrder);

      // 2. Yalnızca seçili ürünleri sepetten çıkar ve aktif cariyi kapatarak yeni cariye hazır hale getir
      setRawCart((prev) => prev.filter((item) => !item.isGift && item.selected === false));
      if (userRole === 'plasiyer') {
        selectCustomer(null);
      }

      // 3. Eğer online isek hemen ERP12'ye gönder ve ERP12 sipariş havuzunu eşitle
      if (isOnline && !isDemoMode(serverConfig)) {
        try {
          await syncService.pushPendingOrdersToERP(serverConfig);
          await syncService.pullOrdersFromERP(serverConfig);
        } catch {
          // Arka plan kuyruğunda tekrar denenecek
        }
      }

      const freshSaved = (await db.orders.get(orderId)) || { ...newOrder, id: orderId };
      return {
        success: true,
        orderId,
        erp12DocNo: freshSaved.erp12DocNo,
        savedOrder: freshSaved,
      };
    } catch (err: any) {
      return { success: false, error: err.message || 'İşlem kaydedilirken bir hata oluştu.' };
    }
  };

  // Tahsilat Oluştur (IndexedDB + Anında Cari Bakiye Düşümü + Arka Plan ERP12 Senkronizasyonu)
  const createCollection = async (params: {
    customerId: string;
    customerCode: string;
    customerName: string;
    amount: number;
    paymentMethod: PaymentMethod;
    notes?: string;
    checkBank?: string;
    checkNo?: string;
    checkDueDate?: string;
    posCardId?: string;
    posCardName?: string;
    posBankId?: string;
    posBankName?: string;
    posLocationName?: string;
  }) => {
    try {
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      const tempId = `THS-${dateStr}-${randomSuffix}`;
      const receiptNo = `MAK-${dateStr.slice(0, 4)}-${Math.floor(1000 + Math.random() * 9000)}`;

      const activeRepCode = (
        currentUser?.salesRepCode ||
        currentUser?.code ||
        salesRep.code ||
        ''
      ).trim();
      const activeRepName = (
        [currentUser?.firstName, currentUser?.lastName].filter(Boolean).join(' ').trim() ||
        currentUser?.name ||
        [salesRep.firstName, salesRep.lastName].filter(Boolean).join(' ').trim() ||
        salesRep.name ||
        ''
      ).trim();

      const newCollection: CollectionRecord = {
        tempId,
        receiptNo,
        customerId: params.customerId,
        customerCode: params.customerCode,
        customerName: params.customerName,
        salesRepCode: activeRepCode,
        salesRepName: activeRepName,
        amount: params.amount,
        paymentMethod: params.paymentMethod,
        notes: params.notes,
        checkBank: params.checkBank,
        checkNo: params.checkNo,
        checkDueDate: params.checkDueDate,
        posCardId: params.posCardId,
        posCardName: params.posCardName,
        posBankId: params.posBankId,
        posBankName: params.posBankName,
        posLocationName: params.posLocationName,
        createdAt: now.toISOString(),
        syncStatus: 'pending',
      };

      // 1. IndexedDB'ye tahsilat kaydet
      const colId = await db.collections.add(newCollection);
      newCollection.id = colId;

      // 2. Müşteri bakiyesini yerel veritabanında anında güncelle (Alacak / Düşüm)
      const cust = await db.customers.get(params.customerId);
      if (cust) {
        const newBal = (cust.balance || 0) - params.amount;
        await db.customers.update(params.customerId, { balance: newBal });
        if (selectedCustomer && selectedCustomer.id === params.customerId) {
          setSelectedCustomer({ ...selectedCustomer, balance: newBal });
        }
      }

      // 3. Online ise hemen ERP12'ye gönder
      if (isOnline && !isDemoMode(serverConfig)) {
        syncService.pushPendingCollectionsToERP(serverConfig);
      }

      return { success: true, collection: newCollection };
    } catch (err: any) {
      return { success: false, error: err.message || 'Tahsilat kaydedilemedi.' };
    }
  };

  // Faturalaştırma & İrsaliye İşlemi (Aşama 3)
  const invoiceOrder = async (order: Order, invoiceNo?: string, notes?: string) => {
    try {
      const docNo = order.erp12DocNo || order.tempId;
      const assignedInvNo = invoiceNo || `FTR-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;

      if (serverConfig.apiUrl && serverConfig.apiUrl !== 'demo' && docNo) {
        await apiService.sendInvoiceOrder(serverConfig, docNo, assignedInvNo, notes);
      }

      // Yerel IndexedDB'deki siparişi güncelle
      if (order.id) {
        await db.orders.update(order.id, {
          invoiceStatus: 'invoiced',
          invoiceNo: assignedInvNo,
          invoicedAt: new Date().toISOString(),
        });
      }

      soundNotification.playOrderChime();

      return { success: true, invoiceNo: assignedInvNo };
    } catch (err: any) {
      return { success: false, error: err.message || 'Faturalaştırma işlemi yapılamadı.' };
    }
  };

  // Yetkili Kullanıcı Tarafından Mevcut Fiş veya Faturada Değişiklik Yapma
  const updateExistingDocument = async (
    updatedOrder: Order,
    previousGrandTotal?: number
  ): Promise<{ success: boolean; updatedOrder?: Order; error?: string }> => {
    if (!canEditDocs) {
      return {
        success: false,
        error: 'Fiş ve Fatura düzenleme yetkiniz bulunmamaktadır.',
      };
    }

    try {
      const targetDocNo = (updatedOrder.erp12DocNo || updatedOrder.tempId || '').trim();
      let finalOrder: Order = { ...updatedOrder };

      // ERP12'ye aktarılmış bir Fiş veya Fatura ise doğrudan SQL veritabanında da güncelle
      if (updatedOrder.status === 'synced' && targetDocNo && !isDemoMode(serverConfig)) {
        if (!isOnline) {
          return {
            success: false,
            error: 'ERP12 ile senkronize edilmiş fiş/faturayı düzenlemek için internet bağlantısı gereklidir.',
          };
        }
        const res = await apiService.updateOrderDocument(serverConfig, targetDocNo, updatedOrder);
        finalOrder = {
          ...updatedOrder,
          erp12DocNo: res.docNo || updatedOrder.erp12DocNo,
          subtotal: res.subtotal ?? updatedOrder.subtotal,
          totalDiscount: res.totalDiscount ?? updatedOrder.totalDiscount,
          totalVat: res.totalVat ?? updatedOrder.totalVat,
          grandTotal: res.grandTotal ?? updatedOrder.grandTotal,
          syncedAt: new Date().toISOString(),
        };
      }

      // Yerel IndexedDB kaydını güncelle
      let targetLocalId = finalOrder.id;
      if (!targetLocalId) {
        const allLocal = await db.orders.toArray();
        const found = allLocal.find(
          (o) =>
            (finalOrder.erp12DocNo && o.erp12DocNo === finalOrder.erp12DocNo) ||
            o.tempId === finalOrder.tempId
        );
        targetLocalId = found?.id;
      }

      if (targetLocalId) {
        await db.orders.update(targetLocalId, {
          customerId: finalOrder.customerId,
          customerCode: finalOrder.customerCode,
          customerName: finalOrder.customerName,
          customerTaxOffice: finalOrder.customerTaxOffice,
          customerTaxNumber: finalOrder.customerTaxNumber,
          customerAddress: finalOrder.customerAddress,
          items: finalOrder.items,
          subtotal: finalOrder.subtotal,
          totalDiscount: finalOrder.totalDiscount,
          totalVat: finalOrder.totalVat,
          grandTotal: finalOrder.grandTotal,
          notes: finalOrder.notes,
          syncedAt: finalOrder.syncedAt,
        });
        finalOrder.id = targetLocalId;
      }

      // Cari bakiyeyi fark kadar yerel olarak da güncelle
      if (typeof previousGrandTotal === 'number') {
        const delta = Number((finalOrder.grandTotal - previousGrandTotal).toFixed(2));
        if (Math.abs(delta) > 0.009) {
          const cust =
            (await db.customers.where('id').equals(finalOrder.customerId).first()) ||
            (await db.customers.where('code').equals(finalOrder.customerCode).first());
          if (cust) {
            const nextBal = Number(((cust.balance || 0) + delta).toFixed(2));
            await db.customers.update(cust.id, { balance: nextBal });
          }
        }
      }

      soundNotification.playOrderChime();
      return { success: true, updatedOrder: finalOrder };
    } catch (err: any) {
      return {
        success: false,
        error: err.message || 'Fiş veya fatura güncellenirken hata oluştu.',
      };
    }
  };

  // İade Fişi Oluştur (Aşama 6 - C: IndexedDB + Cari Bakiye Azaltımı + Arka Plan ERP12 Senkronizasyonu)
  const createReturn = async (params: {
    customerId: string;
    customerCode: string;
    customerName: string;
    items: ReturnItem[];
    subtotal: number;
    totalVat: number;
    grandTotal: number;
    notes?: string;
  }) => {
    try {
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      const tempId = `IAD-${dateStr}-${randomSuffix}`;
      const receiptNo = `İAD-${dateStr.slice(0, 4)}-${Math.floor(1000 + Math.random() * 9000)}`;

      const activeReturnRepCode = (
        currentUser?.salesRepCode ||
        currentUser?.code ||
        salesRep.code ||
        ''
      ).trim();
      const activeReturnRepName = (
        [currentUser?.firstName, currentUser?.lastName].filter(Boolean).join(' ').trim() ||
        currentUser?.name ||
        [salesRep.firstName, salesRep.lastName].filter(Boolean).join(' ').trim() ||
        salesRep.name ||
        ''
      ).trim();

      const newReturn: ReturnRecord = {
        tempId,
        receiptNo,
        customerId: params.customerId,
        customerCode: params.customerCode,
        customerName: params.customerName,
        salesRepCode: activeReturnRepCode,
        salesRepName: activeReturnRepName,
        items: params.items,
        subtotal: params.subtotal,
        totalVat: params.totalVat,
        grandTotal: params.grandTotal,
        notes: params.notes || '',
        createdAt: now.toISOString(),
        syncStatus: 'pending',
      };

      // 1. IndexedDB'ye ekle
      const returnId = await db.returns.add(newReturn);
      newReturn.id = returnId;

      // 1.b. Eğer plasiyer iade alıyorsa araca stok ekle
      if (userRole === 'plasiyer') {
        await vanStockService.recordReturnToVan(params.items, vanPlate);
      }

      // 2. Müşteri cari bakiyesinden iade bedelini düş (Müşterinin borcu azalır / alacağı artar)
      const cust = await db.customers.where('id').equals(params.customerId).first() ||
                   await db.customers.where('code').equals(params.customerCode).first();
      if (cust) {
        const newBalance = (cust.balance || 0) - params.grandTotal;
        await db.customers.update(cust.id, { balance: newBalance });
        if (selectedCustomer && selectedCustomer.id === cust.id) {
          setSelectedCustomer({ ...selectedCustomer, balance: newBalance });
        }
      }

      // 3. Online ve otomatik senkronizasyon açıksa hemen ERP'ye ilet
      if (isOnline && autoSyncEnabled && !isDemoMode(serverConfig)) {
        syncService.pushPendingReturnsToERP(serverConfig);
      }

      soundNotification.playOrderChime();
      return { success: true, returnRecord: newReturn };
    } catch (err: any) {
      return { success: false, error: err.message || 'İade fişi kaydedilemedi.' };
    }
  };

  // Senkronizasyon & Canlı Değişiklik Güncelleme Tetikle (Paralel ve Hızlı)
  const triggerSync = async (overrideConfig?: ServerConfig): Promise<SyncResult> => {
    setIsSyncing(true);
    try {
      const activeCfg = overrideConfig || serverConfig;

      // 1. Plasiyer yetki eşitlemesini ve Lokasyon güncellemesini ana veri çekimiyle PARALEL çalıştır (bekleme süresini 5 kat azaltır)
      const syncAccountsTask = (async () => {
        if (!currentUser || currentUser.role !== 'plasiyer') return;
        try {
          const targetCompany = (currentUser.companyCode || activeCfg.companyCode || '')
            .trim()
            .toUpperCase();
          if (!targetCompany) return;
          const syncedAccounts = await plasiyerAuthService.syncAccountsFromSql(activeCfg);
          const activeRepCode = (currentUser.salesRepCode || currentUser.code || '')
            .trim()
            .toUpperCase();
          const matchedAcc = syncedAccounts.find(
            (a) =>
              a.companyCode.toUpperCase() === targetCompany &&
              a.repCode.toUpperCase() === activeRepCode
          );
          if (matchedAcc) {
            const fullName =
              [matchedAcc.firstName, matchedAcc.lastName].filter(Boolean).join(' ').trim() ||
              currentUser.name;
            const updatedUser: AuthUser = {
              ...currentUser,
              name: fullName,
              firstName: matchedAcc.firstName || currentUser.firstName,
              lastName: matchedAcc.lastName || currentUser.lastName,
              accountRole: matchedAcc.accountRole === 'manager' ? 'manager' : 'plasiyer',
              locationName: matchedAcc.locationName ?? currentUser.locationName,
              viewAllRoutes: Boolean(matchedAcc.viewAllRoutes),
              allowedRouteRegions: matchedAcc.allowedRouteRegions,
              erpAssignedRegions: matchedAcc.erpAssignedRegions,
              viewAllStocks: Boolean(matchedAcc.viewAllStocks),
              allowedStockGroups: matchedAcc.allowedStockGroups,
              erpAssignedStockGroups: matchedAcc.erpAssignedStockGroups,
              erpForbiddenStockGroups: matchedAcc.erpForbiddenStockGroups,
              canEditDocs:
                matchedAcc.accountRole === 'manager'
                  ? matchedAcc.canEditDocs ?? true
                  : Boolean(matchedAcc.canEditDocs),
              canSellOutOfStock:
                matchedAcc.accountRole === 'manager'
                  ? matchedAcc.canSellOutOfStock ?? true
                  : Boolean(matchedAcc.canSellOutOfStock),
            };
            setCurrentUser(updatedUser);
            localStorage.setItem('plasiyer_auth_user', JSON.stringify(updatedUser));
          }
        } catch {
          // Çevrimdışıysa mevcut yerel yetkilerle devam et
        }
      })();

      // 2. ERP12 SQL veritabanından güncel Cariler, Stoklar, Kategoriler, Fiyatlar ve Bakiyeleri paralel çek
      const [res] = await Promise.all([
        syncService.fullSync(activeCfg, salesRep.code),
        syncAccountsTask,
      ]);

      // Lokasyon listesini arka planda sessizce tazele (Güncelle butonunu bekletme)
      refreshLocations().catch(() => {});
      if (res.companyInfo) {
        persistIssuerInfo(activeCfg, res.companyInfo);
      }
      if (selectedCustomer?.id) {
        const refreshedCust = await db.customers.get(selectedCustomer.id);
        if (refreshedCust) {
          setSelectedCustomer(refreshedCust);
        }
      }
      const now = new Date();
      if (res.success) {
        setLastSyncTime(now);
        localStorage.setItem('plasiyer_last_sync_time', now.toISOString());
      }

      // 3. Uygulama sürüm kontrolü (/version.json): Sunucuda yeni arayüz derlemesi varsa Güncelle butonuna basıldığında ekranı da yeni sürüme geçir
      if (typeof window !== 'undefined' && navigator.onLine) {
        try {
          if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistration) {
            const reg = await navigator.serviceWorker.getRegistration();
            await reg?.update().catch(() => {});
          }
          const verRes = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
          if (verRes.ok) {
            const verData = await verRes.json().catch(() => null);
            const remoteVer = String(verData?.version || '').trim();
            const localVer =
              typeof __APP_BUILD_VERSION__ !== 'undefined'
                ? String(__APP_BUILD_VERSION__).trim()
                : '';
            if (remoteVer && localVer && remoteVer !== localVer) {
              sessionStorage.setItem('plasiyer_reloaded_ver', remoteVer);
              setTimeout(() => {
                window.location.reload();
              }, 250);
            }
          }
        } catch {
          // Ağ kesintisinde açık ekranı koru
        }
      }

      return res;
    } finally {
      setIsSyncing(false);
    }
  };

  // AŞAMA 10: Plasiyer Kotası ve Dinamik Prim
  const [isPerformanceModalOpen, setIsPerformanceModalOpen] = useState(false);
  const [quotaTarget, setQuotaTarget] = useState<PlasiyerQuotaTarget>(() => {
    const saved = localStorage.getItem('plasiyer_quota_target');
    return saved ? JSON.parse(saved) : DEFAULT_QUOTA_TARGET;
  });

  const openPerformanceModal = () => setIsPerformanceModalOpen(true);
  const closePerformanceModal = () => setIsPerformanceModalOpen(false);

  const updateQuotaTarget = (newTarget: Partial<PlasiyerQuotaTarget>) => {
    setQuotaTarget((prev) => {
      const updated = { ...prev, ...newTarget };
      localStorage.setItem('plasiyer_quota_target', JSON.stringify(updated));
      return updated;
    });
  };

  const allOrdersForPerf = useLiveQuery(() => db.orders.toArray(), []) || [];
  const allCollectionsForPerf = useLiveQuery(() => db.collections.toArray(), []) || [];
  const allVisitsForPerf = useLiveQuery(() => db.visits.toArray(), []) || [];

  const performanceSummary = useMemo(() => {
    return calculatePerformanceSummary(allOrdersForPerf, allCollectionsForPerf, allVisitsForPerf, quotaTarget);
  }, [allOrdersForPerf, allCollectionsForPerf, allVisitsForPerf, quotaTarget]);

  // Kurumsal Teklif: Önce Ürünler Ekranından Seçim -> Devam Et -> Teklif Detayları & PDF
  const [isQuoteSelectMode, setIsQuoteSelectMode] = useState(false);
  const [quoteTargetCustomer, setQuoteTargetCustomer] = useState<Customer | null>(null);
  const [isQuoteModalOpen, setIsQuoteModalOpen] = useState(false);
  const [editingQuoteRecord, setEditingQuoteRecord] = useState<QuoteRecord | null>(null);
  const [quoteModalInitialTab, setQuoteModalInitialTab] = useState<'editor' | 'saved'>('editor');
  const [quoteFromCartActive, setQuoteFromCartActive] = useState(false);
  const [quoteCustomPrices, setQuoteCustomPrices] = useState<Record<string, QuotePriceOverride>>({});

  const setQuoteProductCustomPrice = (
    productId: string,
    unitPriceInclVat: number,
    discountPercent = 0
  ) => {
    const safePrice = Math.max(0, Number((Number(unitPriceInclVat) || 0).toFixed(2)));
    const safeDisc = Math.max(0, Math.min(99.99, Number((Number(discountPercent) || 0).toFixed(2))));
    setQuoteCustomPrices((prev) => ({
      ...prev,
      [productId]: {
        unitPriceInclVat: safePrice,
        discountPercent: safeDisc,
      },
    }));
  };

  const clearQuoteProductCustomPrice = (productId: string) => {
    setQuoteCustomPrices((prev) => {
      if (!(productId in prev)) return prev;
      const next = { ...prev };
      delete next[productId];
      return next;
    });
  };

  const startQuoteProductSelection = (customer?: Customer | null) => {
    if (customer) {
      selectCustomer(customer);
      setQuoteTargetCustomer(customer);
    } else {
      setQuoteTargetCustomer(selectedCustomer || null);
    }
    setEditingQuoteRecord(null);
    setQuoteModalInitialTab('editor');
    setIsQuoteModalOpen(false);
    setIsQuoteSelectMode(true);
    setActiveTab('catalog');
  };

  const cancelQuoteProductSelection = () => {
    setIsQuoteSelectMode(false);
    setQuoteFromCartActive(false);
    setQuoteCustomPrices({});
  };

  const openQuoteCompletionModal = (customer?: Customer | null) => {
    const resolvedCust =
      customer !== undefined ? customer : quoteTargetCustomer || selectedCustomer || null;
    if (resolvedCust) {
      setQuoteTargetCustomer(resolvedCust);
    }
    setEditingQuoteRecord(null);
    setQuoteModalInitialTab('editor');
    setQuoteFromCartActive(true);
    setIsQuoteModalOpen(true);
  };

  const openSavedQuotesModal = (customer?: Customer | null) => {
    setQuoteTargetCustomer(customer !== undefined ? customer : quoteTargetCustomer || null);
    setEditingQuoteRecord(null);
    setQuoteModalInitialTab('saved');
    setQuoteFromCartActive(false);
    setIsQuoteModalOpen(true);
  };

  const openEditQuoteModal = (quote: QuoteRecord) => {
    setEditingQuoteRecord(quote);
    setQuoteModalInitialTab('editor');
    setQuoteFromCartActive(false);
    setIsQuoteModalOpen(true);
  };

  const closeQuoteModal = (returnToCatalog = false) => {
    setIsQuoteModalOpen(false);
    if (returnToCatalog) {
      setIsQuoteSelectMode(true);
      setActiveTab('catalog');
    } else {
      setEditingQuoteRecord(null);
    }
  };

  const completeQuoteFromCart = () => {
    // Teklife aktarılmış seçili sepet ürünlerini ve geçici teklif özel fiyatlarını temizle
    setRawCart((prev) => prev.filter((item) => item.selected === false));
    setQuoteCustomPrices({});
    setIsQuoteSelectMode(false);
    setQuoteFromCartActive(false);
  };

  return (
    <AppContext.Provider
      value={{
        isOnline,
        theme,
        toggleTheme,
        isAuthenticated,
        currentUser,
        isCompanyManager,
        canEditDocs,
        canSellOutOfStock,
        canEditPrices,
        login,
        logout,
        userRole,
        currentCustomerUser,
        switchUserRole,
        salesRep,
        setSalesRep,
        serverConfig,
        companyIssuer,
        updateServerConfig,
        selectedCustomer,
        selectCustomer,
        isCustomerSelectModalOpen,
        openCustomerSelectModal,
        closeCustomerSelectModal,
        customerSelectReturnTab,
        clearCustomerSelectReturnTab,
        calculateCustomerPrice,
        customerAgreements,
        activeCustomerAgreements,
        cartAgreedItemsCount,
        hasApplicableAgreementInCart,
        isAgreementPricingEnabled,
        toggleAgreementPricing,
        cart,
        cartSummary,
        addToCart,
        updateCartItemQuantity,
        updateCartItemDiscount,
        updateCartItemVatRate,
        updateCartItemPrice,
        resetCartItemPrice,
        updateCartItemNetTotal,
        updateCartItemGrandTotal,
        toggleCartItemSelected,
        setAllCartItemsSelected,
        removeFromCart,
        clearCart,
        submitCurrentOrder,
        activeTab,
        setActiveTab,
        selectedCategory,
        setSelectedCategory,
        selectedSubCategory,
        setSelectedSubCategory,
        erpPosCards,
        refreshBankPosCards,
        createCollection,
        pendingCollectionsCount,
        isCollectionModalOpen,
        collectionTargetCustomer,
        openCollectionModal,
        closeCollectionModal,
        isQuoteSelectMode,
        quoteTargetCustomer,
        isQuoteModalOpen,
        editingQuoteRecord,
        quoteModalInitialTab,
        quoteFromCartActive,
        quoteCustomPrices,
        setQuoteProductCustomPrice,
        clearQuoteProductCustomPrice,
        startQuoteProductSelection,
        cancelQuoteProductSelection,
        openQuoteCompletionModal,
        openSavedQuotesModal,
        openEditQuoteModal,
        closeQuoteModal,
        completeQuoteFromCart,
        createReturn,
        pendingReturnsCount,
        isReturnModalOpen,
        returnTargetCustomer,
        openReturnModal,
        closeReturnModal,
        isDailyReportModalOpen,
        openDailyReportModal,
        closeDailyReportModal,
        lastSyncTime,
        autoSyncEnabled,
        toggleAutoSync,
        activePrintSlip,
        openPrintSlip,
        closePrintSlip,
        notifications,
        unreadNotificationsCount,
        activeToastNotification,
        markNotificationAsRead,
        markAllNotificationsAsRead,
        dismissToastNotification,
        requestNotificationPermission,
        invoiceOrder,
        updateExistingDocument,
        pendingOrdersCount,
        isSyncing,
        triggerSync,
        campaigns: activeCampaigns,
        activeCampaigns,
        isCampaignsModalOpen,
        openCampaignsModal,
        closeCampaignsModal,
        // AŞAMA 8: Sıcak Satış & Çok Şubeli Lokasyon Yönetimi
        saleMode,
        setSaleMode,
        toggleSaleMode,
        vanPlate,
        setVanPlate,
        erpLocations,
        activeLocation,
        isLoadingLocationStocks,
        refreshLocations,
        addErpLocation,
        vanStocks,
        vanLoadings,
        vanAudits,
        loadVanStock,
        auditVanStock,
        getVanStockByCode,
        // AŞAMA 10: Plasiyer Kotası & Prim
        isPerformanceModalOpen,
        openPerformanceModal,
        closePerformanceModal,
        quotaTarget,
        updateQuotaTarget,
        performanceSummary,
        // PWA & Android Ana Ekrana Ekleme
        isPwaInstalled,
        canInstallPwa,
        isPwaModalOpen,
        openPwaModal,
        closePwaModal,
        promptPwaInstall,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
