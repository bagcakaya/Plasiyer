import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { transform as lightningTransform, Features } from 'lightningcss'

const buildVersion = Date.now().toString()

/**
 * Endüstriyel El Terminalleri (Android 8/9/10/11 — Chrome 74..98 WebView) Uyumluluk Dönüştürücüsü:
 * 1) Tailwind v4 '@layer' bloklarını kaskad sırasını koruyarak düz CSS'e açar (Chrome < 99 uyumu).
 * 2) '@layer properties' içindeki '--tw-*' başlangıç değişkenlerini koşulsuz etkinleştirir (Chrome < 85 uyumu).
 * 3) Tek argümanlı ':where(...)' seçicilerini (space-y, divide-y vb.) standart seçiciye açar (Chrome < 88 uyumu).
 * 4) LightningCSS ile tüm 'oklch()' renkleri standart #hex / rgb() formatına ve mantıksal özellikleri
 *    (inset, margin-inline, padding-inline, media range) standart CSS'e çevirir (Chrome < 111 uyumu).
 * 5) 'dvh' birimleri önüne 'vh' yedeği ve '@supports not (translate: 0)' bloğu ekler; modern cihazlar %100 aynı kalır.
 */
function unwrapBalancedBlock(input: string, openBraceIdx: number): { inner: string; endIdx: number } {
  let depth = 1
  let i = openBraceIdx + 1
  const len = input.length

  while (i < len && depth > 0) {
    const ch = input[i]
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      while (i < len) {
        if (input[i] === '\\') {
          i += 2
          continue
        }
        if (input[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '/' && input[i + 1] === '*') {
      i += 2
      while (i < len && !(input[i] === '*' && input[i + 1] === '/')) {
        i++
      }
      i += 2
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') depth--
    i++
  }

  return {
    inner: input.slice(openBraceIdx + 1, Math.max(openBraceIdx + 1, i - 1)),
    endIdx: i,
  }
}

function unwrapCssLayersForLegacyWebView(css: string): string {
  let out = ''
  let i = 0
  const len = css.length

  while (i < len) {
    const ch = css[i]

    if (ch === '"' || ch === "'") {
      const quote = ch
      const start = i
      i++
      while (i < len) {
        if (css[i] === '\\') {
          i += 2
          continue
        }
        if (css[i] === quote) {
          i++
          break
        }
        i++
      }
      out += css.slice(start, i)
      continue
    }

    if (ch === '/' && css[i + 1] === '*') {
      const start = i
      i += 2
      while (i < len && !(css[i] === '*' && css[i + 1] === '/')) {
        i++
      }
      i += 2
      out += css.slice(start, i)
      continue
    }

    if (ch === '@' && css.slice(i, i + 6) === '@layer' && /[\s{;]/.test(css[i + 6] || '')) {
      let cursor = i + 6
      while (cursor < len && css[cursor] !== '{' && css[cursor] !== ';') {
        cursor++
      }
      const layerName = css.slice(i + 6, cursor).trim()
      if (css[cursor] === ';') {
        i = cursor + 1
        continue
      }
      if (css[cursor] === '{') {
        const { inner, endIdx } = unwrapBalancedBlock(css, cursor)
        let processedInner = unwrapCssLayersForLegacyWebView(inner)

        // '@layer properties' içindeki '--tw-*' başlangıç değerlerini Chrome < 85 için koşulsuz aç
        if (layerName === 'properties') {
          const trimmed = processedInner.trim()
          if (trimmed.startsWith('@supports')) {
            const supBrace = trimmed.indexOf('{')
            if (supBrace !== -1) {
              const supUnwrapped = unwrapBalancedBlock(trimmed, supBrace)
              if (supUnwrapped.inner.includes('--tw-border-style')) {
                processedInner = supUnwrapped.inner
              }
            }
          }
        }

        out += processedInner + '\n'
        i = endIdx
        continue
      }
    }

    out += ch
    i++
  }

  return out
}

function unwrapSimpleWhereSelectors(css: string): string {
  // :where(.space-y-X>:not(:last-child)) ve :where(.divide-X>:not(:last-child)) gibi tek argümanlı :where() ifadelerini açar
  let result = ''
  let i = 0
  const len = css.length

  while (i < len) {
    if (css[i] === ':' && css.slice(i, i + 7) === ':where(') {
      let depth = 1
      let j = i + 7
      let hasTopLevelComma = false
      while (j < len && depth > 0) {
        if (css[j] === '(') depth++
        else if (css[j] === ')') depth--
        else if (css[j] === ',' && depth === 1) hasTopLevelComma = true
        j++
      }
      const inner = css.slice(i + 7, j - 1)
      if (!hasTopLevelComma) {
        result += inner
        i = j
        continue
      }
    }
    result += css[i]
    i++
  }

  return result
}

function legacyHandheldCompatPlugin() {
  return {
    name: 'legacy-handheld-webview-compat',
    enforce: 'post' as const,
    generateBundle(_options: unknown, bundle: Record<string, any>) {
      for (const fileName of Object.keys(bundle)) {
        const chunk = bundle[fileName]
        if (chunk?.type === 'asset' && fileName.endsWith('.css') && typeof chunk.source === 'string') {
          let css = unwrapCssLayersForLegacyWebView(chunk.source)
          css = unwrapSimpleWhereSelectors(css)

          const { code } = lightningTransform({
            filename: fileName,
            code: Buffer.from(css, 'utf8'),
            minify: true,
            include: Features.LogicalProperties,
            targets: {
              chrome: 74 << 16,
              android: 74 << 16,
              safari: 13 << 16,
              ios_saf: 13 << 16,
            },
          })

          let finalCss = Buffer.from(code).toString('utf8')

          // dvh birimleri önüne vh yedeği ekle (modern cihazlar dvh kullanmaya devam eder, eski el terminali vh kullanır)
          finalCss = finalCss.replace(
            /(min-height|max-height|height):(\d+(?:\.\d+)?)dvh\b/g,
            '$1:$2vh;$1:$2dvh'
          )

          // Bağımsız translate/scale/rotate desteklemeyen Chrome < 104 el terminalleri için izole transform yedeği
          finalCss +=
            '@supports not (translate:0){[class*="translate-"],[class*="scale-"],[class*="rotate-"]{-webkit-transform:translate(var(--tw-translate-x,0),var(--tw-translate-y,0)) scaleX(var(--tw-scale-x,1)) scaleY(var(--tw-scale-y,1));transform:translate(var(--tw-translate-x,0),var(--tw-translate-y,0)) scaleX(var(--tw-scale-x,1)) scaleY(var(--tw-scale-y,1))}}'

          chunk.source = finalCss
        }
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  define: {
    __APP_BUILD_VERSION__: JSON.stringify(buildVersion),
  },
  build: {
    target: ['es2018', 'chrome74', 'safari13'],
    cssTarget: ['chrome74', 'safari13'],
  },
  plugins: [
    react(),
    tailwindcss(),
    legacyHandheldCompatPlugin(),
    {
      name: 'version-stamp',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify({
            version: buildVersion,
            builtAt: new Date().toISOString(),
          }),
        })
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: null,
      includeAssets: [
        'favicon.ico',
        'favicon-v5.png',
        'apple-touch-icon-v5.png',
        'pwa-192x192-v5.png',
        'pwa-512x512-v5.png',
        'maskable-icon-512x512-v5.png',
        'plusiq-logo.png',
        'plusiq-plasiyer.ico'
      ],
      manifest: {
        id: '/',
        start_url: '/',
        scope: '/',
        name: 'PlusIQ Plasiyer Sistemi',
        short_name: 'PlusIQ Plasiyer',
        description: 'PlusIQ Plasiyer Sistemi — Entegre Mobil Saha Satış ve B2B Portalı',
        theme_color: '#081d3a',
        background_color: '#081d3a',
        display: 'standalone',
        orientation: 'portrait',
        categories: ['business', 'productivity', 'finance'],
        icons: [
          {
            src: '/pwa-192x192-v5.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/pwa-512x512-v5.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/maskable-icon-512x512-v5.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,ico,png,jpg,jpeg,webp,svg,webmanifest}'],
        globIgnores: ['**/yenile.html', '**/pdf-paylas.html', '**/version.json', '**/vendor/**'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/uploads\//, /^\/vendor\//, /^\/yenile\.html/, /^\/pdf-paylas\.html/],
      }
    })
  ],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
})
