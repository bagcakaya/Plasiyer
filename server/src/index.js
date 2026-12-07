import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import dotenv from 'dotenv';
import { get as getBlob, put as putBlob } from '@vercel/blob';
import { erpQueries } from './erpQueries.js';
import {
  testConnection,
  testDirectSqlConnection,
  executeJsonQuery,
  executeNonQuery,
  sqlContext,
  decodeSqlConfigToken,
  protectSqlConfigForClient,
  resolveIncomingSqlConfig,
} from './db.js';
import { imageService } from './imageService.js';
import { thermalPrintService } from './thermalPrintService.js';
import {
  cloudRegistry,
  verifyAdminAuthHeader,
  verifyFirmOrAdminAuth,
  issueSessionToken,
  verifySessionToken,
} from './cloudRegistry.js';
import { sqlCloudMirror } from './sqlCloudMirror.js';
import { sqlCloudRelay, verifyRelayRequest } from './sqlCloudRelay.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });
if (!process.env.BLOB_READ_WRITE_TOKEN) {
  dotenv.config({ path: path.resolve(__dirname, '../../.env.local') });
}

const app = express();
const PORT = process.env.PORT || 4000;

app.use(compression());
app.use(cors());

// Chrome Private Network Access (PNA), CORS & HTTP Güvenlik Başlıkları
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Brute-Force (Kaba Kuvvet) Giriş & SQL Test Hız Sınırlayıcı (5 dakikada maks 15 başarısız deneme)
const authRateLimitMap = new Map();
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_FAILURES = 15;

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function getRateLimitKey(req, suffix = '') {
  return `${getClientIp(req)}::${String(suffix || '').trim().toUpperCase()}`;
}

function isRateLimited(req, suffix = '') {
  const key = getRateLimitKey(req, suffix);
  const entry = authRateLimitMap.get(key);
  if (!entry) return false;
  if (Date.now() - entry.firstAt > AUTH_WINDOW_MS) {
    authRateLimitMap.delete(key);
    return false;
  }
  return entry.count >= AUTH_MAX_FAILURES;
}

function recordAuthFailure(req, suffix = '') {
  const key = getRateLimitKey(req, suffix);
  const now = Date.now();
  const entry = authRateLimitMap.get(key);
  if (!entry || now - entry.firstAt > AUTH_WINDOW_MS) {
    authRateLimitMap.set(key, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
}

function clearAuthFailures(req, suffix = '') {
  authRateLimitMap.delete(getRateLimitKey(req, suffix));
}

// SSRF Koruması: Yetkisiz/Dış İsteklerin Özel/İç Ağ IP Aralıklarını (192.168.x, 127.x, 10.x) Taramasını Engelle
function isBlockedCloudSsrfHost(rawHost, req = null) {
  // Süper Admin (POLATLAR) kendi yerel sunucusunda iç ağ SQL IP'si tanımlayabilir
  if (!process.env.VERCEL && req && verifyAdminAuthHeader(req)) {
    return false;
  }
  const host = String(rawHost || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[:/,\\]/)[0];
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [, a, b] = ipv4.map(Number);
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31)
    ) {
      return true;
    }
  }
  return false;
}

async function resolveRequestActor(req, fallbackCompanyCode = '') {
  const cCode = String(fallbackCompanyCode || sqlContext.getStore()?.companyCode || '')
    .trim()
    .toUpperCase();
  let repCode = '';
  let accountRole = '';

  const rawPlasiyerHeader = req.headers['x-plasiyer-auth'];
  if (typeof rawPlasiyerHeader === 'string' && rawPlasiyerHeader.trim()) {
    try {
      const decoded = Buffer.from(rawPlasiyerHeader.trim(), 'base64').toString('utf8');
      const parts = decoded.split(':');
      if (parts.length >= 2) {
        repCode = String(parts[1] || '').trim();
      }
    } catch {
      // ignore
    }
  }

  if (!repCode) {
    const tokenHeader =
      req.headers['x-auth-token'] ||
      (typeof req.headers.authorization === 'string' &&
      req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '');
    const verified = tokenHeader ? verifySessionToken(String(tokenHeader)) : null;
    if (verified?.repCode) {
      repCode = String(verified.repCode).trim();
      accountRole = String(verified.accountRole || '').trim();
    }
  }

  let fullName = '';
  if (repCode) {
    try {
      const reg = await cloudRegistry.getFullRegistry();
      const matched = (reg?.accounts || []).find(
        (a) =>
          String(a.repCode || '').trim().toUpperCase() === repCode.toUpperCase() &&
          (!cCode || String(a.companyCode || '').trim().toUpperCase() === cCode)
      );
      if (matched) {
        fullName = [matched.firstName, matched.lastName]
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .join(' ');
        if (!accountRole && matched.accountRole) {
          accountRole = matched.accountRole;
        }
      }
    } catch {
      // ignore
    }
  }

  return { repCode, fullName, accountRole };
}

function isPlaceholderRepValue(val = '') {
  const up = String(val || '').trim().toLocaleUpperCase('tr-TR');
  return (
    !up ||
    up === '0' ||
    up === 'YONETICI' ||
    up === 'YÖNETİCİ' ||
    up === 'FIRMA YETKILISI' ||
    up === 'FİRMA YETKİLİSİ'
  );
}

// Yazma ve okuma uç noktaları için kriptografik oturum / SQL bağlamı doğrulayıcı (Hem Vercel hem Dış Statik IP Server için zorunlu)
async function hasValidWriteAuthorization(req) {
  if (verifyAdminAuthHeader(req)) return true;
  const tokenHeader =
    req.headers['x-auth-token'] ||
    (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '');
  if (tokenHeader && verifySessionToken(String(tokenHeader))) return true;

  const activeSql = sqlContext.getStore();
  // Sunucu tarafından AES-256-GCM ile imzalanmış geçerli bir 'enc:...' token'ı istemciden geldiyse ve çözüldüyse doğrulanmıştır
  if (
    activeSql &&
    activeSql._verifiedToken &&
    !activeSql._autoHealedFromRegistry &&
    activeSql.sqlHost &&
    activeSql.sqlPassword
  ) {
    return true;
  }

  // X-Plasiyer-Auth başlığı varsa gerçekten kayıtlı kullanıcı mı kontrol et
  if (req.headers['x-plasiyer-auth']) {
    const firmAuth = await verifyFirmOrAdminAuth(req);
    if (firmAuth.authorized) return true;
  }

  // Geriye dönük uyumluluk: İstemciden doğrudan açık metin X-SQL-Config geldiyse (otomatik doldurulmamışsa) kayıtlı bir firmaya ait olup olmadığını doğrula
  if (
    activeSql &&
    !activeSql._autoHealedFromRegistry &&
    activeSql.sqlHost &&
    activeSql.sqlPassword
  ) {
    try {
      const reg = await cloudRegistry.getFullRegistry();
      const matched = (reg?.profiles || []).some(
        (p) =>
          String(p.sqlHost || '').trim().toLowerCase() ===
            String(activeSql.sqlHost || '').trim().toLowerCase() &&
          String(p.sqlPassword || '') === String(activeSql.sqlPassword || '')
      );
      if (matched) return true;
    } catch {
      // ignore registry error
    }
  }

  return false;
}

app.use(express.json({ limit: '12mb' }));
app.use(express.urlencoded({ extended: true, limit: '12mb' }));

// HTTP Sunucu (örn. http://81.213.219.69:4000) üzerinden çalışan Plasiyer ekranının,
// hiçbir uygulama arayüzü / oturum / localStorage yüklemeden (/api/* yolu Service Worker'dan %100 muaftır)
// yalnızca tarayıcı donanım GPS sensörünü okuyup anında kapanan izole sensör köprüsü:
const gpsRelayStore = new Map();

function cleanupGpsRelayStore() {
  const now = Date.now();
  for (const [key, val] of gpsRelayStore.entries()) {
    if (!val || now - val.savedAt > 2 * 60 * 1000) {
      gpsRelayStore.delete(key);
    }
  }
}

app.get('/api/gps-bridge', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Cross-Origin-Opener-Policy', 'unsafe-none');
  res.setHeader('X-Frame-Options', 'DENY');
  res.send(`<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>GPS Sensörü</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f172a;
      color: #f8fafc;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      text-align: center;
      user-select: none;
    }
    .box {
      width: 100%;
      max-width: 310px;
      background: #1e293b;
      border: 1px solid #334155;
      border-radius: 20px;
      padding: 20px 16px;
    }
    .icon { font-size: 28px; margin-bottom: 8px; }
    .title { font-size: 14px; font-weight: 800; margin-bottom: 6px; }
    .msg { font-size: 12px; color: #94a3b8; line-height: 1.45; }
    .msg.ok { color: #34d399; font-weight: 700; }
    .msg.err { color: #fca5a5; }
    button {
      margin-top: 12px;
      width: 100%;
      border: none;
      border-radius: 12px;
      padding: 10px;
      background: #2563eb;
      color: #fff;
      font-size: 12px;
      font-weight: 800;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="box">
    <div class="icon">📡</div>
    <div class="title">Cihaz Konum Sensörü</div>
    <div id="st" class="msg">Canlı konumunuz alınıyor, izin istenirse onaylayın...</div>
    <button id="btn" type="button" style="display:none;">Tekrar Dene</button>
  </div>
  <script>
    (function () {
      var p = new URLSearchParams(window.location.search);
      var sid = p.get('sid') || '';
      var orig = p.get('origin') || '';
      var st = document.getElementById('st');
      var btn = document.getElementById('btn');

      async function sendFix(pos) {
        var payload = {
          type: 'PLASIYER_GPS_SENSOR_FIX',
          sid: sid,
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy || 15,
          timestamp: Date.now()
        };
        st.className = 'msg ok';
        st.textContent = '✓ Konum aktarıldı, pencere kapanıyor...';
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(payload, '*');
          }
        } catch (e) {}
        var targets = [];
        if (orig && orig.indexOf('http') === 0) {
          targets.push(orig.replace(/\\/$/, '') + '/api/gps-relay');
        }
        targets.push('/api/gps-relay');
        await Promise.all(targets.map(function (u) {
          return fetch(u, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          }).catch(function () {});
        }));
        setTimeout(function () { window.close(); }, 150);
      }

      function readGps() {
        btn.style.display = 'none';
        st.className = 'msg';
        st.textContent = 'Canlı konumunuz alınıyor...';
        if (!navigator.geolocation) {
          st.className = 'msg err';
          st.textContent = 'Bu tarayıcıda GPS desteği bulunamadı.';
          return;
        }
        navigator.geolocation.getCurrentPosition(
          sendFix,
          function (err) {
            navigator.geolocation.getCurrentPosition(
              sendFix,
              function () {
                st.className = 'msg err';
                st.textContent = err && err.code === 1
                  ? 'Konum izni kapalı. Adres çubuğundan Konum iznine İzin Ver deyip tekrar deneyin.'
                  : 'GPS sinyali alınamadı.';
                btn.style.display = 'block';
              },
              { enableHighAccuracy: false, timeout: 10000, maximumAge: 30000 }
            );
          },
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 }
        );
      }
      btn.onclick = readGps;
      readGps();
    })();
  </script>
</body>
</html>`);
});

app.post('/api/gps-relay', (req, res) => {
  cleanupGpsRelayStore();
  const sid = String(req.body?.sid || '').trim();
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  const accuracy = Number(req.body?.accuracy || 15);
  if (
    !sid ||
    sid.length < 6 ||
    sid.length > 80 ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return res.status(400).json({ success: false });
  }
  gpsRelayStore.set(sid, {
    latitude,
    longitude,
    accuracy: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 15,
    timestamp: Number(req.body?.timestamp) || Date.now(),
    savedAt: Date.now(),
  });
  return res.json({ success: true });
});

app.get('/api/gps-relay', (req, res) => {
  cleanupGpsRelayStore();
  const sid = String(req.query?.sid || '').trim();
  const entry = sid ? gpsRelayStore.get(sid) : null;
  if (!entry) return res.json({ found: false });
  return res.json({
    found: true,
    latitude: entry.latitude,
    longitude: entry.longitude,
    accuracy: entry.accuracy,
    timestamp: entry.timestamp,
  });
});

// HTTP Sunucu (örn. http://81.213.219.69:4000) üzerinden açılan Mobil / PWA / Tarayıcı ekranlarının
// işletim sistemi fotoğraf kamerasını (FOTOĞRAF) açmak yerine %100 Canlı Video Akışı + Kırmızı Barkod Okuma Çizgisi
// ile barkod okutmasını sağlayan izole HTTPS Canlı Barkod Sensör Köprüsü:
const barcodeRelayStore = new Map();
const BARCODE_RELAY_TTL_MS = 15 * 60 * 1000;

function isValidBarcodeSid(sid) {
  return typeof sid === 'string' && /^scan-[a-zA-Z0-9_-]{6,72}$/.test(sid);
}

function cleanupBarcodeRelayStore() {
  const now = Date.now();
  for (const [key, val] of barcodeRelayStore.entries()) {
    if (!val || now - val.updatedAt > BARCODE_RELAY_TTL_MS) {
      barcodeRelayStore.delete(key);
    }
  }
}

function mergeBarcodeRelayItems(existingItems, incomingItems) {
  const bySeq = new Map();
  for (const item of Array.isArray(existingItems) ? existingItems : []) {
    const seq = Number(item?.seq);
    const code = String(item?.code || '').trim();
    const qty = Number(item?.qty);
    if (Number.isInteger(seq) && seq > 0 && code && code.length <= 128) {
      bySeq.set(seq, {
        seq,
        code,
        qty: Number.isFinite(qty) && qty !== 0 ? Math.max(-50, Math.min(50, qty)) : 1,
        ts: Number(item?.ts) || Date.now(),
      });
    }
  }
  for (const item of Array.isArray(incomingItems) ? incomingItems : []) {
    const seq = Number(item?.seq);
    const code = String(item?.code || '').trim();
    const qty = Number(item?.qty);
    if (Number.isInteger(seq) && seq > 0 && code && code.length <= 128) {
      bySeq.set(seq, {
        seq,
        code,
        qty: Number.isFinite(qty) && qty !== 0 ? Math.max(-50, Math.min(50, qty)) : 1,
        ts: Number(item?.ts) || Date.now(),
      });
    }
  }
  return Array.from(bySeq.values())
    .sort((a, b) => a.seq - b.seq)
    .slice(-200);
}

