/**
 * Unified zero-API-key Esri basemap system + neutral pitch-black Google Maps dark styles.
 * Never uses openstreetmap.fr/hot, tile.openstreetmap.org, or navy hues.
 */

export const MAP_THEME_OPTIONS = [
  { id: 'auto', label: 'Auto' },
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'street', label: 'Street' },
  { id: 'satellite', label: 'Satellite' },
];

export const ESRI_BASEMAPS = {
  dark: {
    id: 'dark',
    label: 'Dark',
    baseUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    refUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, OpenStreetMap',
    maxZoom: 16,
    bgColor: '#09090b',
    isDarkSurface: true,
  },
  light: {
    id: 'light',
    label: 'Light',
    baseUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    refUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ',
    maxZoom: 16,
    bgColor: '#f4f4f6',
    isDarkSurface: false,
  },
  street: {
    id: 'street',
    label: 'Street',
    baseUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    refUrl: null,
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, USGS',
    maxZoom: 19,
    bgColor: '#eef0f2',
    isDarkSurface: false,
  },
  satellite: {
    id: 'satellite',
    label: 'Satellite',
    baseUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    refUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Esri, Maxar, Earthstar Geographics',
    maxZoom: 19,
    bgColor: '#09090b',
    isDarkSurface: true,
  },
};

export function readIsDarkTheme() {
  if (typeof document === 'undefined') return true;
  return document.documentElement.getAttribute('data-theme') !== 'light';
}

export function resolveEsriBasemap(mode = 'auto', isDark = readIsDarkTheme()) {
  const key = String(mode || 'auto').toLowerCase();
  if (key === 'auto') {
    return isDark ? ESRI_BASEMAPS.dark : ESRI_BASEMAPS.light;
  }
  return ESRI_BASEMAPS[key] || (isDark ? ESRI_BASEMAPS.dark : ESRI_BASEMAPS.light);
}

/**
 * Replaces existing Esri tile layers on a Leaflet map cleanly.
 * Returns added layers and updates prevLayersRef.current when passed.
 */
export function applyLeafletEsriBasemap(L, map, mode = 'auto', isDark = readIsDarkTheme(), prevLayersRef = null) {
  if (!L || !map) return [];

  if (prevLayersRef && Array.isArray(prevLayersRef.current)) {
    prevLayersRef.current.forEach((layer) => {
      try {
        map.removeLayer(layer);
      } catch {
        // ignore detached layer
      }
    });
  }

  const preset = resolveEsriBasemap(mode, isDark);
  const container = typeof map.getContainer === 'function' ? map.getContainer() : null;
  if (container) {
    container.style.backgroundColor = preset.bgColor;
  }

  const layers = [];
  const baseLayer = L.tileLayer(preset.baseUrl, {
    attribution: preset.attribution,
    maxNativeZoom: preset.maxZoom,
    maxZoom: 19,
    crossOrigin: true,
  });
  baseLayer.addTo(map);
  if (typeof baseLayer.bringToBack === 'function') baseLayer.bringToBack();
  layers.push(baseLayer);

  if (preset.refUrl) {
    if (typeof map.getPane === 'function' && typeof map.createPane === 'function' && !map.getPane('esriRefPane')) {
      const p = map.createPane('esriRefPane');
      p.style.zIndex = '250';
      p.style.pointerEvents = 'none';
    }
    const refLayer = L.tileLayer(preset.refUrl, {
      maxNativeZoom: preset.maxZoom,
      maxZoom: 19,
      opacity: preset.id === 'satellite' ? 0.92 : 0.85,
      pane: typeof map.getPane === 'function' && map.getPane('esriRefPane') ? 'esriRefPane' : 'overlayPane',
      crossOrigin: true,
    });
    refLayer.addTo(map);
    layers.push(refLayer);
  }

  if (prevLayersRef) {
    prevLayersRef.current = layers;
  }
  return layers;
}

// Neutral pitch-black carbon Google Maps style (zero navy hue).
export const GOOGLE_DARK_MAP_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#0c0c0e' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0c0c0e' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#8e8e93' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#c4c4cc' }] },
  { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#6e6e73' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#121214' }] },
  { featureType: 'poi.park', elementType: 'labels.text.fill', stylers: [{ color: '#52525b' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#1c1c1f' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#121214' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#8a8a93' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#27272a' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#18181b' }] },
  { featureType: 'road.highway', elementType: 'labels.text.fill', stylers: [{ color: '#d4d4d8' }] },
  { featureType: 'transit', elementType: 'geometry', stylers: [{ color: '#18181b' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#050506' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#52525b' }] },
];
