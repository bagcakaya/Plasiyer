import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { registerSW } from 'virtual:pwa-register'

declare const __APP_BUILD_VERSION__: string;

let refreshing = false;

async function checkLiveServerVersion() {
  if (typeof window === 'undefined' || !navigator.onLine || refreshing) return;
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistration) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.update().catch(() => {});
      }
    }

    const verRes = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (verRes.ok) {
      const verData = await verRes.json().catch(() => null);
      const remoteVer = String(verData?.version || '').trim();
      const localVer =
        typeof __APP_BUILD_VERSION__ !== 'undefined' ? String(__APP_BUILD_VERSION__).trim() : '';
      if (remoteVer && localVer && remoteVer !== localVer) {
        const lastReloadedVer = sessionStorage.getItem('plasiyer_reloaded_ver');
        if (lastReloadedVer !== remoteVer) {
          sessionStorage.setItem('plasiyer_reloaded_ver', remoteVer);
          refreshing = true;
          window.location.reload();
        }
      }
    }
  } catch {
    // Çevrimdışı veya mobil ağ geçişinde sessizce devam et; açık ekranı asla kapatma
  }
}

if (typeof window !== 'undefined') {
  document.title = 'PlusIQ Plasiyer Sistemi';
  const appNameMeta = document.querySelector('meta[name="application-name"]');
  if (appNameMeta) appNameMeta.setAttribute('content', 'PlusIQ Plasiyer Sistemi');
  const appleTitleMeta = document.querySelector('meta[name="apple-mobile-web-app-title"]');
  if (appleTitleMeta) appleTitleMeta.setAttribute('content', 'PlusIQ Plasiyer Sistemi');
  const iconLink = document.querySelector('link[rel="icon"]') as HTMLLinkElement | null;
  if (iconLink) iconLink.href = '/favicon-v5.png';

  // Dağıtım sonrası eski chunk hash hatası oluşursa yalnızca çevrimiçiyken sayfayı yenile
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    if (!refreshing && navigator.onLine) {
      refreshing = true;
      window.location.reload();
    }
  });

  // Mobil PWA açılışında ve sekme öne geldiğinde arka planda sessiz SW güncelleme kontrolü yap (açık sayfayı sıfırlama)
  checkLiveServerVersion();
  window.addEventListener('focus', () => {
    checkLiveServerVersion();
  });
}

// Auto-register service worker for PWA offline & Android WebAPK support (skip on localhost so local server is always live)
const isLocalhostHost =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

if (isLocalhostHost && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((regs) => {
    regs.forEach((r) => r.unregister());
  }).catch(() => {});
}

const updateSW = !isLocalhostHost
  ? registerSW({
      immediate: true,
      onNeedRefresh() {
        console.log('🔄 Yeni sürüm algılandı, güncelleniyor...');
        updateSW(true);
      },
      onRegistered(registration) {
        if (registration) {
          // Açılışta beklemeden anında SW güncellemesini denetle
          registration.update().catch(() => {});

          // 60 saniyede bir ve uygulama öne geldiğinde yeni sürüm kontrolü yap
          setInterval(() => {
            registration?.update().catch(() => {});
            checkLiveServerVersion();
          }, 60000);

          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              registration?.update().catch(() => {});
              checkLiveServerVersion();
            }
          });
        }
      },
    })
  : () => Promise.resolve();

// Mobil sanal klavye açıldığında input veya textarea'nın klavye altında kalmasını önleme
if (typeof window !== 'undefined') {
  window.addEventListener(
    'focusin',
    (e) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) &&
        target.getAttribute('type') !== 'checkbox' &&
        target.getAttribute('type') !== 'radio' &&
        target.getAttribute('type') !== 'button' &&
        target.getAttribute('type') !== 'submit' &&
        target.getAttribute('data-no-autoscroll') !== 'true'
      ) {
        // Klavyenin açılma animasyonunu bekleyip hedef alanı görünür alanın merkezine kaydır
        setTimeout(() => {
          try {
            target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
          } catch {
            target.scrollIntoView(false);
          }
        }, 150);

        setTimeout(() => {
          try {
            target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
          } catch {
            target.scrollIntoView(false);
          }
        }, 350);
      }
    },
    { passive: true }
  );
}

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__PLASIYER_BOOTED__ = true;
  try {
    sessionStorage.removeItem('plasiyer_sw_healed');
    // URL'de geçici kurtarma parametresi (?v=...) varsa geçmişi kirletmeden temizle
    if (window.location.search.includes('v=')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('v');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
  } catch {
    // ignore storage errors
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