app.get('/api/barcode-bridge', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Cross-Origin-Opener-Policy', 'unsafe-none');
  res.setHeader('X-Frame-Options', 'DENY');
  res.send(`<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <title>Canlı Barkod Okuyucu</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
    html, body {
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #020617;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      user-select: none;
      -webkit-user-select: none;
    }
    .shell {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      width: 100%;
      height: 100vh;
      height: 100dvh;
      padding: calc(env(safe-area-inset-top, 0px) + 10px) 12px calc(env(safe-area-inset-bottom, 0px) + 12px);
      gap: 10px;
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      z-index: 40;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .brand-icon {
      width: 34px;
      height: 34px;
      border-radius: 11px;
      background: #059669;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
      box-shadow: 0 4px 14px rgba(5, 150, 105, 0.35);
    }
    .brand-title {
      font-size: 14px;
      font-weight: 800;
      letter-spacing: -0.2px;
    }
    .badge {
      font-size: 10px;
      font-weight: 800;
      padding: 3px 8px;
      border-radius: 999px;
      background: rgba(16, 185, 129, 0.18);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.35);
    }
    .badge.single {
      background: rgba(59, 130, 246, 0.18);
      color: #60a5fa;
      border-color: rgba(59, 130, 246, 0.35);
    }
    .controls {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .icon-btn {
      border: 1px solid #334155;
      background: rgba(30, 41, 59, 0.92);
      color: #e2e8f0;
      border-radius: 11px;
      padding: 7px 10px;
      font-size: 12px;
      font-weight: 800;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .icon-btn.active {
      background: #059669;
      border-color: #10b981;
      color: #ffffff;
    }
    .icon-btn.amber {
      background: #fbbf24;
      border-color: #fcd34d;
      color: #0f172a;
    }
    .icon-btn.close {
      color: #fda4af;
    }
    .viewport {
      position: relative;
      flex: 1;
      border-radius: 24px;
      overflow: hidden;
      background: #090d16;
      border: 1px solid #1e293b;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    #reader {
      width: 100% !important;
      height: 100% !important;
      position: absolute !important;
      inset: 0 !important;
      overflow: hidden !important;
      border: none !important;
    }
    #reader video {
      width: 100% !important;
      height: 100% !important;
      object-fit: cover !important;
      display: block !important;
    }
    #reader #qr-shaded-region {
      display: none !important;
    }
    .reticle-wrap {
      position: absolute;
      inset: 0;
      z-index: 30;
      pointer-events: none;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      transform: translateZ(0);
      -webkit-transform: translateZ(0);
    }
    .hint-pill {
      margin-bottom: 12px;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(2, 6, 23, 0.78);
      border: 1px solid rgba(56, 189, 248, 0.4);
      color: #e0f2fe;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.1px;
      z-index: 32;
    }
    .reticle {
      position: relative;
      width: 288px;
      max-width: 84%;
      height: 188px;
      border-radius: 20px;
      border: 2px solid rgba(56, 189, 248, 0.78);
      box-shadow: 0 0 0 9999px rgba(2, 6, 23, 0.56);
      transition: border-color 0.18s ease;
    }
    .reticle.flash {
      border-color: #10b981;
    }
    .corner {
      position: absolute;
      width: 24px;
      height: 24px;
      border-color: #38bdf8;
      border-style: solid;
      border-width: 0;
      transition: border-color 0.18s ease;
    }
    .reticle.flash .corner { border-color: #34d399; }
    .c-tl { top: -2px; left: -2px; border-top-width: 4px; border-left-width: 4px; border-top-left-radius: 14px; }
    .c-tr { top: -2px; right: -2px; border-top-width: 4px; border-right-width: 4px; border-top-right-radius: 14px; }
    .c-bl { bottom: -2px; left: -2px; border-bottom-width: 4px; border-left-width: 4px; border-bottom-left-radius: 14px; }
    .c-br { bottom: -2px; right: -2px; border-bottom-width: 4px; border-right-width: 4px; border-bottom-right-radius: 14px; }
    .laser-center {
      position: absolute;
      left: 10px;
      right: 10px;
      top: 50%;
      height: 1px;
      background: rgba(255, 45, 85, 0.48);
      transform: translateY(-50%);
    }
    .laser-sweep {
      position: absolute;
      left: 8px;
      right: 8px;
      height: 3px;
      border-radius: 999px;
      background: linear-gradient(90deg, rgba(244,63,94,0.2) 0%, #ff1e42 15%, #ff5c77 50%, #ff1e42 85%, rgba(244,63,94,0.2) 100%);
      box-shadow: 0 0 14px 3px rgba(255, 30, 66, 0.95), 0 0 28px 6px rgba(244, 63, 94, 0.55);
      animation: laserSweepAnim 2s ease-in-out infinite;
    }
    .reticle.flash .laser-sweep {
      background: #10b981;
      box-shadow: 0 0 18px 4px rgba(16, 185, 129, 0.95);
    }
    @keyframes laserSweepAnim {
      0% { top: 16%; }
      50% { top: 84%; }
      100% { top: 16%; }
    }
    .toast {
      position: absolute;
      top: 12px;
      left: 12px;
      right: 12px;
      z-index: 40;
      padding: 10px 14px;
      border-radius: 14px;
      font-size: 12px;
      font-weight: 800;
      text-align: center;
      background: rgba(16, 185, 129, 0.95);
      border: 1px solid #34d399;
      color: #fff;
      box-shadow: 0 10px 25px rgba(0,0,0,0.4);
      display: none;
    }
    .toast.err {
      background: rgba(225, 29, 72, 0.95);
      border-color: #fb7185;
    }
    .overlay-msg {
      position: absolute;
      inset: 0;
      z-index: 35;
      background: rgba(9, 13, 22, 0.92);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
      text-align: center;
      gap: 10px;
    }
    .spinner {
      width: 34px;
      height: 34px;
      border-radius: 50%;
      border: 3px solid rgba(56, 189, 248, 0.25);
      border-top-color: #38bdf8;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .bottom {
      z-index: 40;
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-width: 460px;
      width: 100%;
      margin: 0 auto;
    }
    .last-card {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      background: #0f172a;
      border: 1px solid rgba(16, 185, 129, 0.45);
      border-radius: 16px;
      padding: 10px 12px;
    }
    .last-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 14px;
      font-weight: 800;
      letter-spacing: -0.2px;
      color: #ffffff;
    }
    .bc-even { color: #ffffff; font-weight: 800; }
    .bc-odd { color: #fb7185; font-weight: 800; }
    .last-sub {
      font-size: 11px;
      color: #94a3b8;
      margin-top: 2px;
    }
    .qty-box {
      display: inline-flex;
      align-items: center;
      border-radius: 12px;
      border: 2px solid #10b981;
      overflow: hidden;
      background: #1e293b;
    }
    .qty-btn {
      width: 34px;
      height: 34px;
      border: none;
      background: #1e293b;
      color: #fff;
      font-size: 16px;
      font-weight: 800;
      cursor: pointer;
    }
    .qty-btn.plus { background: #059669; }
    .qty-val {
      min-width: 36px;
      text-align: center;
      font-size: 13px;
      font-weight: 800;
      color: #6ee7b7;
    }
    .btn-row {
      display: flex;
      gap: 8px;
    }
    .btn {
      flex: 1;
      border-radius: 14px;
      padding: 11px 14px;
      font-size: 12px;
      font-weight: 800;
      cursor: pointer;
      border: 1px solid #334155;
      background: #1e293b;
      color: #e2e8f0;
      text-align: center;
    }
    .btn.primary {
      background: #059669;
      border-color: #10b981;
      color: #fff;
      box-shadow: 0 6px 18px rgba(5, 150, 105, 0.35);
    }
    .manual-row {
      display: none;
      gap: 8px;
    }
    .manual-input {
      flex: 1;
      border-radius: 14px;
      border: 1px solid #334155;
      background: #1e293b;
      color: #fff;
      padding: 10px 12px;
      font-size: 16px;
      font-family: ui-monospace, monospace;
      outline: none;
    }
  </style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <div class="brand">
        <div class="brand-icon">📷</div>
        <div>
          <div class="brand-title">Barkod Okuyucu</div>
          <span id="modeBadge" class="badge">Seri Okuma</span>
        </div>
      </div>
      <div class="controls">
        <button id="modeBtn" type="button" class="icon-btn active">Seri Mod</button>
        <button id="zoomBtn" type="button" class="icon-btn" style="display:none;">1x</button>
        <button id="flipBtn" type="button" class="icon-btn" title="Kamera Değiştir">↻</button>
        <button id="torchBtn" type="button" class="icon-btn" style="display:none;" title="Flaş">⚡</button>
        <button id="closeTopBtn" type="button" class="icon-btn close" title="Kapat">✕</button>
      </div>
    </div>

    <div class="viewport">
      <div id="reader"></div>

      <div id="reticleWrap" class="reticle-wrap" style="display:none;">
        <div class="hint-pill">Barkodu Kırmızı Çizgiye Hizalayın</div>
        <div id="reticle" class="reticle">
          <div class="corner c-tl"></div>
          <div class="corner c-tr"></div>
          <div class="corner c-bl"></div>
          <div class="corner c-br"></div>
          <div class="laser-center"></div>
          <div class="laser-sweep"></div>
        </div>
      </div>

      <div id="toast" class="toast"></div>

      <div id="loadingBox" class="overlay-msg">
        <div class="spinner"></div>
        <div style="font-size:13px;font-weight:800;">Canlı Barkod Kamerası Açılıyor...</div>
        <div style="font-size:11px;color:#94a3b8;">Kamera izni istenirse lütfen İzin Ver seçeneğine dokunun.</div>
      </div>

      <div id="errorBox" class="overlay-msg" style="display:none;">
        <div style="font-size:28px;">⚠️</div>
        <div id="errorText" style="font-size:12px;color:#fecdd3;line-height:1.5;"></div>
        <button id="retryBtn" type="button" class="btn primary" style="flex:none;margin-top:6px;">Kamerayı Tekrar Başlat</button>
      </div>
    </div>

    <div class="bottom">
      <div id="lastCard" class="last-card">
        <div>
          <div id="lastCode" class="last-code">-</div>
          <div id="lastSub" class="last-sub">Sepete aktarıldı</div>
        </div>
        <div class="qty-box">
          <button id="minusBtn" type="button" class="qty-btn">−</button>
          <span id="qtyVal" class="qty-val">1</span>
          <button id="plusBtn" type="button" class="qty-btn plus">+</button>
        </div>
      </div>

      <form id="manualForm" class="manual-row">
        <input id="manualInput" type="text" class="manual-input" placeholder="Barkod veya stok kodu yazın..." />
        <button type="submit" class="btn primary" style="flex:none;">Ekle</button>
      </form>

      <div class="btn-row">
        <button id="manualToggleBtn" type="button" class="btn">⌨️ Elle Barkod Gir</button>
        <button id="doneBtn" type="button" class="btn primary">✓ Tamam / Dön</button>
      </div>
    </div>
  </div>

  <script src="/vendor/html5-qrcode.min.js"></script>
  <script>
    (function () {
      var params = new URLSearchParams(window.location.search);
      var sid = params.get('sid') || '';
      var orig = params.get('origin') || '';
      var isSingleParam = true;

      var continuous = false;
      var scanLocked = false;
      var facing = 'environment';
      var scanner = null;
      var torchOn = false;
      var zoomHigh = false;
      var maxZoom = 1;
      var seqCounter = 0;
      var sessionItems = [];
      var countsByCode = {};
      var currentCode = '';
      var lastCode = '';
      var lastCodeAt = 0;
      var audioCtx = null;

      var modeBadge = document.getElementById('modeBadge');
      var modeBtn = document.getElementById('modeBtn');
      var zoomBtn = document.getElementById('zoomBtn');
      var flipBtn = document.getElementById('flipBtn');
      var torchBtn = document.getElementById('torchBtn');
      var closeTopBtn = document.getElementById('closeTopBtn');
      var reticleWrap = document.getElementById('reticleWrap');
      var reticle = document.getElementById('reticle');
      var toast = document.getElementById('toast');
      var loadingBox = document.getElementById('loadingBox');
      var errorBox = document.getElementById('errorBox');
      var errorText = document.getElementById('errorText');
      var retryBtn = document.getElementById('retryBtn');
      var lastCard = document.getElementById('lastCard');
      var lastCodeEl = document.getElementById('lastCode');
      var lastSubEl = document.getElementById('lastSub');
      var minusBtn = document.getElementById('minusBtn');
      var plusBtn = document.getElementById('plusBtn');
      var qtyVal = document.getElementById('qtyVal');
      var manualToggleBtn = document.getElementById('manualToggleBtn');
      var manualForm = document.getElementById('manualForm');
      var manualInput = document.getElementById('manualInput');
      var doneBtn = document.getElementById('doneBtn');

      function syncModeUi() {
        if (continuous) {
          modeBadge.textContent = 'Seri Okuma';
          modeBadge.className = 'badge';
          modeBtn.className = 'icon-btn active';
        } else {
          modeBadge.textContent = 'Tekli Okuma';
          modeBadge.className = 'badge single';
          modeBtn.className = 'icon-btn';
        }
      }
      syncModeUi();

      if (isSingleParam) {
        modeBtn.style.display = 'none';
      }

      function playBeep() {
        try {
          var Ctx = window.AudioContext || window.webkitAudioContext;
          if (!Ctx) return;
          if (!audioCtx) audioCtx = new Ctx();
          if (audioCtx.state === 'suspended') audioCtx.resume();
          var osc = audioCtx.createOscillator();
          var gain = audioCtx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(1480, audioCtx.currentTime);
          gain.gain.setValueAtTime(0.18, audioCtx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.11);
          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start();
          osc.stop(audioCtx.currentTime + 0.12);
        } catch (e) {}
      }

      var toastTimer = null;
      function showToast(msg, isErr) {
        toast.textContent = msg;
        toast.className = isErr ? 'toast err' : 'toast';
        toast.style.display = 'block';
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
          toast.style.display = 'none';
        }, 1800);
      }

      function updateDoneLabel() {
        var total = 0;
        Object.keys(countsByCode).forEach(function (k) {
          if (countsByCode[k] > 0) total += countsByCode[k];
        });
        doneBtn.textContent = total > 0 ? '✓ Tamam / Sepete Dön (' + total + ')' : '✓ Tamam / Dön';
      }

      async function pushScanEvent(code, qty) {
        seqCounter += 1;
        var ev = {
          seq: seqCounter,
          code: code,
          qty: qty,
          ts: Date.now()
        };
        sessionItems.push(ev);

        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage({
              type: 'PLASIYER_BARCODE_SCAN',
              sid: sid,
              item: ev,
              items: sessionItems
            }, '*');
          }
        } catch (e) {}

        try {
          await fetch('/api/barcode-relay', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sid: sid,
              origin: orig,
              items: sessionItems
            })
          });
        } catch (e) {}
      }

      function formatBarcodeHtml(rawStr) {
        var s = String(rawStr || '').trim();
        if (!s) return '';
        var groups = [];
        for (var i = 0; i < s.length; i += 3) {
          groups.push(s.slice(i, i + 3));
        }
        if (groups.length >= 2 && groups[groups.length - 1].length === 1) {
          var tail = groups.pop();
          groups[groups.length - 1] += tail;
        }
        return groups.map(function (g, idx) {
          var esc = g.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          return '<span class="' + (idx % 2 === 1 ? 'bc-odd' : 'bc-even') + '">' + esc + '</span>';
        }).join('');
      }

      function handleCode(raw, fromManual) {
        if (scanLocked) return;
        var code = String(raw || '').replace(/[\\x00-\\x1F\\x7F]/g, '').trim();
        if (!code) return;
        scanLocked = true;
        var now = Date.now();
        if (!fromManual && code === lastCode && now - lastCodeAt < 1250) {
          return;
        }
        lastCode = code;
        lastCodeAt = now;
        currentCode = code;
        countsByCode[code] = (countsByCode[code] || 0) + 1;

        playBeep();
        reticle.classList.add('flash');
        setTimeout(function () { reticle.classList.remove('flash'); }, 320);

        if (!isSingleParam) {
          lastCard.style.display = 'flex';
          lastCodeEl.innerHTML = formatBarcodeHtml(code);
          qtyVal.textContent = String(countsByCode[code]);
          lastSubEl.textContent = '✓ Barkod okundu — Sepete aktarıldı';
        }
        updateDoneLabel();
        showToast('✓ Barkod Okundu: ' + code, false);

        pushScanEvent(code, 1).then(function () {
          if (!continuous || isSingleParam) {
            stopCamera().finally(function () {
              showToast('✓ Barkod aktarıldı! Uygulamaya dönülüyor...', false);
              setTimeout(function () { window.close(); }, 180);
            });
          }
        });
      }

      minusBtn.onclick = function () {
        if (!currentCode || !countsByCode[currentCode] || countsByCode[currentCode] <= 0) return;
        countsByCode[currentCode] -= 1;
        qtyVal.textContent = String(countsByCode[currentCode]);
        if (countsByCode[currentCode] <= 0) {
          lastCard.style.display = 'none';
        }
        updateDoneLabel();
        pushScanEvent(currentCode, -1);
      };

      plusBtn.onclick = function () {
        if (!currentCode) return;
        countsByCode[currentCode] = (countsByCode[currentCode] || 0) + 1;
        qtyVal.textContent = String(countsByCode[currentCode]);
        updateDoneLabel();
        pushScanEvent(currentCode, 1);
      };

      modeBtn.onclick = function () {
        continuous = !continuous;
        syncModeUi();
      };

      manualToggleBtn.onclick = function () {
        var open = manualForm.style.display === 'flex';
        manualForm.style.display = open ? 'none' : 'flex';
        if (!open) manualInput.focus();
      };

      manualForm.onsubmit = function (e) {
        e.preventDefault();
        var v = manualInput.value.trim();
        if (!v) return;
        manualInput.value = '';
        manualForm.style.display = 'none';
        handleCode(v, true);
      };

      async function stopCamera() {
        if (scanner) {
          try {
            if (scanner.isScanning) await scanner.stop();
            await scanner.clear();
          } catch (e) {}
          scanner = null;
        }
      }

      function finishAndClose() {
        stopCamera().finally(function () {
          window.close();
          setTimeout(function () {
            loadingBox.style.display = 'flex';
            loadingBox.innerHTML =
              '<div style="font-size:32px;">✅</div>' +
              '<div style="font-size:15px;font-weight:800;color:#34d399;">Barkodlar Sepetinize Aktarıldı!</div>' +
              '<div style="font-size:12px;color:#cbd5e1;line-height:1.5;">Sol üstteki <b>Bitti / Kapat</b> düğmesine dokunarak sipariş ekranınıza dönebilirsiniz.</div>';
          }, 220);
        });
      }

      closeTopBtn.onclick = finishAndClose;
      doneBtn.onclick = finishAndClose;

      async function ensureLibrary() {
        if (window.Html5Qrcode) return true;
        return new Promise(function (resolve) {
          var s = document.createElement('script');
          s.src = 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js';
          s.onload = function () { resolve(Boolean(window.Html5Qrcode)); };
          s.onerror = function () { resolve(false); };
          document.head.appendChild(s);
        });
      }

      async function startCamera() {
        loadingBox.style.display = 'flex';
        errorBox.style.display = 'none';
        reticleWrap.style.display = 'none';
        torchBtn.style.display = 'none';
        zoomBtn.style.display = 'none';
        torchOn = false;
        zoomHigh = false;

        await stopCamera();

        var ok = await ensureLibrary();
        if (!ok) {
          loadingBox.style.display = 'none';
          errorBox.style.display = 'flex';
          errorText.textContent = 'Barkod kütüphanesi yüklenemedi. İnternet bağlantınızı kontrol edin.';
          return;
        }

        try {
          var F = window.Html5QrcodeSupportedFormats;
          var formats = F ? [
            F.EAN_13, F.EAN_8, F.CODE_128, F.CODE_39, F.UPC_A, F.UPC_E, F.ITF, F.QR_CODE
          ] : undefined;

          scanner = new window.Html5Qrcode('reader', {
            formatsToSupport: formats,
            useBarCodeDetectorIfSupported: true,
            experimentalFeatures: { useBarCodeDetectorIfSupported: true },
            verbose: false
          });

          var qrboxFn = function (vw, vh) {
            return {
              width: Math.max(190, Math.min(340, Math.floor((vw || 300) * 0.86))),
              height: Math.max(130, Math.min(220, Math.floor((vh || 240) * 0.56)))
            };
          };

          var started = false;
          var attempts = [
            {
              cam: { facingMode: { ideal: facing } },
              cfg: {
                fps: 20,
                qrbox: qrboxFn,
                videoConstraints: {
                  facingMode: { ideal: facing },
                  width: { ideal: 1920 },
                  height: { ideal: 1080 }
                }
              }
            },
            {
              cam: { facingMode: facing },
              cfg: { fps: 20, qrbox: qrboxFn }
            }
          ];

          for (var i = 0; i < attempts.length; i++) {
            try {
              await scanner.start(
                attempts[i].cam,
                attempts[i].cfg,
                function (decoded) { handleCode(decoded, false); },
                function () {}
              );
              started = true;
              break;
            } catch (e) {}
          }

          if (!started) {
            var cams = await window.Html5Qrcode.getCameras().catch(function () { return []; });
            if (cams && cams.length > 0) {
              var pref = cams.find(function (c) { return /back|rear|arka|environment/i.test(c.label || ''); }) || cams[cams.length - 1];
              await scanner.start(
                pref.id,
                { fps: 20, qrbox: qrboxFn },
                function (decoded) { handleCode(decoded, false); },
                function () {}
              );
              started = true;
            }
          }

          if (!started) throw new Error('NO_CAMERA');

          var vid = document.querySelector('#reader video');
          if (vid) {
            vid.playsInline = true;
            vid.muted = true;
            vid.autoplay = true;
            vid.setAttribute('playsinline', 'true');
            vid.setAttribute('webkit-playsinline', 'true');
          }

          try {
            var caps = scanner.getRunningTrackCapabilities ? scanner.getRunningTrackCapabilities() : {};
            if (caps && caps.torch) {
              torchBtn.style.display = 'inline-flex';
            }
            if (caps && caps.zoom && typeof caps.zoom.max === 'number' && caps.zoom.max >= 1.6) {
              maxZoom = Math.min(2.2, caps.zoom.max);
              zoomBtn.style.display = 'inline-flex';
              zoomBtn.textContent = '1x';
            }
            if (caps && Array.isArray(caps.focusMode) && caps.focusMode.indexOf('continuous') !== -1) {
              scanner.applyVideoConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(function () {});
            }
          } catch (e) {}

          loadingBox.style.display = 'none';
          reticleWrap.style.display = 'flex';
        } catch (err) {
          await stopCamera();
          loadingBox.style.display = 'none';
          errorBox.style.display = 'flex';
          errorText.textContent = 'Kamera erişimi açılamadı. Tarayıcı adres çubuğundan Kamera iznine "İzin Ver" dediğinizden emin olun veya Elle Barkod Gir butonunu kullanın.';
        }
      }

      flipBtn.onclick = function () {
        facing = facing === 'environment' ? 'user' : 'environment';
        startCamera();
      };

      torchBtn.onclick = async function () {
        if (!scanner) return;
        try {
          torchOn = !torchOn;
          await scanner.applyVideoConstraints({ advanced: [{ torch: torchOn }] });
          torchBtn.className = torchOn ? 'icon-btn amber' : 'icon-btn';
        } catch (e) {}
      };

      zoomBtn.onclick = async function () {
        if (!scanner) return;
        try {
          zoomHigh = !zoomHigh;
          var targetZ = zoomHigh ? maxZoom : 1;
          await scanner.applyVideoConstraints({ advanced: [{ zoom: targetZ }] });
          zoomBtn.textContent = zoomHigh ? '2x' : '1x';
          zoomBtn.className = zoomHigh ? 'icon-btn active' : 'icon-btn';
        } catch (e) {}
      };

      retryBtn.onclick = startCamera;
      startCamera();
    })();
  </script>
</body>
</html>`);
});

