import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, MapPin, Search } from 'lucide-react';
import { resolveActivatedArea } from '../../lib/puneAreas';

const STORE_HQ = { lat: 18.4916667, lng: 73.8190278 };

const PIN_ICON = L.divIcon({
  className: 'andes-mgr-pin',
  html: `<div style="width:24px;height:24px;border-radius:9999px 9999px 9999px 0;background:#1d4ed8;border:3px solid #ffffff;box-shadow:0 4px 12px rgba(15,23,42,0.35);transform:rotate(-45deg);"></div>`,
  iconSize: [24, 24],
  iconAnchor: [12, 24],
});

export default function OrderLocationPinPicker({
  latitude = null,
  longitude = null,
  addressText = '',
  onChange,
}) {
  const mapElRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const onChangeRef = useRef(onChange);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [label, setLabel] = useState('');

  useEffect(() => {
    onChangeRef.current = onChange;
  });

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
    if (!mapElRef.current || mapRef.current) return;
    const initLat = Number.isFinite(Number(latitude)) && Number(latitude) !== 0 ? Number(latitude) : STORE_HQ.lat;
    const initLng = Number.isFinite(Number(longitude)) && Number(longitude) !== 0 ? Number(longitude) : STORE_HQ.lng;

    const map = L.map(mapElRef.current, {
      center: [initLat, initLng],
      zoom: Number.isFinite(Number(latitude)) && Number(latitude) !== 0 ? 16 : 13,
      zoomControl: true,
    });
    const esri = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      { attribution: '© Esri', maxZoom: 19 }
    );
    const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap',
      maxZoom: 19,
    });
    esri.on('tileerror', () => {
      if (!map.hasLayer(osm)) osm.addTo(map);
    });
    esri.addTo(map);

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
    setTimeout(() => map.invalidateSize(), 150);

    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSearch = async () => {
    const q = query.trim() || addressText.trim();
    if (q.length < 3) return;
    setSearching(true);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
        `${q}, Pune`
      )}&viewbox=73.68,18.72,74.05,18.38&bounded=1&limit=5`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        setResults(Array.isArray(data) ? data : []);
      }
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handleUseGps = () => {
    if (!navigator.geolocation) return;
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
      () => setLocating(false),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <Search size={13} className="text-slate-400 shrink-0" />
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
              className="w-full text-xs outline-none bg-transparent text-slate-800"
            />
            <button
              type="button"
              onClick={handleSearch}
              disabled={searching}
              className="text-[11px] font-semibold text-blue-700 hover:underline shrink-0"
            >
              {searching ? '...' : 'Find'}
            </button>
          </div>
          {results.length > 0 && (
            <div className="absolute z-[1200] left-0 right-0 mt-1 rounded-lg border border-slate-200 bg-white shadow-lg max-h-36 overflow-y-auto divide-y divide-slate-100">
              {results.map((r) => (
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
                  className="w-full px-2.5 py-1.5 text-left text-[11px] text-slate-700 hover:bg-blue-50"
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
          className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 shrink-0"
        >
          <Crosshair size={12} />
          {locating ? 'Locating…' : 'GPS'}
        </button>
      </div>
      <div ref={mapElRef} className="h-44 w-full rounded-lg border border-slate-200 overflow-hidden" />
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-blue-800">
        <MapPin size={12} className="shrink-0" />
        <span className="truncate">
          {label || (Number.isFinite(Number(latitude)) && Number(latitude) !== 0
            ? `${Number(latitude).toFixed(5)}, ${Number(longitude).toFixed(5)}`
            : 'Tap map or drag pin')}
        </span>
      </div>
    </div>
  );
}
