import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { VisitRecord, Customer } from '../types';
import {
  formatDistance,
  formatDurationMinutes,
  checkGeofence,
  getNavigationUrl,
  fetchRealDrivingRoute,
  type SavedGpsFix,
  type DrivingRouteResult,
} from '../services/geoService';

interface RouteMapProps {
  activeVisits: VisitRecord[];
  customerMap: Map<string, Customer>;
  liveLocation: SavedGpsFix | null;
  isAcquiringGps?: boolean;
  onRequestLiveGps?: () => void;
  onAdjustLiveLocation?: (lat: number, lon: number) => void;
  selectedVisitId?: number | null;
  onSelectVisit?: (visit: VisitRecord) => void;
  onStartOrder?: (visit: VisitRecord) => void;
  onFinishVisit?: (visit: VisitRecord) => void;
}

export const RouteMap: React.FC<RouteMapProps> = ({
  activeVisits,
  customerMap,
  liveLocation,
  isAcquiringGps = false,
  onRequestLiveGps,
  onAdjustLiveLocation,
  selectedVisitId,
  onSelectVisit,
  onStartOrder,
  onFinishVisit,
}) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const routeLineGroupRef = useRef<L.LayerGroup | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const lastBoundsKeyRef = useRef<string>('');

  const [mapType, setMapType] = useState<'roadmap' | 'hybrid' | 'terrain'>('roadmap');
  const [roadRoute, setRoadRoute] = useState<DrivingRouteResult | null>(null);

  // Haritayı başlat
  useEffect(() => {
    if (!mapContainerRef.current) return;

    if (!mapInstanceRef.current) {
      const initCenter: [number, number] = liveLocation
        ? [liveLocation.latitude, liveLocation.longitude]
        : [39.9, 35.2];
      const initZoom = liveLocation ? 16 : 6;

      const map = L.map(mapContainerRef.current, {
        center: initCenter,
        zoom: initZoom,
        zoomControl: true,
        attributionControl: false,
      });

      const googleTileLayer = L.tileLayer(
        'https://{s}.google.com/vt/lyrs=m&hl=tr&x={x}&y={y}&z={z}',
        {
          maxZoom: 22,
          subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
        }
      ).addTo(map);

      tileLayerRef.current = googleTileLayer;
      routeLineGroupRef.current = L.layerGroup().addTo(map);
      layerGroupRef.current = L.layerGroup().addTo(map);
      mapInstanceRef.current = map;
    }

    return () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Harita Katmanı Değiştiğinde (Sokak / Uydu / Arazi)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    const lyrs = mapType === 'hybrid' ? 'y' : mapType === 'terrain' ? 'p' : 'm';
    const newTileLayer = L.tileLayer(
      `https://{s}.google.com/vt/lyrs=${lyrs}&hl=tr&x={x}&y={y}&z={z}`,
      {
        maxZoom: 22,
        subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
      }
    ).addTo(map);

    newTileLayer.bringToBack();
    tileLayerRef.current = newTileLayer;
  }, [mapType]);

  // Sadece Canlı Konum + Ziyaret Başlatılan (activeVisits) Carilerin Pinlerini Çiz
  useEffect(() => {
    const map = mapInstanceRef.current;
    const layerGroup = layerGroupRef.current;
    const routeLineGroup = routeLineGroupRef.current;
    if (!map || !layerGroup || !routeLineGroup) return;

    layerGroup.clearLayers();
    routeLineGroup.clearLayers();

    const boundsPoints: L.LatLngExpression[] = [];
    const routeWaypoints: Array<[number, number]> = [];

    // 1. Plasiyerin Gerçek Canlı GPS Konumu (Yalnızca gerçek konum alındıysa gösterilir)
    if (liveLocation) {
      const plasiyerIcon = L.divIcon({
        className: 'custom-plasiyer-pin',
        html: `
          <div style="position: relative; width: 30px; height: 30px; display: flex; align-items: center; justify-content: center;">
            <div style="position: absolute; width: 30px; height: 30px; border-radius: 9999px; background-color: rgba(37, 99, 235, 0.42); animation: ping 1.5s cubic-bezier(0, 0, 0, 0.2, 1) infinite;"></div>
            <div style="width: 15px; height: 15px; border-radius: 9999px; background-color: #2563eb; border: 3px solid #ffffff; box-shadow: 0 4px 8px rgba(0, 0, 0, 0.45);"></div>
          </div>
        `,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });

      const plasiyerMarker = L.marker([liveLocation.latitude, liveLocation.longitude], {
        icon: plasiyerIcon,
        zIndexOffset: 1000,
        draggable: Boolean(onAdjustLiveLocation),
      }).addTo(layerGroup);

      plasiyerMarker.on('dragend', () => {
        if (onAdjustLiveLocation) {
          const pos = plasiyerMarker.getLatLng();
          onAdjustLiveLocation(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
        }
      });

      plasiyerMarker.bindTooltip(
        `<strong>📍 Konumunuz</strong><br/>İnce ayar için mavi noktayı sürükleyebilirsiniz`,
        {
          direction: 'top',
          offset: [0, -10],
        }
      );

      boundsPoints.push([liveLocation.latitude, liveLocation.longitude]);
      routeWaypoints.push([liveLocation.latitude, liveLocation.longitude]);
    }

    // 2. YALNIZCA Ziyaret Başlatılan (in_progress) Carileri Haritada Göster
    activeVisits.forEach((visit, index) => {
      const cust = customerMap.get(visit.customerId);
      if (!cust || !cust.latitude || !cust.longitude) return;

      boundsPoints.push([cust.latitude, cust.longitude]);
      routeWaypoints.push([cust.latitude, cust.longitude]);

      const geofence = liveLocation
        ? checkGeofence(
            liveLocation.latitude,
            liveLocation.longitude,
            cust.latitude,
            cust.longitude,
            cust.geofenceRadiusMeters || 150
          )
        : null;

      const isSelected =
        selectedVisitId !== undefined && selectedVisitId !== null && selectedVisitId === visit.id;

      const customerPinHtml = `
        <div style="position: relative; width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; cursor: pointer;">
          ${
            isSelected
              ? '<div style="position: absolute; width: 46px; height: 46px; border-radius: 9999px; border: 3px dashed #f59e0b; animation: spin 8s linear infinite;"></div>'
              : ''
          }
          <div style="
            min-width: 30px;
            height: 30px;
            padding: 0 5px;
            border-radius: 9999px;
            background: #d97706;
            color: white;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 12px;
            font-weight: 800;
            border: 2.5px solid white;
            box-shadow: 0 4px 10px rgba(0,0,0,0.4);
          ">
            ${activeVisits.length > 1 ? index + 1 : '▶'}
          </div>
        </div>
      `;

      const markerIcon = L.divIcon({
        className: 'custom-customer-pin',
        html: customerPinHtml,
        iconSize: [36, 36],
        iconAnchor: [18, 18],
      });

      const marker = L.marker([cust.latitude, cust.longitude], {
        icon: markerIcon,
      }).addTo(layerGroup);

      const addrNavUrl =
        cust.address && cust.address.trim().length >= 8
          ? `https://www.google.com/maps/dir/?api=1&${
              liveLocation ? `origin=${liveLocation.latitude},${liveLocation.longitude}&` : ''
            }destination=${encodeURIComponent(
              [cust.address, cust.district, cust.city].filter(Boolean).join(', ')
            )}&travelmode=driving`
          : getNavigationUrl(cust.latitude, cust.longitude, cust.name, 'google');
      const yandexNavUrl = getNavigationUrl(cust.latitude, cust.longitude, cust.name, 'yandex');

      const popupDiv = document.createElement('div');
      popupDiv.className = 'p-1 text-slate-800 space-y-2 text-xs font-sans min-w-[230px]';
      popupDiv.innerHTML = `
        <div style="border-bottom: 1px solid #e2e8f0; padding-bottom: 6px;">
          <div style="font-size: 10px; color: #d97706; font-weight: 800; text-transform: uppercase;">▶ Aktif Ziyaret ${
            activeVisits.length > 1 ? `#${index + 1}` : ''
          } &bull; ${visit.cardCode || cust.code}</div>
          <div style="font-weight: bold; font-size: 13px; color: #0f172a; margin-top: 2px;">${cust.name}</div>
          <div style="font-size: 11px; color: #475569; margin-top: 2px;">${[
            cust.district,
            cust.city,
          ]
            .filter(Boolean)
            .join(' / ')}${cust.address ? ` &bull; ${cust.address}` : ''}</div>
        </div>
        ${
          geofence
            ? `<div style="display: flex; justify-content: space-between; align-items: center; font-size: 11px;">
                <span style="color: #64748b;">Konumunuza Mesafe:</span>
                <strong style="color: #0f172a;">${formatDistance(geofence.distanceMeters)}</strong>
              </div>`
            : ''
        }
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding-top: 4px;">
          <a href="${addrNavUrl}" target="_blank" rel="noopener noreferrer" style="background: #2563eb; color: white; text-align: center; padding: 6px 4px; border-radius: 8px; font-weight: bold; text-decoration: none; font-size: 10px;">
            🧭 Google Harita
          </a>
          <a href="${yandexNavUrl}" target="_blank" rel="noopener noreferrer" style="background: #ea580c; color: white; text-align: center; padding: 6px 4px; border-radius: 8px; font-weight: bold; text-decoration: none; font-size: 10px;">
            🚗 Yandex
          </a>
        </div>
      `;

      if (onStartOrder) {
        const btnOrder = document.createElement('button');
        btnOrder.innerText = '🛍️ Sipariş Yaz';
        btnOrder.style.cssText =
          'width: 100%; margin-top: 4px; background: #2563eb; color: white; border: none; padding: 6px; border-radius: 8px; font-weight: bold; cursor: pointer; font-size: 11px;';
        btnOrder.onclick = () => onStartOrder(visit);
        popupDiv.appendChild(btnOrder);
      }

      if (onFinishVisit) {
        const btnFinish = document.createElement('button');
        btnFinish.innerText = '✓ Ziyareti Bitir';
        btnFinish.style.cssText =
          'width: 100%; margin-top: 4px; background: #059669; color: white; border: none; padding: 6px; border-radius: 8px; font-weight: bold; cursor: pointer; font-size: 11px;';
        btnFinish.onclick = () => onFinishVisit(visit);
        popupDiv.appendChild(btnFinish);
      }

      marker.bindPopup(popupDiv);
      marker.on('click', () => {
        if (onSelectVisit) onSelectVisit(visit);
      });
    });

    // 3. Yalnızca Canlı Konum + Ziyaret Başlatılan Cariler Arasında Gerçek Karayolu Rotası Çiz
    let cancelled = false;
    if (routeWaypoints.length >= 2) {
      fetchRealDrivingRoute(routeWaypoints).then((res) => {
        if (cancelled || !res || !routeLineGroupRef.current) return;
        setRoadRoute(res);
        routeLineGroupRef.current.clearLayers();
        // Dış beyaz kontur + iç mavi karayolu çizgisi (Google Navigasyon görünümü)
        L.polyline(res.coordinates, {
          color: '#ffffff',
          weight: 7,
          opacity: 0.9,
        }).addTo(routeLineGroupRef.current);
        L.polyline(res.coordinates, {
          color: '#2563eb',
          weight: 4.5,
          opacity: 0.95,
        }).addTo(routeLineGroupRef.current);
      });
    } else {
      setRoadRoute(null);
    }

    // Harita kadrajını sadece Canlı Konum ve Aktif Ziyaret(ler)e odakla
    const sig = boundsPoints
      .map((p) => {
        const arr = p as [number, number];
        return `${arr[0].toFixed(4)},${arr[1].toFixed(4)}`;
      })
      .join('|');

    if (boundsPoints.length === 1 && sig !== lastBoundsKeyRef.current) {
      lastBoundsKeyRef.current = sig;
      const single = boundsPoints[0] as [number, number];
      map.flyTo(single, 16, { duration: 0.7 });
    } else if (boundsPoints.length > 1 && sig !== lastBoundsKeyRef.current) {
      lastBoundsKeyRef.current = sig;
      const bounds = L.latLngBounds(boundsPoints);
      map.fitBounds(bounds, { padding: [48, 48], maxZoom: 16 });
    }

    return () => {
      cancelled = true;
    };
  }, [
    activeVisits,
    customerMap,
    liveLocation,
    selectedVisitId,
    onSelectVisit,
    onStartOrder,
    onFinishVisit,
  ]);

  const handleCenterOnUser = () => {
    if (!liveLocation) {
      if (onRequestLiveGps) onRequestLiveGps();
      return;
    }
    if (mapInstanceRef.current) {
      mapInstanceRef.current.flyTo([liveLocation.latitude, liveLocation.longitude], 16, {
        duration: 0.8,
      });
    }
  };

  // Sadece ziyaret başlatılmış (activeVisits) cariler için Google Haritalar navigasyonunu aç
  const handleOpenGoogleMapsRoute = () => {
    const validStops = activeVisits
      .slice(0, 15)
      .map((v) => customerMap.get(v.customerId))
      .filter((c): c is Customer => !!c && !!c.latitude && !!c.longitude);

    if (validStops.length === 0) {
      if (liveLocation) {
        window.open(
          `https://www.google.com/maps/@${liveLocation.latitude},${liveLocation.longitude},16z`,
          '_blank'
        );
      }
      return;
    }

    const lastStop = validStops[validStops.length - 1];
    const originParam = liveLocation
      ? `&origin=${liveLocation.latitude},${liveLocation.longitude}`
      : '';
    const destination =
      validStops.length === 1 && lastStop.address && lastStop.address.trim().length >= 8
        ? encodeURIComponent(
            [lastStop.address, lastStop.district, lastStop.city].filter(Boolean).join(', ')
          )
        : `${lastStop.latitude},${lastStop.longitude}`;
    const waypoints = validStops
      .slice(0, validStops.length - 1)
      .map((s) => `${s.latitude},${s.longitude}`)
      .join('|');

    const url = `https://www.google.com/maps/dir/?api=1${originParam}&destination=${destination}${
      waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ''
    }&travelmode=driving`;
    window.open(url, '_blank');
  };

  return (
    <div className="relative w-full h-full min-h-[380px] rounded-3xl overflow-hidden shadow-inner border border-slate-200 dark:border-slate-800">
      <div ref={mapContainerRef} className="w-full h-full z-0 min-h-[380px]" />

      {/* Canlı GPS Henüz Açılmadıysa Tek Tıkla Açma Kartı (Sahte Konum Göstermez!) */}
      {!liveLocation && (
        <div className="absolute inset-x-4 top-14 z-20 mx-auto max-w-sm bg-slate-900/92 text-white backdrop-blur-md p-3.5 rounded-2xl shadow-2xl border border-slate-700/80 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-extrabold text-white">Gerçek Canlı Konum Bekleniyor</div>
            <div className="text-[11px] text-slate-300 leading-snug mt-0.5">
              Haritada anlık konumunuzu görmek ve ziyaret başlattığınız carilere rota çizmek için açın.
            </div>
          </div>
          {onRequestLiveGps && (
            <button
              type="button"
              onClick={onRequestLiveGps}
              disabled={isAcquiringGps}
              className="shrink-0 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold shadow-md transition active:scale-95"
            >
              {isAcquiringGps ? 'Alınıyor...' : '📡 Konumumu Aç'}
            </button>
          )}
        </div>
      )}

      {/* Harita Katman Seçici (Sokak / Uydu / Arazi) */}
      <div className="absolute top-3 right-3 z-10 flex bg-white/95 dark:bg-slate-900/95 backdrop-blur-md p-1 rounded-2xl shadow-md border border-slate-200 dark:border-slate-800 gap-1 text-[11px] font-bold">
        <button
          type="button"
          onClick={() => setMapType('roadmap')}
          className={`px-2 py-1 rounded-xl transition flex items-center gap-1 ${
            mapType === 'roadmap'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <span>🗺️ Sokak</span>
        </button>
        <button
          type="button"
          onClick={() => setMapType('hybrid')}
          className={`px-2 py-1 rounded-xl transition flex items-center gap-1 ${
            mapType === 'hybrid'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <span>🛰️ Uydu</span>
        </button>
        <button
          type="button"
          onClick={() => setMapType('terrain')}
          className={`px-2 py-1 rounded-xl transition flex items-center gap-1 ${
            mapType === 'terrain'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <span>⛰️ Arazi</span>
        </button>
      </div>

      {/* Sol Üst Durum Rozeti: Sadece Canlı Konum veya Aktif Ziyaret Rotası */}
      <div className="absolute top-3 left-3 z-10 flex items-center gap-2 max-w-[58%]">
        <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-3 py-1.5 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              activeVisits.length > 0
                ? 'bg-amber-500 animate-pulse'
                : liveLocation
                ? 'bg-emerald-500 animate-pulse'
                : 'bg-slate-400'
            }`}
          ></span>
          <span className="truncate">
            {activeVisits.length > 0
              ? roadRoute
                ? `Rota: ${activeVisits.length} Cari • ${formatDistance(
                    roadRoute.distanceMeters
                  )}${
                    formatDurationMinutes(roadRoute.durationSeconds)
                      ? ` (${formatDurationMinutes(roadRoute.durationSeconds)})`
                      : ''
                  }`
                : `Aktif Ziyaret: ${activeVisits.length} Cari`
              : liveLocation
              ? 'Canlı Konumunuz Aktif'
              : 'Konum Kapalı'}
          </span>
        </div>
      </div>

      {/* Sol Alt: Google Logo */}
      <div className="absolute bottom-2 left-3 z-10 pointer-events-none flex items-center gap-2 bg-white/90 dark:bg-slate-900/90 px-2 py-0.5 rounded shadow-xs backdrop-blur-xs border border-slate-200/50 dark:border-slate-700/50">
        <img
          src="https://maps.gstatic.com/mapfiles/api-3/images/google4.png"
          alt="Google"
          className="h-4 object-contain"
        />
      </div>

      {/* Sağ Alt Kontroller */}
      <div className="absolute bottom-3 right-3 z-10 flex flex-col sm:flex-row gap-1.5 items-end sm:items-center">
        {activeVisits.length > 0 && (
          <button
            type="button"
            onClick={handleOpenGoogleMapsRoute}
            className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-2 rounded-2xl shadow-lg transition active:scale-95 flex items-center gap-1.5 text-xs font-bold"
          >
            <span>🧭</span>
            <span>Google Haritalar'da Rotayı Aç ({activeVisits.length})</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleCenterOnUser}
          className="bg-white dark:bg-slate-900 text-slate-800 dark:text-white px-3 py-2 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition active:scale-95 flex items-center gap-1.5 text-xs font-bold"
        >
          <span className="w-2.5 h-2.5 rounded-full bg-blue-600 animate-pulse"></span>
          <span>{liveLocation ? 'Canlı Konumuma Odaklan' : 'Canlı Konumumu Aç'}</span>
        </button>
      </div>
    </div>
  );
};