app.post('/api/barcode-relay', async (req, res) => {
  cleanupBarcodeRelayStore();
  const sid = String(req.body?.sid || '').trim();
  if (!isValidBarcodeSid(sid)) {
    return res.status(400).json({ success: false });
  }

  const incomingRaw = Array.isArray(req.body?.items)
    ? req.body.items
    : req.body?.code
    ? [{ seq: Number(req.body?.seq) || 1, code: req.body.code, qty: Number(req.body?.qty) || 1 }]
    : [];

  const prev = barcodeRelayStore.get(sid);
  const merged = mergeBarcodeRelayItems(prev?.items, incomingRaw);
  const entry = {
    items: merged,
    updatedAt: Date.now(),
  };
  barcodeRelayStore.set(sid, entry);

  // Çoklu sunucusuz (Serverless) örneklerde kayıpsız senkronizasyon için Vercel Blob yedeği
  if (process.env.BLOB_READ_WRITE_TOKEN && !req.body?.forwarded) {
    putBlob(`scanner-relay/${sid}.json`, JSON.stringify(entry), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: 0,
      contentType: 'application/json',
    }).catch(() => {});
  }

  // HTTP Ofis Sunucusuna (örn. http://81.213.219.69:4000) doğrudan arka uçtan anlık iletim
  const targetOrigin = String(req.body?.origin || '').trim().replace(/\/$/, '');
  if (
    !req.body?.forwarded &&
    targetOrigin &&
    /^https?:\/\//i.test(targetOrigin) &&
    !isBlockedCloudSsrfHost(targetOrigin)
  ) {
    fetch(`${targetOrigin}/api/barcode-relay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sid,
        items: merged,
        forwarded: true,
      }),
      signal: AbortSignal.timeout(2500),
    }).catch(() => {});
  }

  return res.json({ success: true, count: merged.length });
});

app.get('/api/barcode-relay', async (req, res) => {
  cleanupBarcodeRelayStore();
  const sid = String(req.query?.sid || '').trim();
  const afterSeq = Math.max(0, Number(req.query?.after) || 0);
  if (!isValidBarcodeSid(sid)) {
    return res.json({ found: false, items: [] });
  }

  let entry = barcodeRelayStore.get(sid);
  const hasUnseenInMemory =
    entry && Array.isArray(entry.items) && entry.items.some((it) => it.seq > afterSeq);

  if (!hasUnseenInMemory && process.env.BLOB_READ_WRITE_TOKEN && req.query?.blob === '1') {
    const now = Date.now();
    if (!entry || !entry.lastBlobCheckAt || now - entry.lastBlobCheckAt > 650) {
      try {
        const blobRes = await getBlob(`scanner-relay/${sid}.json`, {
          access: 'private',
          useCache: false,
        });
        if (blobRes && blobRes.statusCode === 200 && blobRes.stream) {
          const text = await new Response(blobRes.stream).text();
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed?.items)) {
            const merged = mergeBarcodeRelayItems(entry?.items, parsed.items);
            entry = {
              items: merged,
              updatedAt: Number(parsed.updatedAt) || now,
              lastBlobCheckAt: now,
            };
            barcodeRelayStore.set(sid, entry);
          }
        } else if (entry) {
          entry.lastBlobCheckAt = now;
        }
      } catch {
        if (entry) entry.lastBlobCheckAt = now;
      }
    }
  }

  if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) {
    return res.json({ found: false, items: [] });
  }

  const unseen = entry.items.filter((it) => it.seq > afterSeq);
  return res.json({
    found: unseen.length > 0,
    totalCount: entry.items.length,
    items: unseen,
  });
});

// Canlı SQL veya Tünel gecikirse 2 dakika bekletmeden anında Bulut Aynası / Outbox kuyruğuna düşürmek için hızlı zaman aşımı sarmalayıcısı
function withFastCloudTimeout(promiseFactory, timeoutMs = 5500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('CLOUD_TUNNEL_FAST_FALLBACK'));
    }, timeoutMs);
    Promise.resolve()
      .then(() => promiseFactory())
      .then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
  });
}

// Dinamik Çoklu Firma / Doğrudan SQL Server Bağlantı Bağlamı (X-SQL-Config Header, ?t= Token veya Firma Kodu)
app.use(async (req, res, next) => {
  const rawHeader = req.headers['x-sql-config'];
  let parsedSqlCfg = null;

  if (rawHeader && typeof rawHeader === 'string') {
    try {
      const jsonStr = Buffer.from(rawHeader, 'base64').toString('utf8');
      parsedSqlCfg = resolveIncomingSqlConfig(JSON.parse(jsonStr));
    } catch (err) {
      console.warn('X-SQL-Config çözümleme uyarısı:', err.message);
    }
  } else if (req.body && req.body.sqlConfig && typeof req.body.sqlConfig === 'object') {
    parsedSqlCfg = resolveIncomingSqlConfig(req.body.sqlConfig);
  } else if (req.query && typeof req.query.t === 'string' && req.query.t) {
    parsedSqlCfg = decodeSqlConfigToken(req.query.t);
    if (parsedSqlCfg) {
      parsedSqlCfg._verifiedToken = true;
    }
  }

  let companyCode = String(
    parsedSqlCfg?.companyCode ||
      req.query?.company ||
      req.query?.companyCode ||
      req.body?.companyCode ||
      ''
  )
    .trim()
    .toUpperCase();

  if ((!companyCode || companyCode === '01') && req.headers['x-plasiyer-auth']) {
    try {
      const authJson = JSON.parse(
        Buffer.from(String(req.headers['x-plasiyer-auth']), 'base64').toString('utf8')
      );
      if (authJson?.companyCode) {
        companyCode = String(authJson.companyCode).trim().toUpperCase();
      }
    } catch {
      // ignore header parse error
    }
  }

  const pwdStr = String(parsedSqlCfg?.sqlPassword ?? '');
  const needsRegistryHeal =
    !parsedSqlCfg ||
    !parsedSqlCfg.sqlHost ||
    !pwdStr ||
    pwdStr.startsWith('enc:') ||
    !parsedSqlCfg._verifiedToken;

  if (needsRegistryHeal) {
    try {
      const reg = await cloudRegistry.getFullRegistry();
      const activeProfiles = (reg?.profiles || []).filter(
        (p) => p && p.sqlHost && p.serverUrl !== 'demo'
      );

      let matchedProfile = null;
      if (companyCode && companyCode !== '01' && companyCode !== 'POLATLAR') {
        matchedProfile = activeProfiles.find(
          (p) => String(p.code || '').trim().toUpperCase() === companyCode
        );
      }
      if (!matchedProfile && parsedSqlCfg?.sqlHost) {
        const reqHost = String(parsedSqlCfg.sqlHost).trim().toLowerCase();
        const reqDb = String(parsedSqlCfg.sqlDatabase || '').trim().toUpperCase();
        matchedProfile =
          activeProfiles.find(
            (p) =>
              String(p.sqlHost || '').trim().toLowerCase() === reqHost &&
              (!reqDb || String(p.sqlDatabase || '').trim().toUpperCase() === reqDb)
          ) ||
          activeProfiles.find(
            (p) => String(p.sqlHost || '').trim().toLowerCase() === reqHost
          );
      }
      if (
        !matchedProfile &&
        (!parsedSqlCfg || !parsedSqlCfg.sqlHost) &&
        (!companyCode || companyCode === '01') &&
        activeProfiles.length === 1
      ) {
        matchedProfile = activeProfiles[0];
      }

      if (matchedProfile) {
        const hadVerifiedToken = Boolean(parsedSqlCfg?._verifiedToken);
        parsedSqlCfg = {
          ...parsedSqlCfg,
          apiUrl: '/api',
          companyCode: matchedProfile.code,
          companyTitle: matchedProfile.companyTitle || matchedProfile.name || matchedProfile.code,
          period: matchedProfile.period || '2026',
          sqlHost: matchedProfile.sqlHost,
          sqlPort: matchedProfile.sqlPort || '1433',
          sqlDatabase: matchedProfile.sqlDatabase,
          sqlUser: matchedProfile.sqlUser || '',
          sqlPassword: matchedProfile.sqlPassword || '',
          password: matchedProfile.sqlPassword || '',
          _verifiedToken: hadVerifiedToken,
          _autoHealedFromRegistry: !hadVerifiedToken,
        };
      }
    } catch {
      // ignore registry lookup error
    }
  }

  if (parsedSqlCfg && parsedSqlCfg.sqlHost) {
    return sqlContext.run(parsedSqlCfg, () => next());
  }
  return next();
});

// Statik Görsel Dosya Sunumu (/uploads/products/...)
app.use('/uploads', express.static(path.resolve(__dirname, '../uploads')));

// Canlı Bildirim SSE İstemci Havuzu (Firma Bazlı İzolasyonlu)
const sseClients = new Set();

function broadcastNotification(payload) {
  const activeCfg = sqlContext.getStore();
  const targetCompany = String(
    payload?.companyCode || activeCfg?.companyCode || ''
  )
    .trim()
    .toUpperCase();
  const dataString = `data: ${JSON.stringify(payload)}\n\n`;
  console.log(`📢 [SSE Broadcast] ${payload.title || payload.type}: ${payload.message || ''}`);

  sseClients.forEach((client) => {
    try {
      if (targetCompany && client.companyCode && client.companyCode !== targetCompany) {
        return;
      }
      client.res.write(dataString);
    } catch (e) {
      sseClients.delete(client);
    }
  });
}

// Sağlık ve Bağlantı Kontrolü (Ping)
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'ERP12 Saha Satış Entegrasyon Servisi Aktif',
    time: new Date().toISOString(),
    connectedClients: sseClients.size,
    tunnelActive: Boolean(sqlCloudRelay.getActiveTunnelUrl()),
  });
});

// Fiş Görseli (.png) ve PDF (.pdf) Doğrudan Bulut Paylaşım Havuzu (İndirmeden WhatsApp Paylaşımı İçin)
const sharedReceiptsCache = new Map();

app.post('/api/receipts/share', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ success: false, error: 'Yetkisiz paylaşım isteği' });
  }
  try {
    const { base64, contentType, fileName } = req.body || {};
    if (!base64 || typeof base64 !== 'string') {
      return res.status(400).json({ success: false, error: 'Geçersiz dosya verisi' });
    }
    const buf = Buffer.from(base64, 'base64');
    if (buf.length === 0 || buf.length > 8 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: 'Dosya boyutu geçersiz' });
    }
    const safeMime =
      contentType === 'application/pdf' ? 'application/pdf' : 'image/png';
    const ext = safeMime === 'application/pdf' ? 'pdf' : 'png';
    const cleanName =
      String(fileName || `Fis-${Date.now()}.${ext}`)
        .trim()
        .replace(/[^a-zA-Z0-9._-]/g, '_') || `Fis.${ext}`;
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

    const now = Date.now();
    for (const [k, v] of sharedReceiptsCache.entries()) {
      if (now - (v?.createdAt || 0) > 30 * 60 * 1000) {
        sharedReceiptsCache.delete(k);
      }
    }
    sharedReceiptsCache.set(id, {
      buffer: buf,
      contentType: safeMime,
      fileName: cleanName,
      createdAt: now,
    });
    if (sharedReceiptsCache.size > 40) {
      const oldestKey = sharedReceiptsCache.keys().next().value;
      if (oldestKey) sharedReceiptsCache.delete(oldestKey);
    }

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      try {
        const { put } = await import('@vercel/blob');
        await put(
          `receipt-shares/${id}.json`,
          JSON.stringify({
            contentType: safeMime,
            fileName: cleanName,
            base64,
          }),
          {
            access: 'private',
            addRandomSuffix: false,
            allowOverwrite: true,
            contentType: 'application/json',
          }
        );
      } catch {
        // ignore blob write warning
      }
    }

    return res.json({
      success: true,
      id,
      fileName: cleanName,
      path: `/api/receipts/file/${encodeURIComponent(id)}/${encodeURIComponent(cleanName)}`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/receipts/file/:id/:fileName', async (req, res) => {
  try {
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    let item = sharedReceiptsCache.get(id);

    if (!item && process.env.BLOB_READ_WRITE_TOKEN) {
      try {
        const { get } = await import('@vercel/blob');
        const blobRes = await get(`receipt-shares/${id}.json`, {
          access: 'private',
          useCache: false,
        });
        if (blobRes && blobRes.statusCode === 200 && blobRes.stream) {
          const txt = await new Response(blobRes.stream).text();
          const parsed = JSON.parse(txt);
          if (parsed?.base64) {
            item = {
              buffer: Buffer.from(parsed.base64, 'base64'),
              contentType: parsed.contentType || 'application/pdf',
              fileName: parsed.fileName || req.params.fileName || 'Fis.pdf',
            };
            sharedReceiptsCache.set(id, item);
          }
        }
      } catch {
        // ignore
      }
    }

    if (!item || !item.buffer) {
      return res.status(404).send('Fiş belgesi bulunamadı veya süresi doldu.');
    }

    res.setHeader('Content-Type', item.contentType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${String(item.fileName || 'Fis').replace(/"/g, '')}"`
    );
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(item.buffer);
  } catch {
    return res.status(500).send('Fiş belgesi okunamadı.');
  }
});

// Termal Fiş Yazıcıya (1 Numaralı Yazıcı) Doğrudan Gönderim
app.post('/api/print/thermal', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({
      success: false,
      message: 'Yetkisiz yazdırma isteği.',
    });
  }
  try {
    const payload = req.body || {};
    if (payload.dryRun) {
      return res.json({ success: true, dryRun: true, printerName: payload.printerName || '1' });
    }
    if (process.env.VERCEL) {
      const relayed = await sqlCloudRelay.remotePrintThermal(payload);
      if (relayed && relayed.success) {
        return res.json(relayed);
      }
      return res.status(503).json({
        success: false,
        message: '1 numaralı termal yazıcı servisine ulaşılamadı.',
      });
    }
    const result = await thermalPrintService.printReceipt(payload);
    return res.json(result);
  } catch (err) {
    console.error('Termal yazdırma hatası:', err.message);
    return res.status(500).json({
      success: false,
      message: err.message || '1 numaralı yazıcıya gönderilemedi.',
    });
  }
});

// Şifreli Bulut -> Türkiye Canlı SQL Tüneli (Yalnızca HMAC İmzalı Vercel Sunucu İsteklerini Kabul Eder)
app.post('/api/internal/sql-relay', async (req, res) => {
  if (process.env.VERCEL) {
    return res.status(404).json({ success: false, error: 'Not a relay node' });
  }
  const timestamp = req.headers['x-relay-timestamp'];
  const signature = req.headers['x-relay-signature'];
  const { action, sqlConfig, query } = req.body || {};

  if (!verifyRelayRequest({ timestamp, signature, action, sqlConfig, query: query || '' })) {
    return res.status(403).json({ success: false, error: 'Geçersiz tünel imzası' });
  }

  try {
    if (action === 'testConnection') {
      const result = await testDirectSqlConnection(sqlConfig || {});
      return res.json({ success: true, result });
    }
    if (action === 'jsonQuery') {
      const rows = await sqlContext.run(sqlConfig || {}, () => executeJsonQuery(query));
      return res.json({ success: true, rows });
    }
    if (action === 'nonQuery') {
      const rowsAffected = await sqlContext.run(sqlConfig || {}, () => executeNonQuery(query));
      return res.json({ success: true, rowsAffected });
    }
    if (action === 'printThermal') {
      const payload = JSON.parse(query || '{}');
      const result = await thermalPrintService.printReceipt(payload);
      return res.json({ success: true, result });
    }
    if (action === 'erpImage') {
      const params = JSON.parse(query || '{}');
      const img = await sqlContext.run(sqlConfig || {}, () =>
        erpQueries.getProductErpImage(
          params.idOrCode,
          params.code || '',
          params.idx ?? '',
          Number(params.w) || 240,
          params.v || ''
        )
      );
      if (!img) {
        return res.json({ success: false, notFound: true });
      }
      if (img.buffer && sqlCloudMirror.isRemoteMirrorable(sqlConfig)) {
        sqlCloudMirror
          .saveProductImage(
            sqlConfig,
            img.stokId || params.idOrCode,
            img,
            params.code || img.productCode
          )
          .catch(() => {});
      }
      return res.json({
        success: true,
        image: {
          idx: img.idx,
          ver: img.ver || params.v || '',
          stokId: img.stokId,
          productCode: img.productCode,
          ext: img.ext || 'jpg',
          contentType: img.contentType || 'image/jpeg',
          base64: img.buffer ? img.buffer.toString('base64') : null,
          link: img.link || null,
        },
      });
    }
    return res.status(400).json({ success: false, error: 'Bilinmeyen işlem' });
  } catch (err) {
    return res.json({
      success: false,
      sqlError: true,
      message: err.message || 'SQL sorgu hatası',
    });
  }
});

// Doğrudan SQL Server Bağlantı Testi (Ayarlar -> SQL Bağlantısını Canlı Test Et)
app.post('/api/sql/test', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({
      success: false,
      message: 'Yetkisiz SQL bağlantı testi isteği. Lütfen önce oturum açınız.',
    });
  }
  try {
    const rawCfg = (req.body && req.body.sqlHost) ? req.body : (sqlContext.getStore() || req.body || {});
    const cfg = resolveIncomingSqlConfig(rawCfg);

    if (isRateLimited(req, 'SQL_TEST')) {
      return res.status(429).json({
        success: false,
        message: 'Çok fazla bağlantı denemesi yapıldı. Lütfen birkaç dakika sonra tekrar deneyiniz.',
      });
    }

    if (isBlockedCloudSsrfHost(cfg.sqlHost, req)) {
      return res.status(400).json({
        success: false,
        message: 'Bulut üzerinden yerel/özel ağ IP adreslerine (localhost / 192.168.x / 10.x) doğrudan bağlantı yapılamaz. Lütfen dış statik IP adresinizi giriniz.',
      });
    }

    const result = await testDirectSqlConnection(cfg);
    if (!result?.success) {
      recordAuthFailure(req, 'SQL_TEST');
    } else {
      clearAuthFailures(req, 'SQL_TEST');
    }

    if (result?.success) {
      try {
        const [companyInfo, erpPlasiyers] = await sqlContext.run(cfg, () =>
          Promise.all([
            erpQueries.getCompanyInfo().catch(() => null),
            erpQueries.getErpNativePlasiyers(cfg.companyCode || '').catch(() => []),
          ])
        );
        if (companyInfo) {
          result.companyInfo = companyInfo;
          if (sqlCloudMirror.isRemoteMirrorable(cfg)) {
            sqlCloudMirror.saveCompanyInfo(cfg, companyInfo).catch(() => {});
          }
        }
        if (Array.isArray(erpPlasiyers)) {
          result.erpPlasiyers = erpPlasiyers;
          const cleanFirmCode = String(cfg.companyCode || '').trim().toUpperCase();
          if (cleanFirmCode && cleanFirmCode !== '01' && cleanFirmCode !== 'POLATLAR') {
            await cloudRegistry.syncCompanyErpPlasiyers(cleanFirmCode, erpPlasiyers).catch(() => {});
          }
        }
      } catch {
        // ignore optional companyInfo/plasiyer fetch error during test
      }
    }

    if (result?.success && sqlCloudMirror.isRemoteMirrorable(cfg)) {
      sqlCloudMirror.saveStatus(cfg, result).catch(() => {});
      if (!process.env.VERCEL) {
        // Türkiye köprüsü üzerinden başarılı test sonrası bulut aynasını da arka planda güncelle
        sqlContext.run(cfg, async () => {
          try {
            const [custs, prods, groups, compInfo] = await Promise.all([
              erpQueries.getCustomers(),
              erpQueries.getProducts(),
              erpQueries.getStockGroups().catch(() => []),
              erpQueries.getCompanyInfo().catch(() => null),
            ]);
            await Promise.all([
              sqlCloudMirror.saveCustomers(cfg, custs),
              sqlCloudMirror.saveProducts(cfg, prods),
              sqlCloudMirror.saveStockGroups(cfg, groups),
              compInfo ? sqlCloudMirror.saveCompanyInfo(cfg, compInfo) : Promise.resolve(),
            ]);
          } catch {
            // ignore background mirror error
          }
        });
      }
      return res.json(result);
    }

    // Buluttan (Vercel) doğrudan TCP GeoIP engeline takıldıysa Türkiye Bulut Köprüsü aynasını kontrol et
    if (!result?.success && sqlCloudMirror.isRemoteMirrorable(cfg)) {
      const mirrored = await sqlCloudMirror.verifyAndGetStatus(cfg);
      if (mirrored) {
        const mirroredCompanyInfo = await sqlCloudMirror.getCompanyInfo(cfg).catch(() => null);
        return res.json({
          success: true,
          bridged: true,
          dbName: mirrored.dbName,
          tableCount: mirrored.tableCount,
          hasErpTables: mirrored.hasErpTables,
          companyInfo: mirroredCompanyInfo || undefined,
          message: `${mirrored.originalMessage} (Bulut Köprüsü Aktif)`,
        });
      }
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message || 'SQL bağlantı testi sırasında sunucu hatası oluştu.',
    });
  }
});

