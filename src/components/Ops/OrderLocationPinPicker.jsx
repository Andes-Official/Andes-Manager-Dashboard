import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, Layers, MapPin, Search } from 'lucide-react';
import { resolveActivatedArea } from '../../lib/puneAreas';
import {
  MAP_THEME_OPTIONS,
  applyLeafletEsriBasemap,
  readIsDarkTheme,
  resolveEsriBasemap,
} from '../../lib/mapThemes';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';

const STORE_HQ = { lat: 18.4916667, lng: 73.8190278 };

const PIN_ICON = L.divIcon({
  className: 'andes-mgr-pin',
  html: `<div style="width:24px;height:24px;border-radius:9999px 9999px 9999px 0;background:#1390f1;border:3px solid #ffffff;box-shadow:0 4px 12px rgba(0,0,0,0.45);transform:rotate(-45deg);"></div>`,
  iconSize: [24, 24],
  iconAnchor: [12, 24],
});

export default function OrderLocationPinPicker({
  latitude = null,
  longitude = null,
  addressText = '',
  onChange,
}) {
  const { notify } = useConsoleNotice();
  const mapElRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const tileLayersRef = useRef([]);
  const onChangeRef = useRef(onChange);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [label, setLabel] = useState('');
  const [mapTheme, setMapTheme] = useState('auto');
  const [isDark, setIsDark] = useState(() => readIsDarkTheme());

  useEffect(() => {
    onChangeRef.current = onChange;
  });

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const sync = () => setIsDark(readIsDarkTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  const emitPoint = async (lat, lng, source = 'map_pin') => {
    const detectedArea =
      resolveActivatedArea({ text: addressText, lat, lng, allowStoreHqFallback: false }) || '';
    setLabel(`${lat.toFixed(5)}, ${lng.toFixed(5)}${detectedArea ? ` · ${detectedArea}` : ''}`);
    onChangeRef.current?.({
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lng.toFixed(6)),
      area: detectedArea,
      selectionSource: source,
    });
  };

  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return undefined;
    const initLat = Number.isFinite(Number(latitude)) && Number(latitude) !== 0 ? Number(latitude) : STORE_HQ.lat;
    const initLng = Number.isFinite(Number(longitude)) && Number(longitude) !== 0 ? Number(longitude) : STORE_HQ.lng;

    const map = L.map(mapElRef.current, {
      center: [initLat, initLng],
      zoom: Number.isFinite(Number(latitude)) && Number(latitude) !== 0 ? 16 : 13,
      zoomControl: true,
    });

    applyLeafletEsriBasemap(L, map, mapTheme, isDark, tileLayersRef);

    const marker = L.marker([initLat, initLng], { draggable: true, icon: PIN_ICON }).addTo(map);
    marker.on('dragend', () => {
      const p = marker.getLatLng();
      emitPoint(p.lat, p.lng, 'map_pin');
    });
    map.on('click', (e) => {
      marker.setLatLng(e.latlng);
      emitPoint(e.latlng.lat, e.latlng.lng, 'map_pin');
    });

    mapRef.current = map;
    markerRef.current = marker;
    const t = window.setTimeout(() => map.invalidateSize(), 150);

    return () => {
      window.clearTimeout(t);
      tileLayersRef.current = [];
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const latNum = Number(latitude);
    const lngNum = Number(longitude);
    if (!Number.isFinite(latNum) || !Number.isFinite(lngNum) || (latNum === 0 && lngNum === 0)) return;
    if (markerRef.current && mapRef.current) {
      const cur = markerRef.current.getLatLng();
      if (Math.abs(cur.lat - latNum) > 0.0001 || Math.abs(cur.lng - lngNum) > 0.0001) {
        markerRef.current.setLatLng([latNum, lngNum]);
        mapRef.current.setView([latNum, lngNum], Math.max(mapRef.current.getZoom(), 15));
      }
    }
  }, [latitude, longitude]);

  useEffect(() => {
    if (!mapRef.current) return;
    applyLeafletEsriBasemap(L, mapRef.current, mapTheme, isDark, tileLayersRef);
  }, [mapTheme, isDark]);

  const handleSearch = async () => {
    const q = query.trim() || addressText.trim();
    if (q.length < 3) {
      notify.info('Enter at least 3 characters', { message: 'Type a society, road, or landmark in Pune to search.' });
      return;
    }
    setSearching(true);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
        `${q}, Pune`
      )}&viewbox=73.68,18.72,74.05,18.38&bounded=1&limit=5`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`Location lookup failed (${res.status})`);
      const data = await res.json();
      const list = Array.isArray(data) ? data : [];
      setResults(list);
      if (list.length === 0) {
        notify.info('No matching location found', { message: `No Pune results for "${q}". Try tapping the map directly.` });
      }
    } catch (err) {
      setResults([]);
      notify.error(err, { action: 'pin_picker.search', title: 'Search failed' });
    } finally {
      setSearching(false);
    }
  };

  const handleUseGps = () => {
    if (!navigator.geolocation) {
      notify.warn('GPS unavailable', { message: 'Geolocation is not supported in this browser.' });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude: lat, longitude: lng } = pos.coords;
        if (mapRef.current && markerRef.current) {
          markerRef.current.setLatLng([lat, lng]);
          mapRef.current.setView([lat, lng], 16, { animate: true });
        }
        setLocating(false);
        emitPoint(lat, lng, 'gps_auto');
      },
      (err) => {
        setLocating(false);
        notify.warn('Could not read GPS', { message: err?.message || 'Allow location permission or drop the pin manually.' });
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const activePreset = resolveEsriBasemap(mapTheme, isDark);

  return (
    <div
      className="ck-bento"
      style={{
        padding: 10,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        background: 'var(--ck-surface-2)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              borderRadius: 10,
              border: '1px solid var(--ck-border-strong)',
              background: 'var(--ck-surface)',
              padding: '5px 10px',
            }}
          >
            <Search size={13} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSearch();
                }
              }}
              placeholder="Search society or landmark in Pune"
              style={{
                width: '100%',
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: 'var(--ck-text)',
                fontSize: 12,
              }}
            />
            <button
              type="button"
              onClick={handleSearch}
              disabled={searching}
              className="ck-btn-ghost"
              style={{ padding: '2px 6px', fontSize: 11, color: 'var(--ck-accent-2)' }}
            >
              {searching ? '...' : 'Find'}
            </button>
          </div>
          {results.length > 0 && (
            <div
              style={{
                position: 'absolute',
                zIndex: 1200,
                left: 0,
                right: 0,
                marginTop: 4,
                borderRadius: 10,
                border: '1px solid var(--ck-border-strong)',
                background: 'var(--ck-surface)',
                boxShadow: 'var(--ck-shadow-md)',
                maxHeight: 152,
                overflowY: 'auto',
              }}
            >
              {results.map((r, idx) => (
                <button
                  key={r.place_id}
                  type="button"
                  onClick={() => {
                    const lat = Number(r.lat);
                    const lng = Number(r.lon);
                    setResults([]);
                    setQuery(String(r.display_name || '').split(',').slice(0, 3).join(',').trim());
                    if (mapRef.current && markerRef.current) {
                      markerRef.current.setLatLng([lat, lng]);
                      mapRef.current.setView([lat, lng], 16, { animate: true });
                    }
                    emitPoint(lat, lng, 'map_pin');
                  }}
                  style={{
                    width: '100%',
                    padding: '7px 10px',
                    textAlign: 'left',
                    fontSize: 11.5,
                    color: 'var(--ck-text)',
                    background: 'transparent',
                    border: 'none',
                    borderBottom: idx === results.length - 1 ? 'none' : '1px solid var(--ck-border)',
                    cursor: 'pointer',
                  }}
                >
                  {r.display_name}
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={handleUseGps}
          disabled={locating}
          className="ck-btn-secondary"
          style={{
            padding: '6px 10px',
            fontSize: 11,
            borderColor: 'var(--ck-accent-border)',
            background: 'var(--ck-accent-soft)',
            color: 'var(--ck-accent-2)',
            flexShrink: 0,
          }}
        >
          <Crosshair size={12} />
          {locating ? 'Locating…' : 'GPS'}
        </button>
      </div>

      <div style={{ position: 'relative' }}>
        <div
          ref={mapElRef}
          style={{
            height: 176,
            width: '100%',
            borderRadius: 10,
            border: '1px solid var(--ck-border-strong)',
            overflow: 'hidden',
            background: activePreset.bgColor,
          }}
        />
        <div
          style={{
            position: 'absolute',
            right: 8,
            top: 8,
            zIndex: 420,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            borderRadius: 8,
            border: '1px solid var(--ck-border-strong)',
            background: 'var(--ck-surface-frosted)',
            backdropFilter: 'blur(8px)',
            WebkitBackdropFilter: 'blur(8px)',
            padding: 3,
            boxShadow: 'var(--ck-shadow-sm)',
          }}
        >
          <Layers size={10} style={{ color: 'var(--ck-text-muted)', margin: '0 3px' }} />
          {MAP_THEME_OPTIONS.map((opt) => {
            const active = mapTheme === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMapTheme(opt.id)}
                style={{
                  border: 'none',
                  borderRadius: 6,
                  padding: '2px 6px',
                  fontSize: 9.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: active ? 'var(--ck-accent)' : 'transparent',
                  color: active ? '#ffffff' : 'var(--ck-text-dim)',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        className="tabular"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          fontSize: 11,
          fontWeight: 600,
          color: 'var(--ck-accent-2)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          <MapPin size={12} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {label || (Number.isFinite(Number(latitude)) && Number(latitude) !== 0
              ? `${Number(latitude).toFixed(5)}, ${Number(longitude).toFixed(5)}`
              : 'Tap map or drag pin')}
          </span>
        </span>
        <span style={{ fontSize: 10, color: 'var(--ck-text-muted)', flexShrink: 0 }}>
          Esri · {activePreset.label}
        </span>
      </div>
    </div>
  );
}