// 0.1 DÜZENLEYEN FİRMA SABİTLERİ GETİR (ERP12 FIRMASABITLERI / RAP_FIRMASABITLERI)
app.get('/api/company-info', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim' });
  }
  const activeCfg = sqlContext.getStore();
  try {
    const info = await erpQueries.getCompanyInfo();
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      sqlCloudMirror.saveCompanyInfo(activeCfg, info).catch(() => {});
    }
    res.json(info);
  } catch (err) {
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const mirroredInfo = await sqlCloudMirror.getCompanyInfo(activeCfg);
      if (mirroredInfo) {
        return res.json(mirroredInfo);
      }
    }
    res.status(500).json({ error: 'Firma bilgileri alınamadı', detail: err.message });
  }
});

// 0.2 FİRMA ÖZEL LOGOSU GETİR / KAYDET VE KURUMSAL TEKLİFLER API
app.get('/api/company-logo', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ logo: null });
  }
  try {
    const companyCode = String(req.query.company || req.query.companyCode || sqlContext.getStore()?.companyCode || '01')
      .trim()
      .toUpperCase();
    const logo = await erpQueries.getCompanyLogo(companyCode);
    res.json({ success: true, logo });
  } catch {
    res.json({ success: true, logo: null });
  }
});

app.post('/api/company-logo', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ success: false, error: 'Yetkisiz erişim' });
  }
  try {
    const companyCode = String(req.body?.companyCode || sqlContext.getStore()?.companyCode || '01')
      .trim()
      .toUpperCase();
    const logo = String(req.body?.logo || '');
    if (logo.length > 3 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: 'Logo boyutu çok büyük.' });
    }
    await erpQueries.saveCompanyLogo(companyCode, logo);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function isSqlConnectivityError(err) {
  const msg = String(err?.message || '').toLowerCase();
  const code = String(err?.code || '').toUpperCase();
  if (
    code === 'ETIMEOUT' ||
    code === 'ESOCKET' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ENOTFOUND' ||
    code === 'EHOSTUNREACH'
  ) {
    return true;
  }
  return (
    msg.includes('failed to connect') ||
    msg.includes('tcp bağlantısı kurulamadı') ||
    msg.includes('connection lost') ||
    msg.includes('socket hang up') ||
    msg.includes('timeout') ||
    msg.includes('zaman aşımı') ||
    msg.includes('enotfound') ||
    msg.includes('econnrefused') ||
    msg.includes('relay')
  );
}

app.get('/api/quotes', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ quotes: [] });
  }
  try {
    const companyCode = String(req.query.company || req.query.companyCode || sqlContext.getStore()?.companyCode || '')
      .trim()
      .toUpperCase();
    const quotes = await erpQueries.getQuotes(companyCode);
    res.json({ success: true, quotes });
  } catch (err) {
    res.status(503).json({ success: false, error: err.message, quotes: null });
  }
});

app.post('/api/quotes', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ success: false, error: 'Yetkisiz erişim' });
  }
  try {
    const quote = req.body?.quote;
    if (!quote || !quote.quoteNo) {
      return res.status(400).json({ success: false, error: 'Geçersiz teklif verisi.' });
    }
    const qActor = await resolveRequestActor(req, quote.companyCode);
    if (isPlaceholderRepValue(quote.salesRepCode) && qActor.repCode) {
      quote.salesRepCode = qActor.repCode;
    }
    if (isPlaceholderRepValue(quote.preparedBy) && qActor.fullName) {
      quote.preparedBy = qActor.fullName;
    }
    const result = await withFastCloudTimeout(
      () => erpQueries.upsertQuote(quote),
      8500
    );
    console.log(
      `✅ Verilen Teklif ERP12'ye İşlendi (SIPARIS_TURU=3): ${result.erpDocNo || quote.quoteNo} (Cari: ${quote.customerName || quote.customerCode || '-'})`
    );

    broadcastNotification({
      id: 'notif-quote-' + Date.now(),
      type: 'new_order',
      title: '📋 Verilen Teklif ERP12\'ye İşlendi',
      message: `${quote.customerName || quote.customerCode} için ${quote.quoteNo} numaralı teklif ERP12 sistemine kaydedildi.`,
      orderDocNo: result.erpDocNo || quote.quoteNo,
      amount: quote.grandTotal,
      customerName: quote.customerName || quote.customerCode,
      timestamp: new Date().toISOString(),
      read: false,
    });

    res.json(result);
  } catch (err) {
    const activeCfg = sqlContext.getStore();
    if (isSqlConnectivityError(err) && sqlCloudMirror.isRemoteMirrorable(activeCfg) && req.body?.quote) {
      const queued = await sqlCloudMirror.enqueueOutboxItem(activeCfg, {
        type: 'quote',
        payload: { quote: req.body.quote },
      });
      if (queued) {
        return res.json({
          success: true,
          queuedForSqlBridge: true,
          quoteNo: req.body.quote.quoteNo,
          erpDocNo: req.body.quote.quoteNo,
        });
      }
    }
    console.error('Teklif ERP12 kayıt hatası:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/quotes/:quoteNo', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ success: false, error: 'Yetkisiz erişim' });
  }
  try {
    const companyCode = String(req.query.company || req.query.companyCode || sqlContext.getStore()?.companyCode || '')
      .trim()
      .toUpperCase();
    await erpQueries.deleteQuote(companyCode, req.params.quoteNo);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 0. CANLI BİLDİRİM AKIŞI (Server-Sent Events - SSE)
app.get('/api/notifications/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders?.();

  const companyCode = String(req.query.company || req.query.companyCode || '')
    .trim()
    .toUpperCase();
  const client = { id: Date.now(), companyCode, res };
  sseClients.add(client);
  console.log(`🔌 Yeni bildirim abonesi bağlandı (Aktif abone sayısı: ${sseClients.size})`);

  // İlk bağlantı el sıkışması
  res.write(`data: ${JSON.stringify({
    type: 'connected',
    message: 'Canlı bildirim servisine başarıyla bağlandı.',
    timestamp: new Date().toISOString(),
  })}\n\n`);

  // Soket zaman aşımını önlemek için 25 saniyede bir heartbeat pingi
  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(client);
    console.log(`🔌 Bildirim abonesi ayrıldı (Kalan abone sayısı: ${sseClients.size})`);
  });
});

// 1. CARİ LİSTESİ VE BAKİYELERİ GETİR
app.get('/api/customers', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim' });
  }
  const start = Date.now();
  const activeCfg = sqlContext.getStore();
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  try {
    const salesRepCode = req.query.rep;
    const customers = await withFastCloudTimeout(
      () => erpQueries.getCustomers(salesRepCode, forceRefresh),
      6500
    );
    if (!process.env.VERCEL && sqlCloudMirror.isRemoteMirrorable(activeCfg) && Array.isArray(customers)) {
      sqlCloudMirror.saveCustomers(activeCfg, customers).catch(() => {});
    }
    res.json(customers);
    console.log(`⚡ [API] GET /api/customers - ${customers.length} cari teslim edildi (${Date.now() - start}ms)`);
  } catch (err) {
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const mirroredCustomers = await sqlCloudMirror.getCustomers(activeCfg);
      if (mirroredCustomers) {
        console.log(`☁️ [Bulut Köprüsü] GET /api/customers - ${mirroredCustomers.length} cari teslim edildi`);
        return res.json(mirroredCustomers);
      }
    }
    console.error('Cari çekme hatası:', err.message);
    res.status(500).json({ error: 'Cariler alınamadı', detail: err.message });
  }
});

// 1.0B ERP12 TANIMLI PERSONEL RUTLARI (Ayarlar -> Araçta Satış -> Rut / CARI_ROOT & CARI_ROOT_CARI)
app.get('/api/erp-routes', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim' });
  }
  const start = Date.now();
  const activeCfg = sqlContext.getStore();
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  try {
    const routes = await withFastCloudTimeout(
      () => erpQueries.getErpRoutes(forceRefresh),
      6500
    );
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg) && Array.isArray(routes)) {
      sqlCloudMirror.saveErpRoutes(activeCfg, routes).catch(() => {});
    }
    res.json({ success: true, routes });
    console.log(
      `⚡ [API] GET /api/erp-routes - ${routes.length} rut teslim edildi (${Date.now() - start}ms)`
    );
  } catch (err) {
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const mirroredRoutes = await sqlCloudMirror.getErpRoutes(activeCfg);
      if (mirroredRoutes) {
        console.log(
          `☁️ [Bulut Köprüsü] GET /api/erp-routes - ${mirroredRoutes.length} rut teslim edildi`
        );
        return res.json({ success: true, routes: mirroredRoutes });
      }
    }
    console.error('ERP12 Rut çekme hatası:', err.message);
    res.status(500).json({ error: 'ERP12 rut tanımları alınamadı', detail: err.message });
  }
});

// 1.1 CARİ HESAP EKSTRESİ GETİR (CANLI ERP12 HAREKETLERİ)
app.get('/api/customers/:idOrCode/statement', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim' });
  }
  const activeCfg = sqlContext.getStore();
  try {
    const { idOrCode } = req.params;
    const { startDate, endDate } = req.query;
    console.log(`🔍 [Ekstre Talebi] idOrCode: ${idOrCode}`);
    const statement = await erpQueries.getCustomerStatement(idOrCode, startDate, endDate);
    console.log(`🔍 [Ekstre Sonuç] Cust: ${statement.customer?.name}, Moves: ${statement.movements?.length}`);
    if (!statement.customer) {
      return res.status(404).json({ error: 'Müşteri ERP12 sisteminde bulunamadı' });
    }
    res.json(statement);
  } catch (err) {
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const mirrored = await sqlCloudMirror.getCustomers(activeCfg);
      const paramUpper = String(req.params.idOrCode || '').trim().toUpperCase();
      const found = mirrored?.find(
        (c) =>
          String(c.id).toUpperCase() === paramUpper ||
          String(c.code).toUpperCase() === paramUpper
      );
      if (found) {
        const bal = Number(found.balance || 0);
        return res.json({
          customer: {
            id: String(found.id),
            code: String(found.code),
            name: String(found.name),
            address: found.address || '',
            phone: found.phone || '',
            taxOffice: found.taxOffice || '',
            taxNumber: found.taxNumber || '',
            balance: bal,
          },
          movements: bal !== 0
            ? [
                {
                  id: `mirror-bal-${found.id}`,
                  date: new Date().toISOString().slice(0, 10),
                  time: '',
                  docNo: 'DEVİR-BAKİYE',
                  transactionType: 'Güncel Cari Bakiye (Bulut Aynası)',
                  description: 'ERP12 senkronize güncel bakiye özeti',
                  debit: bal > 0 ? bal : 0,
                  credit: bal < 0 ? Math.abs(bal) : 0,
                  balance: bal,
                },
              ]
            : [],
          summary: {
            totalDebit: bal > 0 ? bal : 0,
            totalCredit: bal < 0 ? Math.abs(bal) : 0,
            closingBalance: bal,
          },
        });
      }
    }
    console.error('Cari ekstre çekme hatası:', err.message);
    res.status(500).json({ error: 'Cari ekstre alınamadı', detail: err.message });
  }
});

// 1.2 CARİ GEÇMİŞ YILLAR DAHİL TÜM ÜRÜN VE İŞLEM DETAYLARI
app.get('/api/customers/:idOrCode/history', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim' });
  }
  const start = Date.now();
  const activeCfg = sqlContext.getStore();
  try {
    const { idOrCode } = req.params;
    const history = await erpQueries.getCustomerHistory(idOrCode);
    if (!history.customer) {
      return res.status(404).json({ error: 'Müşteri ERP12 sisteminde bulunamadı' });
    }
    console.log(`⚡ [API] GET /api/customers/${idOrCode}/history - ${history.items.length} ürün satırı, ${history.financials.length} finans hareketi (${Date.now() - start}ms)`);
    res.json(history);
  } catch (err) {
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const mirrored = await sqlCloudMirror.getCustomers(activeCfg);
      const paramUpper = String(req.params.idOrCode || '').trim().toUpperCase();
      const found = mirrored?.find(
        (c) =>
          String(c.id).toUpperCase() === paramUpper ||
          String(c.code).toUpperCase() === paramUpper
      );
      if (found) {
        const bal = Number(found.balance || 0);
        const currentYear = new Date().getFullYear();
        return res.json({
          customer: {
            id: String(found.id),
            code: String(found.code),
            name: String(found.name),
            balance: bal,
          },
          years: [currentYear],
          items: [],
          financials:
            bal !== 0
              ? [
                  {
                    id: `mirror-fin-${found.id}`,
                    year: currentYear,
                    date: new Date().toISOString().slice(0, 10),
                    time: '',
                    docNo: 'GÜNCEL-BAKİYE',
                    transactionType: 'Cari Bakiye Özeti',
                    description: 'ERP12 senkronize güncel cari bakiye',
                    debit: bal > 0 ? bal : 0,
                    credit: bal < 0 ? Math.abs(bal) : 0,
                  },
                ]
              : [],
        });
      }
    }
    console.error('Cari geçmiş detayları hatası:', err.message);
    res.status(500).json({ error: 'Cari işlem geçmişi alınamadı', detail: err.message });
  }
});

// 1.4 CARİ SATIŞ FİYAT ANLAŞMALARI LİSTESİ (CARI_ANLASMA & CARI_ANLASMA_DETAY)
app.get('/api/customer-agreements', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim' });
  }
  const activeCfg = sqlContext.getStore();
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  try {
    const agreements = await withFastCloudTimeout(
      () => erpQueries.getCustomerAgreements(forceRefresh),
      7500
    );
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      sqlCloudMirror.saveCustomerAgreements(activeCfg, agreements).catch(() => {});
    }
    res.json({ agreements });
  } catch (err) {
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const mirrored = await sqlCloudMirror.getCustomerAgreements(activeCfg);
      if (mirrored) {
        return res.json({ agreements: mirrored });
      }
    }
    console.error('Cari anlaşmaları çekme hatası:', err.message);
    res.status(500).json({ error: 'Cari anlaşmaları alınamadı', detail: err.message });
  }
});

// 2. STOK LİSTESİ VE GÜNCEL MEVCUTLARI GETİR
app.get('/api/products', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim' });
  }
  const start = Date.now();
  const activeCfg = sqlContext.getStore();
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  try {
    const products = await withFastCloudTimeout(
      () => erpQueries.getProducts(forceRefresh),
      7500
    );
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      sqlCloudMirror.saveProducts(activeCfg, products).catch(() => {});
    }
    res.json(products);
    console.log(`⚡ [API] GET /api/products - ${products.length} ürün teslim edildi (${Date.now() - start}ms)`);
  } catch (err) {
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const mirroredProducts = await sqlCloudMirror.getProducts(activeCfg);
      if (mirroredProducts) {
        console.log(`☁️ [Bulut Köprüsü] GET /api/products - ${mirroredProducts.length} ürün teslim edildi`);
        return res.json(mirroredProducts);
      }
    }
    console.error('Stok çekme hatası:', err.message);
    res.status(500).json({ error: 'Stoklar alınamadı', detail: err.message });
  }
});

// 2.0.0B ETİKET GÖNDERİMİ (ERP12 Belgesi Oluşturmadan Doğrudan SQL dbo.ETIKET Tablosuna Yazar)
app.post('/api/etiket', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ success: false, error: 'Yetkisiz etiket gönderim isteği' });
  }
  try {
    const body = req.body || {};
    const quantity = Math.min(500, Math.max(1, Math.round(Number(body.quantity) || 1)));
    const result = await erpQueries.insertProductLabels({
      productId: body.productId,
      productCode: body.productCode,
      barcode: body.barcode,
      productName: body.productName,
      category: body.category,
      unit: body.unit,
      unitPrice: body.unitPrice,
      vatRate: body.vatRate,
      stockQuantity: body.stockQuantity,
      quantity,
      locationName: body.locationName,
    });
    console.log(
      `🏷️ [API] POST /api/etiket - "${result.productName}" (${result.barcode || result.productCode}) için ${result.insertedCount} adet etiket SQL ETIKET tablosuna yazıldı`
    );
    return res.json(result);
  } catch (err) {
    console.error('Etiket SQL yazma hatası:', err.message);
    return res.status(500).json({
      success: false,
      error: 'Etiket SQL tablosuna yazılamadı',
      detail: err.message,
    });
  }
});

// 2.0.1 ERP12 RESIM TABLOSUNDAN ÜRÜN GÖRSELİ SUNUMU (PK_RESIM / R.IDX CLUSTERED SEEK + MOBİL KÜÇÜLTME İLE ~6-10 KB ANINDA TESLİM)
app.get('/api/products/erp-image/:idOrCode', async (req, res) => {
  const { idOrCode } = req.params;
  const code = String(req.query.code || '').trim();
  const idx = String(req.query.idx ?? '').trim();
  const ver = String(req.query.v || '').trim();
  const reqWidth = Number(req.query.w) || 240;
  const dbQuery = String(req.query.db || '').trim().toUpperCase();

  let activeCfg = sqlContext.getStore();

  // Eğer <img> etiketi ile doğrudan çağrıldıysa ve t token yoksa, db adına veya firma kök adına göre bulut kayıt defterinden SQL bilgisini bul
  if ((!activeCfg || !activeCfg.sqlHost) && dbQuery) {
    try {
      const reg = await cloudRegistry.getFullRegistry();
      const profiles = reg?.profiles || [];
      const dbBasePrefix = dbQuery
        .replace(/[_-]?(20\d{2}|B\d+B|V\d+|\d+)$/i, '')
        .trim();

      const matchedProfile =
        profiles.find(
          (p) =>
            String(p.sqlDatabase || '').trim().toUpperCase() === dbQuery ||
            String(p.code || '').trim().toUpperCase() === dbQuery
        ) ||
        (dbBasePrefix.length >= 4
          ? profiles.find((p) => {
              const pDb = String(p.sqlDatabase || '').trim().toUpperCase();
              const pCode = String(p.code || '').trim().toUpperCase();
              return pDb.startsWith(dbBasePrefix) || pCode.startsWith(dbBasePrefix);
            })
          : null);

      if (matchedProfile && matchedProfile.sqlHost) {
        activeCfg = {
          sqlHost: matchedProfile.sqlHost,
          sqlPort: matchedProfile.sqlPort || '1433',
          sqlDatabase: matchedProfile.sqlDatabase || dbQuery,
          sqlUser: matchedProfile.sqlUser,
          sqlPassword: matchedProfile.sqlPassword,
        };
      }
    } catch {
      // ignore registry lookup error
    }
  }

  const sendImageBuffer = (imgObj) => {
    res.setHeader('Content-Type', imgObj.contentType || 'image/jpeg');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader(
      'Cache-Control',
      'public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable'
    );
    return res.send(imgObj.buffer);
  };

  const runFetch = async () => {
    // 1. Bulut (Vercel) ortamında önce hızlı Bulut Aynasını (IDX + versiyon eşleşmesiyle) ve Tek-Atım Tünel Köprüsünü kullan
    if (process.env.VERCEL && sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      try {
        const fastMirrored = await sqlCloudMirror.getProductImage(activeCfg, idOrCode, code, idx, ver);
        if (fastMirrored?.buffer) {
          return sendImageBuffer(fastMirrored);
        }
      } catch {
        // continue to fast image relay
      }

      try {
        const relayedImg = await sqlCloudRelay.remoteGetProductImage(activeCfg, {
          idOrCode,
          code,
          idx,
          w: reqWidth,
          v: ver,
        });
        if (relayedImg?.buffer) {
          sqlCloudMirror
            .saveProductImage(activeCfg, idOrCode, relayedImg, code)
            .catch(() => {});
          return sendImageBuffer(relayedImg);
        }
        if (relayedImg?.link && /^https?:\/\//i.test(relayedImg.link)) {
          return res.redirect(302, relayedImg.link);
        }
      } catch {
        // continue to fallback
      }
    }

    // 2. Canlı SQL Bellek Önbelleği (0ms) veya PK_RESIM Clustered Index Seek + Mobil Sıkıştırma (~25ms, ~6-10 KB)
    try {
      const img = await erpQueries.getProductErpImage(idOrCode, code, idx, reqWidth, ver);
      if (img?.buffer) {
        if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
          sqlCloudMirror
            .saveProductImage(activeCfg, img.stokId || idOrCode, img, code || img.productCode)
            .catch(() => {});
        }
        return sendImageBuffer(img);
      }
      if (img?.link && /^https?:\/\//i.test(img.link)) {
        return res.redirect(302, img.link);
      }
    } catch (sqlErr) {
      console.warn(`⚠️ Görsel okuma uyarısı (${idOrCode} / ${code}):`, sqlErr.message);
    }

    // 3. Yedek Bulut Aynası kontrolü
    if (!process.env.VERCEL && sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      try {
        const mirroredImg = await sqlCloudMirror.getProductImage(activeCfg, idOrCode, code, idx, ver);
        if (mirroredImg?.buffer) {
          return sendImageBuffer(mirroredImg);
        }
      } catch {
        // ignore mirror fallback error
      }
    }

    return res.status(404).end();
  };

  if (activeCfg && activeCfg.sqlHost && !sqlContext.getStore()) {
    return sqlContext.run(activeCfg, runFetch);
  }
  return runFetch();
});

// 2.1 STOK GRUPLARI LİSTESİ (STOK_GRUP)
app.get('/api/stock-groups', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim' });
  }
  const activeCfg = sqlContext.getStore();
  try {
    const groups = await erpQueries.getStockGroups();
    if (!process.env.VERCEL && sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      sqlCloudMirror.saveStockGroups(activeCfg, groups).catch(() => {});
    }
    res.json(groups);
  } catch (err) {
    if (sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const mirroredGroups = await sqlCloudMirror.getStockGroups(activeCfg);
      if (mirroredGroups) {
        return res.json(mirroredGroups);
      }
    }
    console.error('Stok grupları hatası:', err.message);
    res.status(500).json({ error: 'Stok grupları alınamadı', detail: err.message });
  }
});

// 2.1 ÜRÜN FOTOĞRAFI YÜKLE / ÇEK & ERP12 İLE SENKRON ET
app.post('/api/products/:idOrCode/image', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz işlem isteği' });
  }
  try {
    const { idOrCode } = req.params;
    const { image, code } = req.body;
    const targetCode = code || idOrCode;
    const activeCfg = sqlContext.getStore();
    const activeDbName = activeCfg?.sqlDatabase || activeCfg?.database || '';

    if (!image) {
      return res.status(400).json({ error: 'Görsel verisi (base64) zorunludur' });
    }

    const saveResult = await imageService.saveProductImage(targetCode, image, activeDbName);
    erpQueries.invalidateProductCache();

    broadcastNotification({
      id: 'notif-img-' + Date.now(),
      type: 'product_image_updated',
      title: '📸 Ürün Görseli Güncellendi',
      message: `${targetCode} kodlu ürünün fotoğrafı güncellendi ve ERP12 sistemine kaydedildi.`,
      productCode: targetCode,
      imageUrl: saveResult.imageUrl,
      timestamp: new Date().toISOString(),
    });

    res.json(saveResult);
  } catch (err) {
    console.error('Ürün fotoğrafı yükleme hatası:', err.message);
    res.status(500).json({ error: 'Fotoğraf kaydedilemedi', detail: err.message });
  }
});

// 2.2 ÜRÜN FOTOĞRAFINI SİL
app.delete('/api/products/:idOrCode/image', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz işlem isteği' });
  }
  try {
    const { idOrCode } = req.params;
    const { code } = req.query;
    const targetCode = code || idOrCode;
    const activeCfg = sqlContext.getStore();
    const activeDbName = activeCfg?.sqlDatabase || activeCfg?.database || '';

    imageService.deleteProductImage(targetCode, activeDbName);
    erpQueries.invalidateProductCache();

    broadcastNotification({
      id: 'notif-img-del-' + Date.now(),
      type: 'product_image_deleted',
      title: '🗑️ Ürün Görseli Kaldırıldı',
      message: `${targetCode} kodlu ürünün fotoğrafı kaldırıldı.`,
      productCode: targetCode,
      timestamp: new Date().toISOString(),
    });

    res.json({ success: true, message: 'Görsel başarıyla silindi' });
  } catch (err) {
    console.error('Ürün fotoğrafı silme hatası:', err.message);
    res.status(500).json({ error: 'Fotoğraf silinemedi', detail: err.message });
  }
});

// 3.0 MOBİL PLASİYER ÜZERİNDEN OLUŞTURULAN SİPARİŞ / FİŞ / FATURALARI SİPARİŞ HAVUZUNA ÇEK
app.get('/api/orders', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ orders: [] });
  }
  try {
    const orders = await erpQueries.getOrders();
    res.json({ orders });
  } catch (err) {
    console.error('Sipariş listesi çekme hatası:', err.message);
    res.status(503).json({ error: err.message, orders: null });
  }
});

// 3. MOBİLDEN GELEN SİPARİŞİ ERP12'YE KAYDET & CANLI BİLDİRİM GÖNDER
app.post('/api/orders', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz sipariş isteği' });
  }
  try {
    const { companyCode, period, order } = req.body;
    const isDirectErpDoc =
      order?.documentType === 'receipt' || order?.documentType === 'invoice';
    if (
      !order ||
      (!order.customerCode && !isDirectErpDoc) ||
      !order.items ||
      order.items.length === 0
    ) {
      return res.status(400).json({ error: 'Geçersiz sipariş verisi' });
    }

    const ordActor = await resolveRequestActor(req, companyCode);
    if (isPlaceholderRepValue(order.salesRepCode) && ordActor.repCode) {
      order.salesRepCode = ordActor.repCode;
    }
    if (isPlaceholderRepValue(order.salesRepName) && ordActor.fullName) {
      order.salesRepName = ordActor.fullName;
    }
    if (!order.actorRole && ordActor.accountRole) {
      order.actorRole = ordActor.accountRole;
    }

    const result = await withFastCloudTimeout(
      () => erpQueries.createOrder({ companyCode, period, order }),
      8500
    );
    const docLabel =
      order.documentType === 'receipt'
        ? 'Satış Fişi'
        : order.documentType === 'invoice'
        ? 'Satış Faturası'
        : 'Sipariş';
    console.log(`✅ Yeni ${docLabel} ERP12'ye Yazıldı: ${result.docNo} (Cari: ${order.customerCode})`);
    
    // Kampanya kazancı mesajı
    let campaignText = '';
    if (order.totalCampaignSavings && order.totalCampaignSavings > 0) {
      campaignText = ` (🎁 ${order.totalCampaignSavings.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺ Kampanya İndirimi)`;
    }

    // Tüm bağlı yetkili ve plasiyer ekranlarına anlık bildirim fırlat
    broadcastNotification({
      id: 'notif-order-' + Date.now(),
      type: 'new_order',
      title: `🔔 Yeni ${docLabel} Oluşturuldu!`,
      message: `${order.customerName || order.customerCode} için ${order.grandTotal?.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺ tutarında ${docLabel.toLowerCase()} sisteme düştü${campaignText}.`,
      orderDocNo: result.docNo,
      orderTempId: order.tempId,
      amount: order.grandTotal,
      customerName: order.customerName || order.customerCode,
      timestamp: new Date().toISOString(),
      read: false,
    });

    res.json({
      success: true,
      docNo: result.docNo,
      message: `${docLabel} ERP12 sistemine aktarıldı.`,
    });
  } catch (err) {
    const activeCfg = sqlContext.getStore();
    if (isSqlConnectivityError(err) && sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const queued = await sqlCloudMirror.enqueueOutboxItem(activeCfg, {
        type: 'order',
        payload: req.body,
      });
      if (queued) {
        const tempDocNo =
          req.body?.order?.tempId || `BLT-${Date.now().toString().slice(-6)}`;
        return res.json({
          success: true,
          queuedForSqlBridge: true,
          docNo: tempDocNo,
          message: 'Sipariş bulut köprüsüne kaydedildi ve ERP12 SQL sunucusuna aktarılıyor.',
        });
      }
    }
    console.error('Sipariş kaydetme hatası:', err.message);
    res.status(500).json({ error: 'Sipariş ERP12 veritabanına yazılamadı', detail: err.message });
  }
});

// 3.1 YETKİLİ KULLANICI TARAFINDAN MEVCUT FİŞ VEYA FATURAYI GÜNCELLE
app.put('/api/orders/:docNo', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz belge düzenleme isteği' });
  }
  try {
    const { docNo } = req.params;
    const { companyCode, order } = req.body || {};

    if (!order || !Array.isArray(order.items) || order.items.length === 0) {
      return res.status(400).json({ error: 'Geçersiz belge verisi (En az 1 ürün kalemi zorunludur)' });
    }

    // Yetki kontrolü: Sadece Yönetici (admin / Firma Yetkilisi) veya Yöneticinin yetki verdiği Plasiyer düzenleyebilir
    const targetCompany = String(companyCode || sqlContext.getStore()?.companyCode || '').trim().toUpperCase();
    const authCheck = await verifyFirmOrAdminAuth(req, targetCompany || undefined);
    let hasEditPermission = Boolean(
      authCheck.isAdmin || authCheck.isCompanyManager || authCheck.canEditDocs
    );

    if (!hasEditPermission && authCheck.authorized && authCheck.repCode) {
      try {
        const sqlAccs = await erpQueries.getPlasiyerAccounts(targetCompany);
        const matchedSql = sqlAccs.find(
          (a) => String(a.repCode || '').toUpperCase() === String(authCheck.repCode || '').toUpperCase()
        );
        if (matchedSql && (matchedSql.accountRole === 'manager' || matchedSql.canEditDocs)) {
          hasEditPermission = true;
        }
      } catch {
        // ignore sql permission lookup fallback error
      }
    }

    if (!hasEditPermission) {
      return res.status(403).json({
        error: 'Fiş ve Fatura düzenleme yetkiniz bulunmamaktadır. Yöneticinizden yetki talep ediniz.',
      });
    }

    const updActor = await resolveRequestActor(req, targetCompany);
    if (isPlaceholderRepValue(order.salesRepCode) && updActor.repCode) {
      order.salesRepCode = updActor.repCode;
    }
    if (isPlaceholderRepValue(order.salesRepName) && updActor.fullName) {
      order.salesRepName = updActor.fullName;
    }

    const result = await withFastCloudTimeout(
      () => erpQueries.updateErpDocument({ docNo, order, companyCode: targetCompany }),
      10000
    );

    const docLabel = order.documentType === 'invoice' ? 'Satış Faturası' : 'Satış Fişi';
    broadcastNotification({
      id: 'notif-doc-upd-' + Date.now(),
      type: 'new_order',
      title: `✏️ ${docLabel} Güncellendi`,
      message: `${result.docNo} nolu ${docLabel.toLowerCase()} güncellendi (Yeni Tutar: ${result.grandTotal.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺).`,
      orderDocNo: result.docNo,
      amount: result.grandTotal,
      customerName: order.customerName || order.customerCode,
      timestamp: new Date().toISOString(),
      read: false,
    });

    return res.json({
      success: true,
      docNo: result.docNo,
      subtotal: result.subtotal,
      totalDiscount: result.totalDiscount,
      totalVat: result.totalVat,
      grandTotal: result.grandTotal,
      message: `${docLabel} ERP12 veritabanında güncellendi.`,
    });
  } catch (err) {
    console.error('Belge güncelleme hatası:', err.message);
    return res.status(500).json({
      error: err.message || 'Fiş veya fatura ERP12 veritabanında güncellenemedi.',
      detail: err.message,
    });
  }
});

// 4. MOBİLDEN GELEN TAHSİLATI ERP12'YE KAYDET & CANLI BİLDİRİM GÖNDER
app.post('/api/collections', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz tahsilat isteği' });
  }
  try {
    const { companyCode, period, collection } = req.body;
    if (!collection || !collection.customerCode || !collection.amount || collection.amount <= 0) {
      return res.status(400).json({ error: 'Geçersiz tahsilat verisi (Cari veya tutar eksik)' });
    }

    const colActor = await resolveRequestActor(req, companyCode);
    if (isPlaceholderRepValue(collection.salesRepCode) && colActor.repCode) {
      collection.salesRepCode = colActor.repCode;
    }
    if (isPlaceholderRepValue(collection.salesRepName) && colActor.fullName) {
      collection.salesRepName = colActor.fullName;
    }

    const result = await withFastCloudTimeout(
      () => erpQueries.createCollection({ companyCode, period, collection }),
      8500
    );
    console.log(`💵 Yeni Tahsilat ERP12'ye Yazıldı: ${result.docNo} (Cari: ${collection.customerCode}, Tutar: ${collection.amount} ₺, Yöntem: ${collection.paymentMethod})`);

    // Anlık bildirim yayınla
    const methodNames = {
      nakit: 'Nakit',
      kredi_karti: 'Kredi Kartı/POS',
      havale: 'Havale/EFT',
      cek: 'Müşteri Çeki',
    };
    broadcastNotification({
      id: 'notif-col-' + Date.now(),
      type: 'new_collection',
      title: '💵 Yeni Saha Tahsilatı!',
      message: `${collection.customerCode} carisinden ${collection.amount?.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺ tahsilat alındı (${methodNames[collection.paymentMethod] || collection.paymentMethod}).`,
      amount: collection.amount,
      customerName: collection.customerCode,
      timestamp: new Date().toISOString(),
      read: false,
    });

    res.json({
      success: true,
      docNo: result.docNo,
      message: 'Tahsilat ERP12 sistemine aktarıldı.',
    });
  } catch (err) {
    const activeCfg = sqlContext.getStore();
    if (isSqlConnectivityError(err) && sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const queued = await sqlCloudMirror.enqueueOutboxItem(activeCfg, {
        type: 'collection',
        payload: req.body,
      });
      if (queued) {
        const tempDocNo =
          req.body?.collection?.receiptNo ||
          req.body?.collection?.tempId ||
          `THS-${Date.now().toString().slice(-6)}`;
        return res.json({
          success: true,
          queuedForSqlBridge: true,
          docNo: tempDocNo,
          message: 'Tahsilat bulut köprüsüne kaydedildi ve ERP12 SQL sunucusuna aktarılıyor.',
        });
      }
    }
    console.error('Tahsilat kaydetme hatası:', err.message);
    res.status(500).json({ error: 'Tahsilat ERP12 veritabanına yazılamadı', detail: err.message });
  }
});

// 4.1 ERP12 AKTİF BANKALAR VE POS KARTLARI (BANKA + BANKA_POS) LİSTESİ
app.get('/api/bank-pos-cards', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ posCards: [] });
  }
  try {
    const posCards = await erpQueries.getBankPosCards();
    res.json({ posCards });
  } catch (err) {
    console.error('Banka POS kartları çekme hatası:', err.message);
    res.json({ posCards: [] });
  }
});

// 5. SİPARİŞİ ERP12'DE ONAYLA & FATURALAŞTIRMA SEVKİ YAP
app.post('/api/orders/:docNo/invoice', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz faturalaştırma isteği' });
  }
  try {
    const { docNo } = req.params;
    const { invoiceNo, notes, companyCode } = req.body || {};
    const invActor = await resolveRequestActor(req, companyCode);

    const result = await erpQueries.invoiceOrder({
      docNo,
      invoiceNo,
      notes,
      companyCode,
      actorRepCode: invActor.repCode,
      actorRepName: invActor.fullName,
    });
    console.log(`📄 Sipariş ERP12'de Onaylandı & Faturalaştırıldı: ${docNo} (Fatura: ${result.invoiceNo})`);

    // Yetkililere bildirim fırlat
    broadcastNotification({
      id: 'notif-inv-' + Date.now(),
      type: 'order_invoiced',
      title: '📄 Sipariş Faturalaştırıldı',
      message: `${docNo} nolu sipariş ERP12 üzerinde onaylandı ve faturalandırıldı (${result.invoiceNo || 'Seri No Atandı'}).`,
      orderDocNo: docNo,
      timestamp: new Date().toISOString(),
      read: false,
    });

    res.json({
      success: true,
      docNo: result.docNo,
      invoiceNo: result.invoiceNo,
      message: 'Sipariş ERP12 üzerinde onaylandı ve faturaya sevk edildi.',
    });
  } catch (err) {
    console.error('Faturalaştırma hatası:', err.message);
    res.status(500).json({ error: 'Faturalaştırma işlemi yapılamadı', detail: err.message });
  }
});

// 6. MOBİLDEN GELEN İADE & DEĞİŞİM FİŞİNİ ERP12'YE KAYDET & CANLI BİLDİRİM GÖNDER
app.post('/api/returns', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz iade isteği' });
  }
  try {
    const { companyCode, period, returnRecord } = req.body;
    if (!returnRecord || !returnRecord.customerCode || !returnRecord.grandTotal || returnRecord.grandTotal <= 0) {
      return res.status(400).json({ error: 'Geçersiz iade verisi (Cari veya iade tutarı eksik)' });
    }

    const retActor = await resolveRequestActor(req, companyCode);
    if (isPlaceholderRepValue(returnRecord.salesRepCode) && retActor.repCode) {
      returnRecord.salesRepCode = retActor.repCode;
    }
    if (isPlaceholderRepValue(returnRecord.salesRepName) && retActor.fullName) {
      returnRecord.salesRepName = retActor.fullName;
    }

    const result = await withFastCloudTimeout(
      () => erpQueries.createReturn({ companyCode, period, returnRecord }),
      8500
    );
    console.log(`📦 Yeni İade Fişi ERP12'ye Yazıldı: ${result.docNo} (Cari: ${returnRecord.customerCode}, Tutar: ${returnRecord.grandTotal} ₺)`);

    // Yetkililere bildirim fırlat
    broadcastNotification({
      id: 'notif-ret-' + Date.now(),
      type: 'new_return',
      title: '📦 Yeni Saha İade Fişi!',
      message: `${returnRecord.customerName || returnRecord.customerCode} carisinden ${returnRecord.grandTotal?.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺ tutarında iade fişi kesildi.`,
      amount: returnRecord.grandTotal,
      customerName: returnRecord.customerName || returnRecord.customerCode,
      timestamp: new Date().toISOString(),
      read: false,
    });

    res.json({
      success: true,
      docNo: result.docNo,
      message: 'İade fişi ERP12 sistemine aktarıldı.',
    });
  } catch (err) {
    const activeCfg = sqlContext.getStore();
    if (isSqlConnectivityError(err) && sqlCloudMirror.isRemoteMirrorable(activeCfg)) {
      const queued = await sqlCloudMirror.enqueueOutboxItem(activeCfg, {
        type: 'return',
        payload: req.body,
      });
      if (queued) {
        const tempDocNo =
          req.body?.returnRecord?.receiptNo ||
          req.body?.returnRecord?.tempId ||
          `IAD-${Date.now().toString().slice(-6)}`;
        return res.json({
          success: true,
          queuedForSqlBridge: true,
          docNo: tempDocNo,
          message: 'İade fişi bulut köprüsüne kaydedildi ve ERP12 SQL sunucusuna aktarılıyor.',
        });
      }
    }
    console.error('İade kaydetme hatası:', err.message);
    res.status(500).json({ error: 'İade fişi ERP12 veritabanına yazılamadı', detail: err.message });
  }
});

// 7. AKTİF KAMPANYALARI LİSTELE
app.get('/api/campaigns', (req, res) => {
  const campaigns = [
    {
      id: 'camp-1',
      code: 'CAMP-001',
      title: '10 Alana 1 Bedelsiz Çaykur!',
      description: '10 paket Çaykur Rize Turist Çay 1000g alımına 1 paket Bedelsiz hediye!',
      type: 'quantity_gift',
      targetProductCode: 'STK-001',
      targetProductName: 'Çaykur Rize Turist Çay 1000g',
      minQuantity: 10,
      rewardProductCode: 'STK-001',
      rewardProductName: 'Çaykur Rize Turist Çay 1000g',
      rewardQuantity: 1,
      badgeText: '10+1 Bedelsiz',
      badgeColor: 'bg-emerald-500',
      isActive: true,
    },
    {
      id: 'camp-2',
      code: 'CAMP-002',
      title: '5.000 ₺ Üzerine Anında %5 Ciro İndirimi',
      description: 'Sepet toplamı 5.000 ₺ ve üzeri olan tüm toptan siparişlerde fatura altı net %5 ekstra indirim uygulanır.',
      type: 'cart_threshold_discount',
      thresholdAmount: 5000,
      discountPercent: 5,
      badgeText: '%5 İndirim',
      badgeColor: 'bg-amber-500',
      isActive: true,
    },
    {
      id: 'camp-3',
      code: 'CAMP-003',
      title: '5 Koli Sıvı Yağ Alana 1 Koli Barilla Makarna Hediye',
      description: '5 koli Yudum Ayçiçek Yağı 5L siparişine 1 koli Barilla Burgu Makarna (500gx20) hediye!',
      type: 'cross_product_gift',
      targetProductCode: 'STK-002',
      targetProductName: 'Yudum Ayçiçek Yağı 5L',
      minQuantity: 5,
      rewardProductCode: 'STK-004',
      rewardProductName: 'Barilla Burgu Makarna 500g',
      rewardQuantity: 1,
      badgeText: 'Çapraz Promosyon',
      badgeColor: 'bg-indigo-500',
      isActive: true,
    },
  ];

  res.json({ success: true, campaigns });
});

// 7.B. ÇOKLU ARAÇ & ŞUBE (LOKASYON) LİSTESİ, LOKASYON STOKLARI VE YENİ ARAÇ/ŞUBE EKLEME
app.get('/api/locations', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim', locations: [] });
  }
  try {
    const companyCode = String(req.query.company || req.query.companyCode || '').trim().toUpperCase();
    let activeCtx = sqlContext.getStore();
    if ((!activeCtx || !activeCtx.sqlHost) && companyCode) {
      activeCtx = await cloudRegistry.findCompanyServerConfig(companyCode);
    }
    const locations =
      activeCtx && activeCtx.sqlHost
        ? await sqlContext.run(activeCtx, () => erpQueries.getLocations())
        : await erpQueries.getLocations();
    res.json({ success: true, locations });
  } catch (err) {
    console.warn('Lokasyon listesi çekme uyarısı:', err.message);
    res.status(500).json({ error: 'Lokasyon listesi alınamadı', detail: err.message });
  }
});

app.get('/api/locations/stocks', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz erişim', stocks: [] });
  }
  try {
    const companyCode = String(req.query.company || req.query.companyCode || '').trim().toUpperCase();
    const locationParam = String(req.query.location || '').trim();
    let activeCtx = sqlContext.getStore();
    if ((!activeCtx || !activeCtx.sqlHost) && companyCode) {
      activeCtx = await cloudRegistry.findCompanyServerConfig(companyCode);
    }
    const stocks =
      activeCtx && activeCtx.sqlHost
        ? await sqlContext.run(activeCtx, () => erpQueries.getLocationStocks(locationParam))
        : await erpQueries.getLocationStocks(locationParam);
    res.json({ success: true, stocks });
  } catch (err) {
    console.warn('Lokasyon stokları çekme uyarısı:', err.message);
    res.status(500).json({ error: 'Lokasyon stokları alınamadı', detail: err.message });
  }
});

app.post('/api/locations', async (req, res) => {
  if (!(await hasValidWriteAuthorization(req))) {
    return res.status(401).json({ error: 'Yetkisiz lokasyon ekleme isteği' });
  }
  try {
    const companyCode = String(req.body?.companyCode || req.query.company || '').trim().toUpperCase();
    let activeCtx = sqlContext.getStore();
    if ((!activeCtx || !activeCtx.sqlHost) && companyCode) {
      activeCtx = await cloudRegistry.findCompanyServerConfig(companyCode);
    }
    const payload = {
      name: req.body?.name,
      type: req.body?.type,
      plate: req.body?.plate,
      address: req.body?.address,
      phone: req.body?.phone,
    };
    const location =
      activeCtx && activeCtx.sqlHost
        ? await sqlContext.run(activeCtx, () => erpQueries.createLocation(payload))
        : await erpQueries.createLocation(payload);
    res.json({ success: true, location });
  } catch (err) {
    console.error('Yeni lokasyon/araç/şube ekleme hatası:', err.message);
    res.status(500).json({ error: 'Araç veya şube ERP12 veritabanına eklenemedi', detail: err.message });
  }
});

// 8. PLASİYER & FİRMA YETKİLİSİ KULLANICI YÖNETİMİ VE GİRİŞ DOĞRULAMA
const lastNativePlasiyerSyncMap = new Map();

app.get('/api/plasiyers', async (req, res) => {
  try {
    const companyCode = String(req.query.companyCode || '').trim().toUpperCase();
    const authCheck = await verifyFirmOrAdminAuth(req, companyCode || undefined);

    if (!authCheck.authorized) {
      return res.json({ success: true, accounts: [] });
    }

    const targetCompany = authCheck.isAdmin ? companyCode : authCheck.companyCode;
    const companySqlCfg = targetCompany
      ? await cloudRegistry.findCompanyServerConfig(targetCompany)
      : sqlContext.getStore();

    const now = Date.now();
    const lastSyncAt = lastNativePlasiyerSyncMap.get(targetCompany || 'DEFAULT') || 0;
    if (now - lastSyncAt > 120000) {
      lastNativePlasiyerSyncMap.set(targetCompany || 'DEFAULT', now);
      const runCtx = companySqlCfg && companySqlCfg.sqlHost ? companySqlCfg : sqlContext.getStore();
      if (runCtx && runCtx.sqlHost && targetCompany) {
        sqlContext
          .run(runCtx, () => erpQueries.getErpNativePlasiyers(targetCompany))
          .then((nativePlasiyers) => {
            if (Array.isArray(nativePlasiyers) && nativePlasiyers.length > 0) {
              return cloudRegistry.syncCompanyErpPlasiyers(targetCompany, nativePlasiyers);
            }
          })
          .catch(() => {});
      }
    }

    let sqlAccounts = [];
    const runCtx = companySqlCfg && companySqlCfg.sqlHost ? companySqlCfg : sqlContext.getStore();
    try {
      sqlAccounts =
        runCtx && runCtx.sqlHost
          ? await sqlContext.run(runCtx, () => erpQueries.getPlasiyerAccounts(targetCompany))
          : await erpQueries.getPlasiyerAccounts(targetCompany);
    } catch {
      // SQL erişimi yoksa bulut kayıtlarıyla devam et
    }

    let cloudAccounts = await cloudRegistry.getAccountsByCompany(targetCompany);
    if (sqlAccounts.length > 0 && targetCompany) {
      try {
        const lockSync = await cloudRegistry.syncDeviceLockFromSqlAccounts(
          targetCompany,
          sqlAccounts
        );
        if (Array.isArray(lockSync?.companyAccounts)) {
          cloudAccounts = lockSync.companyAccounts;
        }
        if (Array.isArray(lockSync?.toWriteBackToSql) && lockSync.toWriteBackToSql.length > 0 && runCtx?.sqlHost) {
          for (const wb of lockSync.toWriteBackToSql) {
            await sqlContext
              .run(runCtx, () => erpQueries.savePlasiyerDeviceLockState(wb))
              .catch(() => {});
          }
        }
      } catch {
        // ignore lock sync warning
      }
    }

    const mergedMap = new Map();
    for (const acc of [...sqlAccounts, ...cloudAccounts]) {
      if (!acc?.companyCode || !acc?.repCode) continue;
      const key = `${acc.companyCode.toUpperCase()}::${acc.repCode.toUpperCase()}`;
      const prev = mergedMap.get(key);
      const effRole = (acc.accountRole || prev?.accountRole) === 'manager' ? 'manager' : 'plasiyer';
      const accStamp = String(acc.deviceLockUpdatedAt || acc.boundAt || '');
      const prevStamp = String(prev?.deviceLockUpdatedAt || prev?.boundAt || '');
      const pickAccLock =
        effRole !== 'manager' &&
        (Boolean(acc.boundDeviceId || acc.revokedDeviceIds?.length || accStamp) &&
          (!prev || !prevStamp || (accStamp && accStamp >= prevStamp)));
      const resolvedBoundDeviceId =
        effRole === 'manager'
          ? undefined
          : pickAccLock
          ? acc.boundDeviceId
          : prev?.boundDeviceId ?? acc.boundDeviceId;
      const resolvedBoundDeviceLabel =
        effRole === 'manager'
          ? undefined
          : pickAccLock
          ? acc.boundDeviceLabel
          : prev?.boundDeviceLabel ?? acc.boundDeviceLabel;
      const resolvedBoundAt =
        effRole === 'manager'
          ? undefined
          : pickAccLock
          ? acc.boundAt
          : prev?.boundAt ?? acc.boundAt;
      const resolvedRevokedIds =
        effRole === 'manager'
          ? undefined
          : Array.from(
              new Set([
                ...(Array.isArray(prev?.revokedDeviceIds) ? prev.revokedDeviceIds : []),
                ...(Array.isArray(acc.revokedDeviceIds) ? acc.revokedDeviceIds : []),
              ])
            );

      mergedMap.set(key, {
        ...prev,
        ...acc,
        accountRole: effRole,
        erpAssignedRegions: acc.erpAssignedRegions || prev?.erpAssignedRegions,
        erpAssignedStockGroups: acc.erpAssignedStockGroups || prev?.erpAssignedStockGroups,
        erpForbiddenStockGroups: acc.erpForbiddenStockGroups || prev?.erpForbiddenStockGroups,
        locationName: acc.locationName || prev?.locationName,
        viewAllRoutes: Boolean(acc.viewAllRoutes ?? prev?.viewAllRoutes),
        allowedRouteRegions: acc.allowedRouteRegions ?? prev?.allowedRouteRegions,
        viewAllStocks: Boolean(acc.viewAllStocks ?? prev?.viewAllStocks),
        allowedStockGroups: acc.allowedStockGroups ?? prev?.allowedStockGroups,
        canEditDocs:
          effRole === 'manager'
            ? acc.canEditDocs ?? prev?.canEditDocs ?? true
            : Boolean(acc.canEditDocs ?? prev?.canEditDocs),
        canSellOutOfStock:
          effRole === 'manager'
            ? acc.canSellOutOfStock ?? prev?.canSellOutOfStock ?? true
            : Boolean(acc.canSellOutOfStock ?? prev?.canSellOutOfStock),
        canEditPrices:
          effRole === 'manager'
            ? acc.canEditPrices ?? prev?.canEditPrices ?? true
            : Boolean(acc.canEditPrices ?? prev?.canEditPrices),
        boundDeviceId: resolvedBoundDeviceId || undefined,
        boundDeviceLabel: resolvedBoundDeviceLabel || undefined,
        boundAt: resolvedBoundAt || undefined,
        revokedDeviceIds:
          resolvedRevokedIds && resolvedRevokedIds.length > 0 ? resolvedRevokedIds : undefined,
        deviceLockUpdatedAt: (accStamp >= prevStamp ? accStamp : prevStamp) || undefined,
      });
    }

    const allMerged = Array.from(mergedMap.values());
    const visibleAccounts =
      authCheck.isAdmin || authCheck.isCompanyManager
        ? allMerged
        : allMerged.filter((a) => a.repCode.toUpperCase() === authCheck.repCode);

    res.json({ success: true, accounts: visibleAccounts });
  } catch (err) {
    res.json({ success: true, accounts: [], warning: err.message });
  }
});

// 8.1 FİRMANIN ERP12 PERSONEL TANITIM KARTI (*** -> PERSONEL NO & ŞİFRE) KAYITLARINI BULUTA EŞİTLE
async function syncAllCompaniesErpPlasiyers() {
  try {
    const reg = await cloudRegistry.getFullRegistry();
    for (const p of reg.profiles || []) {
      if (!p?.code || !p?.sqlHost || p.serverUrl === 'demo') continue;
      const cfg = {
        sqlHost: p.sqlHost,
        sqlPort: p.sqlPort || '1433',
        sqlDatabase: p.sqlDatabase,
        sqlUser: p.sqlUser || '',
        sqlPassword: p.sqlPassword || '',
      };
      try {
        const erpPlasiyers = await sqlContext.run(cfg, () =>
          erpQueries.getErpNativePlasiyers(p.code)
        );
        await cloudRegistry.syncCompanyErpPlasiyers(p.code, erpPlasiyers);
      } catch {
        // ignore single company SQL connection warning
      }
    }
  } catch {
    // ignore
  }
}

app.post('/api/plasiyers/sync-erp', async (req, res) => {
  try {
    const companyCode = String(req.body?.companyCode || req.query?.companyCode || '').trim().toUpperCase();
    const authCheck = await verifyFirmOrAdminAuth(req, companyCode);
    if (!authCheck.authorized || (!authCheck.isAdmin && !authCheck.isCompanyManager)) {
      return res.status(403).json({
        success: false,
        error: 'Bu işlem yalnızca Yetkili Kurum veya Firma Yetkilisi tarafından yapılabilir.',
      });
    }

    if (!companyCode) {
      await syncAllCompaniesErpPlasiyers();
      const full = await cloudRegistry.getFullRegistry();
      return res.json({ success: true, accounts: full.accounts, profiles: full.profiles });
    }

    const sqlCfg =
      (req.body?.sqlConfig && req.body.sqlConfig.sqlHost ? req.body.sqlConfig : null) ||
      (await cloudRegistry.findCompanyServerConfig(companyCode)) ||
      sqlContext.getStore();

    if (!sqlCfg || !sqlCfg.sqlHost || sqlCfg.apiUrl === 'demo') {
      return res.status(400).json({
        success: false,
        error: 'İlgili firma için canlı SQL bağlantısı tanımlı değil.',
      });
    }

    const erpPlasiyers = await sqlContext.run(sqlCfg, () =>
      erpQueries.getErpNativePlasiyers(companyCode)
    );
    const synced = await cloudRegistry.syncCompanyErpPlasiyers(companyCode, erpPlasiyers);
    return res.json({
      success: true,
      syncedCount: synced.syncedCount,
      erpPlasiyers,
      companyAccounts: synced.companyAccounts,
      accounts: synced.accounts,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message || 'ERP12 Personel kartlarından plasiyerler çekilemedi.',
    });
  }
});

app.post('/api/plasiyers', async (req, res) => {
  try {
    const {
      companyCode,
      repCode,
      firstName,
      lastName,
      password,
      accountRole,
      viewAllRoutes,
      allowedRouteRegions,
      viewAllStocks,
      allowedStockGroups,
      canEditDocs,
      canSellOutOfStock,
      canEditPrices,
    } = req.body || {};
    if (!companyCode || !repCode || !password) {
      return res.status(400).json({
        success: false,
        error: 'Firma Kodu, Kullanıcı/Plasiyer Kodu ve Şifre zorunludur.',
      });
    }

    const authCheck = await verifyFirmOrAdminAuth(req, companyCode);
    if (!authCheck.authorized || (!authCheck.isAdmin && !authCheck.isCompanyManager)) {
      return res.status(403).json({
        success: false,
        error: 'Bu işlem yalnızca Yetkili Kurum veya Firma Yetkilisi tarafından yapılabilir.',
      });
    }

    const cleanRep = String(repCode).trim().toUpperCase();
    let effectiveRole;
    if (authCheck.isAdmin) {
      if (accountRole === 'manager' || accountRole === 'plasiyer') {
        effectiveRole = accountRole;
      }
    } else {
      // Firma yetkilisi kendi şifresini güncelliyorsa yetkisini koru; eklediği plasiyerler her zaman 'plasiyer' olur
      effectiveRole = cleanRep === authCheck.repCode ? 'manager' : 'plasiyer';
    }

    const regRes = await cloudRegistry.upsertAccount({
      companyCode,
      repCode,
      firstName: firstName || '',
      lastName: lastName || '',
      password,
      accountRole: effectiveRole,
      viewAllRoutes,
      allowedRouteRegions,
      viewAllStocks,
      allowedStockGroups,
      canEditDocs,
      canSellOutOfStock,
      canEditPrices,
    });
    const cloudSaved = regRes.account;

    let sqlSaved = null;
    try {
      const targetCompany = String(companyCode).trim().toUpperCase();
      const companySqlCfg =
        (await cloudRegistry.findCompanyServerConfig(targetCompany)) || sqlContext.getStore();
      const runSqlUpsert = () =>
        erpQueries.upsertPlasiyerAccount({
          companyCode,
          repCode,
          firstName: firstName || '',
          lastName: lastName || '',
          password,
          accountRole: cloudSaved?.accountRole || effectiveRole,
          viewAllRoutes: cloudSaved?.viewAllRoutes,
          allowedRouteRegions: cloudSaved?.allowedRouteRegions,
          viewAllStocks: cloudSaved?.viewAllStocks,
          allowedStockGroups: cloudSaved?.allowedStockGroups,
          canEditDocs: cloudSaved?.canEditDocs ?? canEditDocs,
          canSellOutOfStock: cloudSaved?.canSellOutOfStock ?? canSellOutOfStock,
          canEditPrices: cloudSaved?.canEditPrices ?? canEditPrices,
        });
      sqlSaved =
        companySqlCfg && companySqlCfg.sqlHost
          ? await sqlContext.run(companySqlCfg, runSqlUpsert)
          : await runSqlUpsert();
    } catch (sqlErr) {
      console.warn('Plasiyer SQL kayıt uyarısı:', sqlErr.message);
    }

    res.json({ success: true, account: cloudSaved || sqlSaved });
  } catch (err) {
    console.warn('Plasiyer kayıt uyarısı:', err.message);
    res.json({ success: false, warning: err.message });
  }
});

app.delete('/api/plasiyers', async (req, res) => {
  try {
    const companyCode = String(req.query.companyCode || req.body?.companyCode || '').trim();
    const repCode = String(req.query.repCode || req.body?.repCode || '').trim();
    if (!companyCode || !repCode) {
      return res.status(400).json({ success: false, error: 'Firma Kodu ve Kullanıcı Kodu gereklidir.' });
    }

    const authCheck = await verifyFirmOrAdminAuth(req, companyCode);
    if (!authCheck.authorized || (!authCheck.isAdmin && !authCheck.isCompanyManager)) {
      return res.status(403).json({
        success: false,
        error: 'Bu işlem yalnızca Yetkili Kurum veya Firma Yetkilisi tarafından yapılabilir.',
      });
    }

    if (!authCheck.isAdmin && repCode.toUpperCase() === authCheck.repCode) {
      return res.status(400).json({
        success: false,
        error: 'Firma yetkilisi kendi yönetici hesabını silemez.',
      });
    }

    await cloudRegistry.deleteAccount(companyCode, repCode);

    try {
      await erpQueries.deletePlasiyerAccount({ companyCode, repCode });
    } catch {
      // ignore SQL delete warning if offline/bridged
    }

    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, warning: err.message });
  }
});

app.post('/api/plasiyers/login', async (req, res) => {
  try {
    const { companyCode, repCode, password, deviceId, deviceLabel } = req.body || {};
    if (!companyCode || !repCode || !password) {
      return res.status(400).json({
        success: false,
        error: 'Lütfen Firma Kodu, Plasiyer Kodu ve Şifre alanlarını doldurunuz.',
      });
    }
    const rateKey = `LOGIN:${companyCode}:${repCode}`;
    if (isRateLimited(req, rateKey)) {
      return res.status(429).json({
        success: false,
        found: true,
        authenticated: false,
        error: 'Çok fazla başarısız giriş denemesi yapıldı. Lütfen 5 dakika sonra tekrar deneyiniz.',
      });
    }
    const lic = await cloudRegistry.getCompanyLicenseStatus(companyCode);
    if (lic.licenseExpired) {
      return res.json({
        success: true,
        found: true,
        authenticated: false,
        licenseExpired: true,
        licenseExpireDate: lic.licenseExpireDate,
        error: lic.error,
      });
    }

    let sqlLoginAccounts = [];
    let sqlMatchedLoginAcc = null;
    try {
      sqlLoginAccounts = await erpQueries.getPlasiyerAccounts(companyCode);
      if (Array.isArray(sqlLoginAccounts) && sqlLoginAccounts.length > 0) {
        const lockSync = await cloudRegistry.syncDeviceLockFromSqlAccounts(
          companyCode,
          sqlLoginAccounts
        );
        if (Array.isArray(lockSync?.toWriteBackToSql)) {
          for (const wb of lockSync.toWriteBackToSql) {
            await erpQueries.savePlasiyerDeviceLockState(wb).catch(() => {});
          }
        }
        sqlMatchedLoginAcc =
          sqlLoginAccounts.find(
            (a) => String(a.repCode || '').toUpperCase() === String(repCode || '').trim().toUpperCase()
          ) || null;
      }
    } catch {
      // ignore SQL pre-sync warning
    }

    const preLock = await cloudRegistry.checkPreAuthDeviceLock({
      companyCode,
      repCode,
      deviceId,
      deviceLabel,
      userAgent: req.headers['user-agent'] || '',
      sqlMatchedAccount: sqlMatchedLoginAcc,
    });
    if (preLock?.blocked) {
      broadcastNotification({
        id: 'notif-devlock-' + Date.now(),
        type: 'system',
        title: '🚨 Cihaz Kilidi İhlali Engellendi!',
        message: preLock.detailMsg || preLock.error,
        timestamp: new Date().toISOString(),
        read: false,
      });
      return res.json({
        success: true,
        found: true,
        authenticated: false,
        deviceLockedViolation: true,
        violationType: preLock.violationType,
        error: preLock.error,
      });
    }

    const result = await erpQueries.authenticatePlasiyer({ companyCode, repCode, password });
    if (result?.authenticated && result?.account) {
      const postLock = await cloudRegistry.verifyAndBindPlasiyerDevice({
        companyCode: result.account.companyCode || companyCode,
        repCode: result.account.repCode || repCode,
        verifiedAccount: result.account,
        deviceId,
        deviceLabel,
        userAgent: req.headers['user-agent'] || '',
      });
      if (postLock?.blocked) {
        broadcastNotification({
          id: 'notif-devlock-' + Date.now(),
          type: 'system',
          title: '🚨 Cihaz Kilidi İhlali Engellendi!',
          message: postLock.error,
          timestamp: new Date().toISOString(),
          read: false,
        });
        return res.json({
          success: true,
          found: true,
          authenticated: false,
          deviceLockedViolation: true,
          violationType: postLock.violationType,
          error: postLock.error,
        });
      }

      const finalAcc = postLock?.account || result.account;
      if (finalAcc?.accountRole !== 'manager' && finalAcc?.boundDeviceId) {
        await erpQueries
          .savePlasiyerDeviceLockState({
            companyCode: finalAcc.companyCode || companyCode,
            repCode: finalAcc.repCode || repCode,
            firstName: finalAcc.firstName,
            lastName: finalAcc.lastName,
            password: finalAcc.password || password,
            accountRole: finalAcc.accountRole || 'plasiyer',
            boundDeviceId: finalAcc.boundDeviceId,
            boundDeviceLabel: finalAcc.boundDeviceLabel,
            boundAt: finalAcc.boundAt,
            revokedDeviceIds: finalAcc.revokedDeviceIds,
            deviceLockUpdatedAt: finalAcc.deviceLockUpdatedAt,
          })
          .catch(() => {});
      }
      clearAuthFailures(req, rateKey);
      if (!req.body?.skipLoginLog) {
        await cloudRegistry
          .recordLoginLog({
            companyCode: finalAcc.companyCode || companyCode,
            repCode: finalAcc.repCode || repCode,
            firstName: finalAcc.firstName,
            lastName: finalAcc.lastName,
            accountRole: finalAcc.accountRole || 'plasiyer',
            userAgent: req.headers['user-agent'] || '',
            deviceLabel: deviceLabel || '',
            deviceId: deviceId || '',
            status: 'success',
            eventType: postLock?.newlyBound ? 'device_bound' : 'login',
          })
          .catch(() => {});
      }
      const authToken = issueSessionToken({
        role: 'plasiyer',
        companyCode,
        repCode: finalAcc.repCode || repCode,
        accountRole: finalAcc.accountRole || 'plasiyer',
      });
      return res.json({ success: true, ...result, account: finalAcc, authToken });
    }
    recordAuthFailure(req, rateKey);
    res.json({ success: true, ...result });
  } catch (err) {
    res.json({ success: false, found: false, authenticated: false, warning: err.message });
  }
});

// 9. MERKEZİ BULUT FİRMA & KULLANICI SENKRONİZASYONU (TÜM CİHAZLAR ARASI ORTAK KAYIT)
app.get('/api/registry', async (req, res) => {
  if (!verifyAdminAuthHeader(req)) {
    return res.status(401).json({ success: false, error: 'Yetkisiz erişim.' });
  }
  try {
    await syncAllCompaniesErpPlasiyers();
    const data = await cloudRegistry.getFullRegistry();
    res.json({
      success: true,
      ...data,
      profiles: (data.profiles || []).map((p) => protectSqlConfigForClient(p)),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/registry/sync', async (req, res) => {
  if (!verifyAdminAuthHeader(req)) {
    return res.status(401).json({ success: false, error: 'Yetkisiz erişim.' });
  }
  try {
    const { profiles, accounts } = req.body || {};
    await cloudRegistry.syncFromAdmin({
      profiles: Array.isArray(profiles) ? profiles : [],
      accounts: Array.isArray(accounts) ? accounts : [],
    });
    await syncAllCompaniesErpPlasiyers();
    const fresh = await cloudRegistry.getFullRegistry();
    res.json({
      success: true,
      ...fresh,
      profiles: (fresh.profiles || []).map((p) => protectSqlConfigForClient(p)),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/registry/companies', async (req, res) => {
  if (!verifyAdminAuthHeader(req)) {
    return res.status(401).json({ success: false, error: 'Yetkisiz erişim.' });
  }
  try {
    const profile = req.body?.profile || req.body;
    if (!profile?.code) {
      return res.status(400).json({ success: false, error: 'Firma Kodu zorunludur.' });
    }
    const saved = await cloudRegistry.upsertCompany(profile);
    let erpPlasiyers = [];
    let companyAccounts = [];
    let allAccounts = [];
    if (saved?.profile?.sqlHost && saved.profile.serverUrl !== 'demo') {
      try {
        const cfg = {
          sqlHost: saved.profile.sqlHost,
          sqlPort: saved.profile.sqlPort || '1433',
          sqlDatabase: saved.profile.sqlDatabase,
          sqlUser: saved.profile.sqlUser || '',
          sqlPassword: saved.profile.sqlPassword || '',
        };
        erpPlasiyers = await sqlContext.run(cfg, () =>
          erpQueries.getErpNativePlasiyers(saved.profile.code)
        );
        const synced = await cloudRegistry.syncCompanyErpPlasiyers(
          saved.profile.code,
          erpPlasiyers
        );
        companyAccounts = synced.companyAccounts || [];
        allAccounts = synced.accounts || [];
      } catch (erpErr) {
        console.warn('Yeni firma ERP12 plasiyer eşitleme uyarısı:', erpErr.message);
      }
    }
    if (!process.env.VERCEL) {
      setTimeout(() => {
        syncRegisteredRemoteSqlMirrors(true).catch(() => {});
      }, 150);
    }
    res.json({
      success: true,
      ...saved,
      profile: saved?.profile ? protectSqlConfigForClient(saved.profile) : undefined,
      profiles: Array.isArray(saved?.profiles)
        ? saved.profiles.map((p) => protectSqlConfigForClient(p))
        : undefined,
      erpPlasiyers,
      companyAccounts,
      accounts: allAccounts.length > 0 ? allAccounts : undefined,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/registry/companies/:code', async (req, res) => {
  if (!verifyAdminAuthHeader(req)) {
    return res.status(401).json({ success: false, error: 'Yetkisiz erişim.' });
  }
  try {
    const result = await cloudRegistry.deleteCompany(req.params.code);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/registry/admin-password', async (req, res) => {
  if (!verifyAdminAuthHeader(req)) {
    return res.status(401).json({ success: false, error: 'Yetkisiz erişim.' });
  }
  try {
    const { currentPassword, newPassword } = req.body || {};
    const result = await cloudRegistry.changeAdminPassword({
      currentPassword,
      newPassword,
    });
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/registry/license-status', async (req, res) => {
  try {
    const companyCode = String(req.query.companyCode || '').trim();
    if (!companyCode) {
      return res.status(400).json({ success: false, error: 'Firma Kodu gereklidir.' });
    }
    const isAuthorizedCaller = await hasValidWriteAuthorization(req);
    const status = await cloudRegistry.getCompanyLicenseStatus(companyCode);
    res.json({
      success: true,
      foundCompany: status.foundCompany,
      companyCode: status.companyCode,
      licenseExpireDate: status.licenseExpireDate,
      licenseExpired: status.licenseExpired,
      error: status.error,
      // SQL sunucu bilgisi ve AES-256-GCM (enc:...) anahtarı yalnızca doğrulanmış oturumu olan istemciye teslim edilir
      matchedServerConfig:
        isAuthorizedCaller && status.matchedServerConfig
          ? protectSqlConfigForClient(status.matchedServerConfig)
          : undefined,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/registry/authenticate', async (req, res) => {
  try {
    const { companyCode, repCode, password, deviceId, deviceLabel } = req.body || {};
    if (!companyCode || !repCode || !password) {
      return res.status(400).json({
        success: false,
        error: 'Lütfen Firma Kodu, Kullanıcı / Plasiyer Kodu ve Şifre giriniz.',
      });
    }

    const rateKey = `AUTH:${companyCode}:${repCode}`;
    if (isRateLimited(req, rateKey)) {
      return res.status(429).json({
        success: false,
        found: true,
        authenticated: false,
        error: 'Çok fazla başarısız giriş denemesi yapıldı. Lütfen 5 dakika sonra tekrar deneyiniz.',
      });
    }

    const cleanUpperCompany = String(companyCode).trim().toUpperCase();
    let preSqlCfg = null;
    let sqlMatchedCentralAcc = null;
    if (cleanUpperCompany && cleanUpperCompany !== 'POLATLAR') {
      try {
        preSqlCfg = await cloudRegistry.findCompanyServerConfig(cleanUpperCompany);
        if (preSqlCfg && preSqlCfg.sqlHost && preSqlCfg.apiUrl !== 'demo') {
          const sqlAccs = await sqlContext.run(preSqlCfg, () =>
            erpQueries.getPlasiyerAccounts(cleanUpperCompany)
          );
          if (Array.isArray(sqlAccs) && sqlAccs.length > 0) {
            const lockSync = await cloudRegistry.syncDeviceLockFromSqlAccounts(
              cleanUpperCompany,
              sqlAccs
            );
            if (Array.isArray(lockSync?.toWriteBackToSql) && lockSync.toWriteBackToSql.length > 0) {
              for (const wb of lockSync.toWriteBackToSql) {
                await sqlContext
                  .run(preSqlCfg, () => erpQueries.savePlasiyerDeviceLockState(wb))
                  .catch(() => {});
              }
            }
            sqlMatchedCentralAcc =
              sqlAccs.find(
                (a) =>
                  String(a.repCode || '').toUpperCase() ===
                  String(repCode || '').trim().toUpperCase()
              ) || null;
          }
        }
      } catch {
        // SQL ön-senkron uyarısını yoksay
      }

      const preLock = await cloudRegistry.checkPreAuthDeviceLock({
        companyCode,
        repCode,
        deviceId,
        deviceLabel,
        userAgent: req.headers['user-agent'] || '',
        sqlMatchedAccount: sqlMatchedCentralAcc,
      });
      if (preLock?.blocked) {
        broadcastNotification({
          id: 'notif-devlock-' + Date.now(),
          type: 'system',
          title: '🚨 Cihaz Kilidi İhlali Engellendi!',
          message: preLock.detailMsg || preLock.error,
          timestamp: new Date().toISOString(),
          read: false,
        });
        return res.json({
          success: true,
          found: true,
          authenticated: false,
          deviceLockedViolation: true,
          violationType: preLock.violationType,
          error: preLock.error,
        });
      }
    }

    const central = await cloudRegistry.authenticateCentral({ companyCode, repCode, password });

    if (central.licenseExpired) {
      return res.json({
        success: true,
        found: true,
        authenticated: false,
        licenseExpired: true,
        licenseExpireDate: central.licenseExpireDate,
        error: central.error,
      });
    }

    if (central.authenticated && central.isAdmin) {
      clearAuthFailures(req, rateKey);
      return res.json({
        success: true,
        found: true,
        authenticated: true,
        isAdmin: true,
        authToken: central.authToken,
        adminUser: central.adminUser,
      });
    }

    if (central.authenticated && central.account) {
      const postLock = await cloudRegistry.verifyAndBindPlasiyerDevice({
        companyCode: central.account.companyCode || companyCode,
        repCode: central.account.repCode || repCode,
        verifiedAccount: central.account,
        deviceId,
        deviceLabel,
        userAgent: req.headers['user-agent'] || '',
      });
      if (postLock?.blocked) {
        broadcastNotification({
          id: 'notif-devlock-' + Date.now(),
          type: 'system',
          title: '🚨 Cihaz Kilidi İhlali Engellendi!',
          message: postLock.error,
          timestamp: new Date().toISOString(),
          read: false,
        });
        return res.json({
          success: true,
          found: true,
          authenticated: false,
          deviceLockedViolation: true,
          violationType: postLock.violationType,
          error: postLock.error,
        });
      }

      const finalAcc = postLock?.account || central.account;
      const writeSqlCfg = central.matchedServerConfig || preSqlCfg;
      if (
        finalAcc?.accountRole !== 'manager' &&
        finalAcc?.boundDeviceId &&
        writeSqlCfg &&
        writeSqlCfg.sqlHost &&
        writeSqlCfg.apiUrl !== 'demo'
      ) {
        await sqlContext
          .run(writeSqlCfg, () =>
            erpQueries.savePlasiyerDeviceLockState({
              companyCode: finalAcc.companyCode || companyCode,
              repCode: finalAcc.repCode || repCode,
              firstName: finalAcc.firstName,
              lastName: finalAcc.lastName,
              password: finalAcc.password || password,
              accountRole: finalAcc.accountRole || 'plasiyer',
              boundDeviceId: finalAcc.boundDeviceId,
              boundDeviceLabel: finalAcc.boundDeviceLabel,
              boundAt: finalAcc.boundAt,
              revokedDeviceIds: finalAcc.revokedDeviceIds,
              deviceLockUpdatedAt: finalAcc.deviceLockUpdatedAt,
            })
          )
          .catch(() => {});
      }
      clearAuthFailures(req, rateKey);
      if (!req.body?.skipLoginLog) {
        await cloudRegistry
          .recordLoginLog({
            companyCode: finalAcc.companyCode || companyCode,
            repCode: finalAcc.repCode || repCode,
            firstName: finalAcc.firstName,
            lastName: finalAcc.lastName,
            accountRole: finalAcc.accountRole || 'plasiyer',
            userAgent: req.headers['user-agent'] || '',
            deviceLabel: deviceLabel || '',
            deviceId: deviceId || '',
            status: 'success',
            eventType: postLock?.newlyBound ? 'device_bound' : 'login',
          })
          .catch(() => {});
      }
      return res.json({
        success: true,
        found: true,
        authenticated: true,
        authToken: central.authToken,
        account: finalAcc,
        matchedServerConfig: protectSqlConfigForClient(central.matchedServerConfig),
      });
    }

    // Bulutta firma kayıtlıysa ve canlı SQL sunucusu tanımlıysa SQL üzerinden de doğrula
    const sqlCfg = central.matchedServerConfig;
    if (sqlCfg && sqlCfg.sqlHost && sqlCfg.apiUrl !== 'demo') {
      try {
        const sqlAuth = await sqlContext.run(sqlCfg, () =>
          erpQueries.authenticatePlasiyer({ companyCode, repCode, password })
        );
        if (sqlAuth?.authenticated && sqlAuth?.account) {
          clearAuthFailures(req, rateKey);
          const synced = await cloudRegistry.upsertAccount({
            companyCode: sqlAuth.account.companyCode || companyCode,
            repCode: sqlAuth.account.repCode || repCode,
            firstName: sqlAuth.account.firstName || '',
            lastName: sqlAuth.account.lastName || '',
            password,
            accountRole: sqlAuth.account.accountRole,
          });
          const postLock = await cloudRegistry.verifyAndBindPlasiyerDevice({
            companyCode: synced.account.companyCode || companyCode,
            repCode: synced.account.repCode || repCode,
            verifiedAccount: synced.account,
            deviceId,
            deviceLabel,
            userAgent: req.headers['user-agent'] || '',
          });
          if (postLock?.blocked) {
            broadcastNotification({
              id: 'notif-devlock-' + Date.now(),
              type: 'system',
              title: '🚨 Cihaz Kilidi İhlali Engellendi!',
              message: postLock.error,
              timestamp: new Date().toISOString(),
              read: false,
            });
            return res.json({
              success: true,
              found: true,
              authenticated: false,
              deviceLockedViolation: true,
              violationType: postLock.violationType,
              error: postLock.error,
            });
          }
          const finalSyncedAcc = postLock?.account || synced.account;
          if (finalSyncedAcc?.accountRole !== 'manager' && finalSyncedAcc?.boundDeviceId) {
            await sqlContext
              .run(sqlCfg, () =>
                erpQueries.savePlasiyerDeviceLockState({
                  companyCode: finalSyncedAcc.companyCode || companyCode,
                  repCode: finalSyncedAcc.repCode || repCode,
                  firstName: finalSyncedAcc.firstName,
                  lastName: finalSyncedAcc.lastName,
                  password: finalSyncedAcc.password || password,
                  accountRole: finalSyncedAcc.accountRole || 'plasiyer',
                  boundDeviceId: finalSyncedAcc.boundDeviceId,
                  boundDeviceLabel: finalSyncedAcc.boundDeviceLabel,
                  boundAt: finalSyncedAcc.boundAt,
                  revokedDeviceIds: finalSyncedAcc.revokedDeviceIds,
                  deviceLockUpdatedAt: finalSyncedAcc.deviceLockUpdatedAt,
                })
              )
              .catch(() => {});
          }
          if (!req.body?.skipLoginLog) {
            await cloudRegistry
              .recordLoginLog({
                companyCode: finalSyncedAcc.companyCode || companyCode,
                repCode: finalSyncedAcc.repCode || repCode,
                firstName: finalSyncedAcc.firstName,
                lastName: finalSyncedAcc.lastName,
                accountRole: finalSyncedAcc.accountRole || 'plasiyer',
                userAgent: req.headers['user-agent'] || '',
                deviceLabel: deviceLabel || '',
                deviceId: deviceId || '',
                status: 'success',
                eventType: postLock?.newlyBound ? 'device_bound' : 'login',
              })
              .catch(() => {});
          }
          const authToken = issueSessionToken({
            role: 'plasiyer',
            companyCode: finalSyncedAcc.companyCode || companyCode,
            repCode: finalSyncedAcc.repCode || repCode,
            accountRole: finalSyncedAcc.accountRole || 'plasiyer',
          });
          return res.json({
            success: true,
            found: true,
            authenticated: true,
            authToken,
            account: finalSyncedAcc,
            matchedServerConfig: protectSqlConfigForClient(sqlCfg),
          });
        }
        if (sqlAuth?.found && !sqlAuth?.authenticated) {
          recordAuthFailure(req, rateKey);
          return res.json({
            success: true,
            found: true,
            authenticated: false,
            error: sqlAuth.error || 'Giriş şifresi hatalı! Lütfen şifrenizi kontrol ediniz.',
          });
        }
      } catch {
        // SQL sunucusuna buluttan ulaşılamadıysa bulut sonucunu döndür
      }
    }

    recordAuthFailure(req, rateKey);

    if (central.foundAccount && !central.authenticated) {
      return res.json({
        success: true,
        found: true,
        authenticated: false,
        error: central.error || 'Giriş şifresi hatalı! Lütfen şifrenizi kontrol ediniz.',
      });
    }

    return res.json({
      success: true,
      found: false,
      foundCompany: Boolean(central.foundCompany),
      authenticated: false,
    });
  } catch (err) {
    res.json({ success: false, found: false, authenticated: false, warning: err.message });
  }
});

// YÖNETİCİYE ÖZEL PLASİYER GİRİŞ LOGLARI (SAAT SAAT VE KAÇ KEZ GİRİŞ YAPILDIĞI + TEMİZLEME)
app.get('/api/registry/login-logs', async (req, res) => {
  try {
    const requestedCompany = String(req.query.companyCode || '').trim().toUpperCase();
    const auth = await verifyFirmOrAdminAuth(req, requestedCompany || undefined);
    if (!auth.authorized || (!auth.isAdmin && !auth.isCompanyManager && auth.accountRole !== 'manager')) {
      return res.status(403).json({
        success: false,
        error: 'Bu ekrana yalnızca Yönetici yetkisine sahip kullanıcılar erişebilir.',
      });
    }
    const targetCompany = requestedCompany || auth.companyCode || '';
    if (!targetCompany) {
      return res.status(400).json({ success: false, error: 'Firma Kodu gereklidir.' });
    }
    const data = await cloudRegistry.getCompanyLoginLogs(targetCompany);
    return res.json({ success: true, ...data });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/registry/login-logs', async (req, res) => {
  try {
    const { entries, companyCode } = req.body || {};
    const targetCompany = String(companyCode || '').trim().toUpperCase();
    const auth = await verifyFirmOrAdminAuth(req, targetCompany || undefined);
    if (!auth.authorized) {
      return res.status(401).json({ success: false, error: 'Yetkisiz istek.' });
    }
    const list = Array.isArray(entries) ? entries : [req.body];
    for (const item of list) {
      if (!item || !item.repCode) continue;
      const itemCompany = auth.isAdmin
        ? String(item.companyCode || targetCompany).trim().toUpperCase()
        : auth.companyCode || targetCompany;
      await cloudRegistry.recordLoginLog({
        id: item.id,
        companyCode: itemCompany,
        repCode: item.repCode,
        firstName: item.firstName,
        lastName: item.lastName,
        fullName: item.fullName,
        accountRole: item.accountRole,
        loggedAt: item.loggedAt,
        userAgent: req.headers['user-agent'] || '',
        deviceLabel: item.deviceLabel || '',
        deviceId: item.deviceId || '',
        status: item.status || 'success',
        eventType: item.eventType,
        violationType: item.violationType,
        violationDetail: item.violationDetail,
      });
    }
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/registry/reset-device-lock', async (req, res) => {
  try {
    const requestedCompany = String(req.body?.companyCode || '').trim().toUpperCase();
    const targetRepCode = String(req.body?.repCode || '').trim().toUpperCase();
    if (!requestedCompany || !targetRepCode) {
      return res.status(400).json({ success: false, error: 'Firma kodu ve plasiyer kodu zorunludur.' });
    }
    const auth = await verifyFirmOrAdminAuth(req, requestedCompany);
    if (!auth.authorized || (!auth.isAdmin && !auth.isCompanyManager && auth.accountRole !== 'manager')) {
      return res.status(403).json({
        success: false,
        error: 'Cihaz kilidini yalnızca Yönetici yetkisine sahip kullanıcılar sıfırlayabilir.',
      });
    }
    const resetBy = auth.isAdmin ? 'POLATLAR YÖNETİM' : auth.repCode || 'YONETICI';
    const companySqlCfg =
      (await cloudRegistry.findCompanyServerConfig(requestedCompany)) || sqlContext.getStore();

    let sqlTargetAcc = null;
    if (companySqlCfg && companySqlCfg.sqlHost && companySqlCfg.apiUrl !== 'demo') {
      try {
        const sqlAccs = await sqlContext.run(companySqlCfg, () =>
          erpQueries.getPlasiyerAccounts(requestedCompany)
        );
        sqlTargetAcc =
          (sqlAccs || []).find(
            (a) => String(a.repCode || '').toUpperCase() === targetRepCode
          ) || null;
        if (sqlTargetAcc) {
          await cloudRegistry.syncDeviceLockFromSqlAccounts(requestedCompany, sqlAccs);
        }
      } catch {
        // ignore SQL lookup warning
      }
    }

    const result = await cloudRegistry.resetAccountDeviceLock({
      companyCode: requestedCompany,
      repCode: targetRepCode,
      resetBy,
      fallbackBoundDeviceId: sqlTargetAcc?.boundDeviceId || '',
      fallbackBoundDeviceLabel: sqlTargetAcc?.boundDeviceLabel || '',
      fallbackRevokedDeviceIds: sqlTargetAcc?.revokedDeviceIds || [],
    });

    if (companySqlCfg && companySqlCfg.sqlHost && companySqlCfg.apiUrl !== 'demo') {
      await sqlContext
        .run(companySqlCfg, () =>
          erpQueries.savePlasiyerDeviceLockState({
            companyCode: requestedCompany,
            repCode: targetRepCode,
            firstName: result.account?.firstName || sqlTargetAcc?.firstName || '',
            lastName: result.account?.lastName || sqlTargetAcc?.lastName || '',
            password: result.account?.password || sqlTargetAcc?.password || '',
            accountRole: result.account?.accountRole || 'plasiyer',
            boundDeviceId: undefined,
            boundDeviceLabel: undefined,
            boundAt: undefined,
            revokedDeviceIds: result.account?.revokedDeviceIds || [],
            deviceLockUpdatedAt: result.account?.deviceLockUpdatedAt || new Date().toISOString(),
          })
        )
        .catch(() => {});
    }

    return res.json({
      success: true,
      account: result.account,
      companyAccounts: result.companyAccounts,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/registry/login-logs', async (req, res) => {
  try {
    const requestedCompany = String(req.query.companyCode || '').trim().toUpperCase();
    const targetRepCode = String(req.query.repCode || '').trim().toUpperCase();
    const auth = await verifyFirmOrAdminAuth(req, requestedCompany || undefined);
    if (!auth.authorized || (!auth.isAdmin && !auth.isCompanyManager && auth.accountRole !== 'manager')) {
      return res.status(403).json({
        success: false,
        error: 'Logları yalnızca Yönetici yetkisine sahip kullanıcılar temizleyebilir.',
      });
    }
    const targetCompany = requestedCompany || auth.companyCode || '';
    if (!targetCompany) {
      return res.status(400).json({ success: false, error: 'Firma Kodu gereklidir.' });
    }
    const cleared = await cloudRegistry.clearCompanyLoginLogs(targetCompany, targetRepCode);
    return res.json({ success: true, ...cleared });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Türkiye yerel servisi aktifken kayıtlı uzak SQL firmalarının bulut aynasını ve bekleyen mobil sipariş kuyruğunu senkronize et
async function syncRegisteredRemoteSqlMirrors(includeCatalog = true) {
  try {
    const reg = await cloudRegistry.getFullRegistry();
    for (const p of reg.profiles || []) {
      if (!p?.sqlHost || p.serverUrl === 'demo') continue;
      const cfg = {
        sqlHost: p.sqlHost,
        sqlPort: p.sqlPort || '1433',
        sqlDatabase: p.sqlDatabase,
        sqlUser: p.sqlUser || '',
        sqlPassword: p.sqlPassword || '',
      };
      if (!sqlCloudMirror.isRemoteMirrorable(cfg)) continue;

      await sqlContext.run(cfg, async () => {
        // 1. Mobil cihazlardan gelen bekleyen sipariş/tahsilat kuyruğunu gerçek SQL'e yaz
        await sqlCloudMirror.drainOutbox(cfg, async (item) => {
          if (item.type === 'order' && item.payload?.order) {
            const r = await erpQueries.createOrder(item.payload);
            console.log(`☁️➡️🗄️ Bulut Kuyruğundan Sipariş SQL'e Yazıldı: ${r.docNo} (${p.code})`);
          } else if (item.type === 'collection' && item.payload?.collection) {
            const r = await erpQueries.createCollection(item.payload);
            console.log(`☁️➡️🗄️ Bulut Kuyruğundan Tahsilat SQL'e Yazıldı: ${r.docNo} (${p.code})`);
          } else if (item.type === 'quote' && item.payload?.quote) {
            const r = await erpQueries.upsertQuote(item.payload.quote);
            console.log(`☁️➡️🗄️ Bulut Kuyruğundan Verilen Teklif SQL'e Yazıldı: ${r.erpDocNo || r.quoteNo} (${p.code})`);
          } else if (item.type === 'return' && item.payload?.returnRecord) {
            const r = await erpQueries.createReturn(item.payload);
            console.log(`☁️➡️🗄️ Bulut Kuyruğundan İade SQL'e Yazıldı: ${r.docNo} (${p.code})`);
          }
        });

        // 2. Cari, Stok, ERP12 Personel/Plasiyer ve Durum aynasını güncelle
        try {
          const erpPlasiyers = await erpQueries.getErpNativePlasiyers(p.code);
          await cloudRegistry.syncCompanyErpPlasiyers(p.code, erpPlasiyers);
        } catch {
          // ignore plasiyer sync warning
        }

        if (includeCatalog) {
          const testRes = await testDirectSqlConnection(cfg);
          if (testRes?.success) {
            await sqlCloudMirror.saveStatus(cfg, testRes);
            const [custs, prods, groups, agreements] = await Promise.all([
              erpQueries.getCustomers(),
              erpQueries.getProducts(),
              erpQueries.getStockGroups().catch(() => []),
              erpQueries.getCustomerAgreements().catch(() => []),
            ]);
            await Promise.all([
              sqlCloudMirror.saveCustomers(cfg, custs),
              sqlCloudMirror.saveProducts(cfg, prods),
              sqlCloudMirror.saveStockGroups(cfg, groups),
              sqlCloudMirror.saveCustomerAgreements(cfg, agreements),
            ]);
            console.log(
              `☁️✅ [${p.code}] Bulut SQL Aynası Güncellendi: ${custs.length} cari, ${prods.length} stok`
            );

            // Stokta olan ve stoksuz tüm ürünlerin ERP12 görsellerini SQL havuzunu yormadan arka planda bulut aynasına hazırla
            const withErpImage = prods.filter((pr) => pr.image?.includes('erp-image'));
            const inStockImages = withErpImage.filter((pr) => pr.stockQuantity > 0);
            const outOfStockImages = withErpImage.filter((pr) => pr.stockQuantity <= 0);
            const priorityProducts = [...inStockImages, ...outOfStockImages].slice(0, 120);
            (async () => {
              for (const pr of priorityProducts) {
                try {
                  const imgStr = String(pr.image || '');
                  const idxMatch = imgStr.match(/[?&]idx=(\d+)/);
                  const parsedIdx = idxMatch ? idxMatch[1] : '';
                  const verMatch = imgStr.match(/[?&]v=([^&]+)/);
                  const parsedVer = verMatch ? decodeURIComponent(verMatch[1]) : '';
                  const idMatch = imgStr.match(/\/erp-image\/([^?&]+)/);
                  const targetStokId = idMatch ? decodeURIComponent(idMatch[1]) : pr.id;
                  const img = await sqlContext.run(cfg, () =>
                    erpQueries.getProductErpImage(targetStokId, pr.code, parsedIdx, 240, parsedVer)
                  );
                  if (img?.buffer) {
                    await sqlCloudMirror.saveProductImage(cfg, targetStokId, img, pr.code);
                  }
                  await new Promise((r) => setTimeout(r, 90));
                } catch {
                  // ignore single image warm warning
                }
              }
            })().catch(() => {});
          }
        }
      });
    }
  } catch (err) {
    console.warn('⚠️ Uzak SQL bulut aynası senkron uyarısı:', err.message);
  }
}

// Sunucuyu başlat (Vercel Serverless dışındaki ortamlarda dinle ve Masaüstü Web Uygulamasını sun)
if (!process.env.VERCEL) {
  const clientDistDir = path.resolve(__dirname, '../../client/dist');
  app.use(
    express.static(clientDistDir, {
      setHeaders: (res, filePath) => {
        if (
          filePath.endsWith('index.html') ||
          filePath.endsWith('pdf-paylas.html') ||
          filePath.endsWith('yenile.html') ||
          filePath.endsWith('sw.js') ||
          filePath.endsWith('version.json') ||
          filePath.endsWith('manifest.webmanifest')
        ) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    })
  );

  app.get(/^(?!\/api\/|\/uploads\/).*/, (req, res, next) => {
    const indexHtml = path.join(clientDistDir, 'index.html');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(indexHtml, (err) => {
      if (err) next();
    });
  });

  app.listen(PORT, async () => {
    console.log(`🚀 ERP12 Entegrasyon API Servisi http://localhost:${PORT} üzerinde çalışıyor.`);
    console.log(`📡 PWA uygulaması bu adrese bağlanacaktır.`);

    try {
      const ok = await testConnection();
      if (ok) {
        console.log('✅ OSMANLIGIDA veritabanı bağlantısı aktif ve hazır.');
      }
    } catch (err) {
      console.warn('⚠️ Veritabanı testi uyarısı:', err.message);
    }

    // 1. Canlı Türkiye SQL Tünelini başlat (Bulut / Mobil cihazların tüm canlı Ekstre, Rapor ve SQL sorgularını Türkiye IP'si üzerinden geçirir)
    sqlCloudRelay.startLocalCloudflareTunnel(PORT);

    // 2. Açılışta ve periyodik olarak uzak müşteri SQL veritabanlarını bulut yedek aynasıyla eşitle
    syncRegisteredRemoteSqlMirrors(true);
    setInterval(() => syncRegisteredRemoteSqlMirrors(false), 90000);
    setInterval(() => syncRegisteredRemoteSqlMirrors(true), 1800000);
  });
}

export default app;
