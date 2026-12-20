import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  ExternalLink,
  Loader2,
  MapPin,
  Navigation,
  Pencil,
  Radio,
  RefreshCw,
  Route,
  Search,
  UserCheck,
  X,
} from 'lucide-react';
import { collection, doc, limit, onSnapshot, query } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../../firebase';
import { ALL_AREA_NAMES, directActivatedMatch, normalizeAreaKey } from '../../lib/puneAreas';

const SYSTEM_AREA_SET = new Set(ALL_AREA_NAMES);
const HQ_LAT = 18.4916667;
const HQ_LNG = 73.8190278;
const LIVE_WINDOW_MS = 12 * 60 * 1000;

function toMillis(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (typeof val.seconds === 'number') return val.seconds * 1000 + Math.floor((val.nanoseconds || 0) / 1e6);
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatAge(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 'Unknown';
  const sec = Math.floor(ageMs / 1000);
  if (sec < 60) return 'Just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  if (hr < 24) return remMin > 0 ? `${hr}h ${remMin}m ago` : `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function formatIstTime(ms) {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return '—';
  }
}

function normalizeLiveDoc(id, data) {
  if (!data) return null;
  const lat = Number(data.latitude ?? data.lat ?? data.currentLatitude);
  const lng = Number(data.longitude ?? data.lng ?? data.currentLongitude);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
  const updatedAtMs = Math.max(
    toMillis(data.updatedAt),
    toMillis(data.timestamp),
    toMillis(data.locationUpdatedAt),
    toMillis(data.lastPingAt)
  );
  const rawTrail = Array.isArray(data.trail) ? data.trail : [];
  const trail = rawTrail
    .map((pt) => {
      const pLat = Number(pt?.lat ?? pt?.latitude);
      const pLng = Number(pt?.lng ?? pt?.longitude);
      if (!Number.isFinite(pLat) || !Number.isFinite(pLng) || (pLat === 0 && pLng === 0)) return null;
      return {
        lat: pLat,
        lng: pLng,
        atMs: toMillis(pt?.at ?? pt?.atMs ?? pt?.ts ?? pt?.timestamp),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.atMs - b.atMs);
  return {
    id,
    riderName: data.riderName || data.name || '',
    lat: hasCoords ? lat : null,
    lng: hasCoords ? lng : null,
    updatedAtMs,
    accuracy: Number.isFinite(Number(data.accuracy)) ? Math.round(Number(data.accuracy)) : null,
    activeOrderId: data.activeOrderId || data.orderId || '',
    status: String(data.status || data.mode || '').toLowerCase(),
    isActive: data.isActive !== false && data.signedOut !== true,
    onDuty: data.onDuty === true,
    distanceKm: hasCoords ? haversineKm(HQ_LAT, HQ_LNG, lat, lng) : null,
    trail,
    trailDate: data.trailDate || '',
  };
}

function buildMapsRouteUrl(row) {
  const pts = row.trail || [];
  if (pts.length >= 2) {
    const origin = `${pts[0].lat},${pts[0].lng}`;
    const dest = `${pts[pts.length - 1].lat},${pts[pts.length - 1].lng}`;
    const middle = pts.slice(1, -1);
    const step = Math.max(1, Math.ceil(middle.length / 8));
    const waypoints = middle
      .filter((_, i) => i % step === 0)
      .slice(0, 8)
      .map((p) => `${p.lat},${p.lng}`)
      .join('|');
    return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ''}&travelmode=driving`;
  }
  if (row.lat != null && row.lng != null) {
    return `https://www.google.com/maps?q=${row.lat},${row.lng}`;
  }
  return `https://www.google.com/maps?q=${HQ_LAT},${HQ_LNG}`;
}

function canonicalizeRiderAreas(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const canon = directActivatedMatch(raw);
    if (canon && SYSTEM_AREA_SET.has(canon) && !seen.has(canon)) {
      seen.add(canon);
      out.push(canon);
    }
  }
  return out;
}

const errMsg = (e) =>
  e && e.message ? String(e.message).replace(/^.*?:\s(?=[A-Z])/, '') : 'Request failed.';

export default function RidersTab({ permissions, isAdmin = false, isDeveloper = false, isViewer = false }) {
  const [riders, setRiders] = useState(null);
  const [liveLocationsMap, setLiveLocationsMap] = useState({});
  const [viewMode, setViewMode] = useState('roster'); // roster | live
  const [liveFilter, setLiveFilter] = useState('all'); // all | live | in_transit | on_duty
  const [focusedRiderId, setFocusedRiderId] = useState('');
  const [expandedTrailId, setExpandedTrailId] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [autoAssignConfigOn, setAutoAssignConfigOn] = useState(false);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // all | on_duty | auto_on | no_region
  const [busyId, setBusyId] = useState('');
  const [globalBusy, setGlobalBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [editingAreasRider, setEditingAreasRider] = useState(null);
  const [draftAreas, setDraftAreas] = useState([]);
  const [areaSearch, setAreaSearch] = useState('');
  const [savingAreas, setSavingAreas] = useState(false);
  const [editingProfileRider, setEditingProfileRider] = useState(null);
  const [profileForm, setProfileForm] = useState({
    name: '',
    phone: '',
    email: '',
    vehicleNumber: '',
    notes: '',
    password: '',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState(null);

  const canEditRiders =
    !isViewer && Boolean(isAdmin || isDeveloper || permissions?.canManageRiders);
  const canEditRiderDetails =
    !isViewer && Boolean(isAdmin || isDeveloper);

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'riders'), limit(300)),
        (snap) => {
          setRiders(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        },
        (err) => setError(err?.message || 'Could not load riders.')
      ),
    []
  );

  useEffect(
    () =>
      onSnapshot(
        doc(db, 'store_settings', 'config'),
        (snap) => {
          setAutoAssignConfigOn(snap.data()?.autoAssignmentEnabled === true);
        },
        () => {}
      ),
    []
  );

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'rider_live_locations'), limit(300)),
        (snap) => {
          const next = {};
          snap.docs.forEach((d) => {
            const norm = normalizeLiveDoc(d.id, d.data());
            if (norm) next[d.id] = norm;
          });
          setLiveLocationsMap(next);
        },
        () => {}
      ),
    []
  );

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const flashNotice = (msg) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(''), 6000);
  };

  const callFn = (name, payload) =>
    httpsCallable(functions, name)(payload).then((r) => r.data);

  const dispatchRiders = useMemo(
    () =>
      (riders || [])
        .filter((r) => !r.removedAt && r.isActive !== false && r.role !== 'admin' && r.role !== 'riderManager')
        .sort((a, b) => {
          if ((a.onDuty === true) !== (b.onDuty === true)) return a.onDuty === true ? -1 : 1;
          return String(a.name || '').localeCompare(String(b.name || ''));
        }),
    [riders]
  );

  const stats = useMemo(() => {
    const onDutyCount = dispatchRiders.filter((r) => r.onDuty === true).length;
    const eligibleAutoCount = dispatchRiders.filter(
      (r) =>
        r.onDuty === true &&
        r.autoAssignEnabled !== false &&
        canonicalizeRiderAreas(r.assignedAreas).length > 0
    ).length;
    const coveredSet = new Set();
    for (const r of dispatchRiders) {
      for (const a of canonicalizeRiderAreas(r.assignedAreas)) coveredSet.add(a);
    }
    return {
      total: dispatchRiders.length,
      onDutyCount,
      eligibleAutoCount,
      coveredAreasCount: coveredSet.size,
    };
  }, [dispatchRiders]);

  const filteredRiders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dispatchRiders.filter((r) => {
      const areas = canonicalizeRiderAreas(r.assignedAreas);
      if (filterMode === 'on_duty' && r.onDuty !== true) return false;
      if (filterMode === 'auto_on' && (r.autoAssignEnabled === false || areas.length === 0)) {
        return false;
      }
      if (filterMode === 'no_region' && areas.length > 0) return false;
      if (!q) return true;
      return [r.name, r.phone, r.email, ...areas].some((v) =>
        String(v || '').toLowerCase().includes(q)
      );
    });
  }, [dispatchRiders, filterMode, search]);

  const liveRows = useMemo(() => {
    const seen = new Set();
    const rows = [];
    const pushRow = (riderId, riderObj, liveObj) => {
      seen.add(riderId);
      const fallbackLat = Number(riderObj?.currentLatitude);
      const fallbackLng = Number(riderObj?.currentLongitude);
      const hasFallback =
        Number.isFinite(fallbackLat) && Number.isFinite(fallbackLng) && !(fallbackLat === 0 && fallbackLng === 0);
      const lat = liveObj?.lat ?? (hasFallback ? fallbackLat : null);
      const lng = liveObj?.lng ?? (hasFallback ? fallbackLng : null);
      const updatedAtMs = Math.max(
        liveObj?.updatedAtMs || 0,
        toMillis(riderObj?.locationUpdatedAt)
      );
      const ageMs = updatedAtMs > 0 ? Math.max(0, nowMs - updatedAtMs) : Infinity;
      const isLive = lat != null && lng != null && updatedAtMs > 0 && ageMs <= LIVE_WINDOW_MS && liveObj?.isActive !== false;
      const isOnDuty = riderObj ? riderObj.onDuty === true : Boolean(liveObj?.onDuty);
      const activeOrderId = liveObj?.activeOrderId || '';
      const isTransit =
        isLive &&
        (liveObj?.status === 'in_transit' ||
          liveObj?.status === 'active_transit' ||
          liveObj?.status === 'en_route' ||
          Boolean(activeOrderId));
      const statusBucket = isTransit
        ? 'in_transit'
        : isLive
          ? 'on_duty'
          : isOnDuty
            ? 'standby'
            : 'offline';
      const distanceKm = lat != null && lng != null ? haversineKm(HQ_LAT, HQ_LNG, lat, lng) : null;
      rows.push({
        id: riderId,
        name: riderObj?.name || liveObj?.riderName || 'Rider',
        phone: riderObj?.phone || '',
        email: riderObj?.email || '',
        vehicleNumber: riderObj?.vehicleNumber || '',
        activeOrderCount: Number(riderObj?.activeOrderCount) || 0,
        activeOrderId,
        lat,
        lng,
        updatedAtMs,
        ageMs,
        accuracy: liveObj?.accuracy ?? null,
        distanceKm,
        isLive,
        isTransit,
        isOnDuty,
        statusBucket,
        trail: liveObj?.trail || [],
        trailDate: liveObj?.trailDate || '',
      });
    };

    for (const r of dispatchRiders) {
      pushRow(r.id, r, liveLocationsMap[r.id] || null);
    }
    for (const [id, liveObj] of Object.entries(liveLocationsMap)) {
      if (!seen.has(id) && liveObj.isActive) {
        pushRow(id, null, liveObj);
      }
    }

    const rank = { in_transit: 0, on_duty: 1, standby: 2, offline: 3 };
    return rows.sort((a, b) => {
      if (rank[a.statusBucket] !== rank[b.statusBucket]) return rank[a.statusBucket] - rank[b.statusBucket];
      if (a.updatedAtMs !== b.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
      return String(a.name).localeCompare(String(b.name));
    });
  }, [dispatchRiders, liveLocationsMap, nowMs]);

  const liveStats = useMemo(() => {
    const liveNow = liveRows.filter((r) => r.isLive).length;
    const inTransit = liveRows.filter((r) => r.statusBucket === 'in_transit').length;
    const onDuty = liveRows.filter((r) => r.statusBucket === 'on_duty').length;
    const offline = liveRows.filter((r) => r.statusBucket === 'offline').length;
    return { liveNow, inTransit, onDuty, offline };
  }, [liveRows]);

  const filteredLiveRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return liveRows.filter((r) => {
      if (liveFilter === 'live' && !r.isLive) return false;
      if (liveFilter === 'in_transit' && r.statusBucket !== 'in_transit') return false;
      if (liveFilter === 'on_duty' && !r.isOnDuty && r.statusBucket !== 'on_duty') return false;
      if (!q) return true;
      return [r.name, r.phone, r.email, r.vehicleNumber, r.activeOrderId].some((v) =>
        String(v || '').toLowerCase().includes(q)
      );
    });
  }, [liveRows, liveFilter, search]);

  const activeFocusRow = useMemo(() => {
    if (focusedRiderId) {
      const hit = filteredLiveRows.find((r) => r.id === focusedRiderId && r.lat != null && r.lng != null);
      if (hit) return hit;
    }
    return filteredLiveRows.find((r) => r.lat != null && r.lng != null) || null;
  }, [filteredLiveRows, focusedRiderId]);

  const liveRowById = useMemo(() => {
    const m = new Map();
    for (const row of liveRows) m.set(row.id, row);
    return m;
  }, [liveRows]);

  const areaOwnerMap = useMemo(() => {
    const m = new Map();
    for (const r of dispatchRiders) {
      if (editingAreasRider && r.id === editingAreasRider.id) continue;
      for (const a of canonicalizeRiderAreas(r.assignedAreas)) {
        if (!m.has(a)) m.set(a, r.name || 'Another rider');
      }
    }
    return m;
  }, [dispatchRiders, editingAreasRider]);

  const toggleGlobalAutoAssign = () => {
    if (!canEditRiders || globalBusy) return;
    const next = !autoAssignConfigOn;
    setPendingConfirm({
      title: `Turn System Auto-Assignment ${next ? 'ON' : 'OFF'}?`,
      body: next
        ? 'Turning auto-assignment ON will automatically assign new and eligible orders to on-duty riders matching each area (or nearest configured rider).'
        : 'Turning auto-assignment OFF pauses automatic dispatch for incoming orders until you turn it back ON.',
      confirmLabel: next ? 'Turn ON Auto-Assign' : 'Turn OFF Auto-Assign',
      tone: next ? 'primary' : 'amber',
      onConfirm: async () => {
        setGlobalBusy(true);
        setError('');
        try {
          await callFn('adminSetAutoAssignment', { enabled: next });
          flashNotice(`System auto-assignment turned ${next ? 'ON' : 'OFF'}.`);
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setGlobalBusy(false);
        }
      },
    });
  };

  const runAutoAssignNow = () => {
    if (!canEditRiders || globalBusy) return;
    setPendingConfirm({
      title: 'Run Auto-Assign Now?',
      body: 'This will scan currently unassigned orders and immediately assign eligible ones to available on-duty riders based on area and proximity.',
      confirmLabel: 'Run Auto-Assign Now',
      tone: 'primary',
      onConfirm: async () => {
        setGlobalBusy(true);
        setError('');
        try {
          const res = await callFn('adminRetryAssignment', {});
          flashNotice(
            `Auto-assign finished: ${res?.assigned ?? 0} assigned, ${res?.remaining ?? 0} waiting.`
          );
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setGlobalBusy(false);
        }
      },
    });
  };

  const toggleRiderDuty = (r) => {
    if (!canEditRiders || busyId) return;
    const next = r.onDuty !== true;
    const name = r.name || 'Rider';
    setPendingConfirm({
      title: `Mark ${name} ${next ? 'On Duty' : 'Off Duty'}?`,
      body: next
        ? `${name} will appear On Duty and become eligible for dispatch and auto-assignment in their configured areas.`
        : `${name} will be marked Off Duty and skipped by automatic rider assignment.`,
      confirmLabel: next ? 'Mark On Duty' : 'Mark Off Duty',
      tone: next ? 'primary' : 'amber',
      onConfirm: async () => {
        setBusyId(r.id);
        setError('');
        try {
          await callFn('setRiderRole', { riderId: r.id, onDuty: next });
          flashNotice(`${name} marked ${next ? 'On Duty' : 'Off Duty'}.`);
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setBusyId('');
        }
      },
    });
  };

  const toggleRiderAutoAssign = (r) => {
    if (!canEditRiders || busyId) return;
    const next = r.autoAssignEnabled === false;
    const name = r.name || 'Rider';
    setPendingConfirm({
      title: `Turn Auto-Assign ${next ? 'ON' : 'OFF'} for ${name}?`,
      body: next
        ? `Auto-assignment will be enabled for ${name}. Any matching unassigned open orders for today may be assigned to them right away.`
        : `${name} will stop receiving automatic assignments and only take orders you assign manually.`,
      confirmLabel: next ? 'Enable Auto-Assign' : 'Disable Auto-Assign',
      tone: next ? 'primary' : 'amber',
      onConfirm: async () => {
        setBusyId(r.id);
        setError('');
        try {
          const res = await callFn('setRiderRole', { riderId: r.id, autoAssignEnabled: next });
          flashNotice(
            `Auto-assign for ${name}: ${next ? 'Yes' : 'No'}${
              next && res?.assignedOrders > 0 ? ` (${res.assignedOrders} today's open orders assigned)` : ''
            }.`
          );
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setBusyId('');
        }
      },
    });
  };

  const openAreaModal = (r) => {
    setEditingAreasRider(r);
    setDraftAreas(canonicalizeRiderAreas(r.assignedAreas));
    setAreaSearch('');
  };

  const openProfileModal = (r) => {
    setEditingProfileRider(r);
    setProfileForm({
      name: r.name || '',
      phone: r.phone || '',
      email: r.email || '',
      vehicleNumber: r.vehicleNumber || '',
      notes: r.notes || '',
      password: '',
    });
  };

  const saveRiderProfile = async (e) => {
    e.preventDefault();
    if (!editingProfileRider || savingProfile || !canEditRiderDetails) return;
    const cleanName = profileForm.name.trim().replace(/\s+/g, ' ');
    const cleanEmail = profileForm.email.trim().toLowerCase();
    const cleanPhone = profileForm.phone
      .replace(/[\s-]/g, '')
      .replace(/^(\+91|91)(?=\d{10}$)/, '');
    const cleanVehicle = profileForm.vehicleNumber.trim().replace(/\s+/g, ' ').toUpperCase();
    const cleanNotes = profileForm.notes.trim();
    const cleanPassword = profileForm.password;

    if (cleanName.length < 2 || cleanName.length > 60) {
      setError("Enter the rider's name (2 to 60 characters).");
      return;
    }
    if (cleanPhone && !/^[6-9]\d{9}$/.test(cleanPhone)) {
      setError('Enter a valid 10 digit mobile number.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (cleanPassword && (cleanPassword.length < 8 || cleanPassword.length > 64)) {
      setError('The new password must be 8 to 64 characters.');
      return;
    }

    setSavingProfile(true);
    setError('');
    try {
      const payload = {
        riderId: editingProfileRider.id,
        name: cleanName,
        phone: cleanPhone,
        email: cleanEmail,
        vehicleNumber: cleanVehicle,
        notes: cleanNotes,
      };
      if (cleanPassword) payload.password = cleanPassword;
      const res = await callFn('adminUpdateRider', payload);
      flashNotice(
        res?.passwordChanged
          ? `Updated ${cleanName}. Password changed and all active Rider App sessions were signed out.`
          : `Updated rider details for ${cleanName}.`
      );
      setEditingProfileRider(null);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const saveAreas = async () => {
    if (!editingAreasRider || savingAreas || !canEditRiders) return;
    setSavingAreas(true);
    setError('');
    try {
      const payload = { riderId: editingAreasRider.id, assignedAreas: draftAreas };
      if (draftAreas.length === 0) payload.autoAssignEnabled = false;
      const res = await callFn('setRiderRole', payload);
      flashNotice(
        `Updated areas for ${editingAreasRider.name || 'Rider'}${
          res?.assignedOrders > 0 ? ` (${res.assignedOrders} open orders assigned)` : ''
        }.`
      );
      setEditingAreasRider(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSavingAreas(false);
    }
  };

  const filteredSystemAreas = useMemo(() => {
    const q = areaSearch.trim().toLowerCase();
    return ALL_AREA_NAMES.filter((name) => !q || name.toLowerCase().includes(q));
  }, [areaSearch]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 14px',
            borderRadius: 12,
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#991b1b',
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError('')}
            style={{ border: 'none', background: 'transparent', color: '#991b1b', cursor: 'pointer' }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {notice && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 12,
            background: '#eff6ff',
            border: '1px solid #bfdbfe',
            color: '#1e3a8a',
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          {notice}
        </div>
      )}

      {/* Top System Auto-Assignment Banner */}
      <div
        className="panel"
        style={{
          padding: 18,
          background: 'linear-gradient(135deg, #eff6ff 0%, #f8fafc 100%)',
          border: '1px solid #bfdbfe',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 14,
        }}
      >
        <div style={{ maxWidth: 640 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Navigation size={17} style={{ color: '#1d4ed8' }} />
            <span style={{ fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
              Area &amp; Proximity Auto-Assignment
            </span>
            <span
              style={{
                borderRadius: 999,
                padding: '2px 10px',
                fontSize: 11,
                fontWeight: 800,
                background: autoAssignConfigOn ? '#1d4ed8' : '#e2e8f0',
                color: autoAssignConfigOn ? '#ffffff' : '#334155',
              }}
            >
              {autoAssignConfigOn ? 'ON' : 'OFF'}
            </span>
          </div>
          <p style={{ marginTop: 6, marginBottom: 0, fontSize: 12.5, color: '#475569', lineHeight: 1.5 }}>
            Backend resolves every order to our 19 system areas and auto-assigns to eligible on-duty riders configured here (or the nearest configured rider by proximity). Riders with no region or Auto-Assign set to No are never auto-assigned.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {canEditRiders && (
            <>
              <button
                type="button"
                disabled={globalBusy}
                onClick={runAutoAssignNow}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  borderRadius: 10,
                  border: '1px solid #93c5fd',
                  background: '#ffffff',
                  color: '#1d4ed8',
                  padding: '8px 13px',
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: globalBusy ? 'not-allowed' : 'pointer',
                }}
              >
                <RefreshCw size={13} className={globalBusy ? 'spin' : ''} />
                Auto-Assign Now
              </button>
              <button
                type="button"
                disabled={globalBusy}
                onClick={toggleGlobalAutoAssign}
                style={{
                  borderRadius: 10,
                  border: 'none',
                  background: autoAssignConfigOn ? '#1e293b' : '#2563eb',
                  color: '#ffffff',
                  padding: '8px 14px',
                  fontSize: 12.5,
                  fontWeight: 800,
                  cursor: globalBusy ? 'not-allowed' : 'pointer',
                }}
              >
                {autoAssignConfigOn ? 'Turn Auto-Assign OFF' : 'Turn Auto-Assign ON'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* View Switcher: Rider Roster vs Live Rider Tracking */}
      <div
        style={{
          display: 'inline-flex',
          alignSelf: 'flex-start',
          gap: 6,
          padding: 4,
          borderRadius: 12,
          border: '1px solid #bfdbfe',
          background: '#eff6ff',
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          onClick={() => setViewMode('roster')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            borderRadius: 9,
            border: 'none',
            padding: '7px 14px',
            fontSize: 12.5,
            fontWeight: 800,
            cursor: 'pointer',
            background: viewMode === 'roster' ? '#1d4ed8' : 'transparent',
            color: viewMode === 'roster' ? '#ffffff' : '#1e3a8a',
          }}
        >
          <MapPin size={14} />
          Rider Roster &amp; Areas
        </button>
        <button
          type="button"
          onClick={() => setViewMode('live')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            borderRadius: 9,
            border: 'none',
            padding: '7px 14px',
            fontSize: 12.5,
            fontWeight: 800,
            cursor: 'pointer',
            background: viewMode === 'live' ? '#1d4ed8' : 'transparent',
            color: viewMode === 'live' ? '#ffffff' : '#1e3a8a',
          }}
        >
          <Radio size={14} />
          Live Rider Tracking
          <span
            style={{
              borderRadius: 999,
              padding: '1px 7px',
              fontSize: 11,
              fontWeight: 800,
              background: viewMode === 'live' ? 'rgba(255,255,255,0.22)' : '#dbeafe',
              color: viewMode === 'live' ? '#ffffff' : '#1e40af',
            }}
          >
            {liveStats.liveNow}
          </span>
        </button>
      </div>

      {viewMode === 'live' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
            <div className="panel" style={{ padding: 14, borderColor: '#bfdbfe' }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>Live Now</div>
              <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#1d4ed8' }}>{liveStats.liveNow}</div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>Ping within 12 min</div>
            </div>
            <div className="panel" style={{ padding: 14, borderColor: '#c7d2fe' }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>In Transit</div>
              <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#4338ca' }}>{liveStats.inTransit}</div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>2 min cadence</div>
            </div>
            <div className="panel" style={{ padding: 14, borderColor: '#bae6fd' }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>On Duty</div>
              <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#0369a1' }}>{liveStats.onDuty}</div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>5 min / 15m parked</div>
            </div>
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>Offline</div>
              <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#475569' }}>{liveStats.offline}</div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>No recent live ping</div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 340 }}>
              <Search size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search rider, phone, order…"
                className="form-input"
                style={{ paddingLeft: 32 }}
              />
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {[
                ['all', 'All'],
                ['live', 'Live Now'],
                ['in_transit', 'In Transit'],
                ['on_duty', 'On Duty'],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLiveFilter(key)}
                  style={{
                    borderRadius: 9,
                    border: liveFilter === key ? '1px solid #2563eb' : '1px solid #e2e8f0',
                    background: liveFilter === key ? '#eff6ff' : '#ffffff',
                    color: liveFilter === key ? '#1d4ed8' : '#475569',
                    padding: '6px 12px',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14, alignItems: 'start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {filteredLiveRows.length === 0 ? (
                <div className="panel" style={{ padding: 28, textAlign: 'center', fontSize: 13, color: '#64748b', fontWeight: 600 }}>
                  No riders match this live filter right now.
                </div>
              ) : (
                filteredLiveRows.map((row) => {
                  const isFocused = activeFocusRow?.id === row.id;
                  const trailOpen = expandedTrailId === row.id;
                  const badgeStyle =
                    row.statusBucket === 'in_transit'
                      ? { bg: '#eef2ff', border: '#c7d2fe', color: '#4338ca', label: 'IN TRANSIT · 2m' }
                      : row.statusBucket === 'on_duty'
                        ? { bg: '#dbeafe', border: '#93c5fd', color: '#1e40af', label: 'ON DUTY · LIVE' }
                        : row.statusBucket === 'standby'
                          ? { bg: '#fffbeb', border: '#fde68a', color: '#b45309', label: 'STANDBY' }
                          : { bg: '#f1f5f9', border: '#cbd5e1', color: '#475569', label: 'OFFLINE' };
                  return (
                    <div
                      key={row.id}
                      className="panel"
                      style={{
                        padding: 14,
                        border: isFocused ? '1.5px solid #2563eb' : '1px solid #e2e8f0',
                        background: isFocused ? '#f8fbff' : '#ffffff',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 800, color: '#0f172a' }}>{row.name}</div>
                          <div style={{ fontSize: 11.5, color: '#64748b' }}>
                            {row.phone || row.email || '—'}
                            {row.vehicleNumber ? ` · ${row.vehicleNumber}` : ''}
                          </div>
                        </div>
                        <span
                          style={{
                            borderRadius: 999,
                            border: `1px solid ${badgeStyle.border}`,
                            background: badgeStyle.bg,
                            color: badgeStyle.color,
                            padding: '2px 9px',
                            fontSize: 10.5,
                            fontWeight: 800,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {badgeStyle.label}
                        </span>
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11.5, color: '#334155', fontWeight: 600 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Clock size={12} style={{ color: '#2563eb' }} />
                          {row.updatedAtMs > 0 ? `${formatAge(row.ageMs)} (${formatIstTime(row.updatedAtMs)})` : 'No ping yet'}
                        </span>
                        {row.distanceKm != null && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <MapPin size={12} style={{ color: '#0369a1' }} />
                            {row.distanceKm.toFixed(1)} km from HQ
                          </span>
                        )}
                        {row.activeOrderId && (
                          <span
                            style={{
                              borderRadius: 6,
                              background: '#eef2ff',
                              border: '1px solid #c7d2fe',
                              color: '#4338ca',
                              padding: '1px 7px',
                              fontSize: 11,
                              fontWeight: 700,
                            }}
                          >
                            Order #{row.activeOrderId}
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                        {row.lat != null && row.lng != null && (
                          <>
                            <button
                              type="button"
                              onClick={() => setFocusedRiderId(row.id)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                borderRadius: 8,
                                border: isFocused ? '1px solid #1d4ed8' : '1px solid #bfdbfe',
                                background: isFocused ? '#1d4ed8' : '#eff6ff',
                                color: isFocused ? '#ffffff' : '#1d4ed8',
                                padding: '5px 10px',
                                fontSize: 11.5,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              <Navigation size={11} />
                              Focus Map
                            </button>
                            <a
                              href={`https://www.google.com/maps?q=${row.lat},${row.lng}`}
                              target="_blank"
                              rel="noreferrer"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                borderRadius: 8,
                                border: '1px solid #cbd5e1',
                                background: '#ffffff',
                                color: '#1e293b',
                                padding: '5px 10px',
                                fontSize: 11.5,
                                fontWeight: 700,
                                textDecoration: 'none',
                              }}
                            >
                              <ExternalLink size={11} />
                              Open Maps
                            </a>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => setExpandedTrailId(trailOpen ? '' : row.id)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            borderRadius: 8,
                            border: '1px solid #cbd5e1',
                            background: trailOpen ? '#eff6ff' : '#ffffff',
                            color: trailOpen ? '#1d4ed8' : '#334155',
                            padding: '5px 10px',
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <Route size={11} />
                          Today&apos;s Trail ({row.trail.length})
                        </button>
                      </div>

                      {trailOpen && (
                        <div
                          style={{
                            marginTop: 4,
                            padding: 10,
                            borderRadius: 10,
                            border: '1px solid #dbeafe',
                            background: '#f8fafc',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          {row.trail.length === 0 ? (
                            <div style={{ fontSize: 11.5, color: '#64748b' }}>
                              No trail breadcrumbs recorded yet today.
                            </div>
                          ) : (
                            <>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontSize: 11, fontWeight: 800, color: '#1e3a8a' }}>
                                  {row.trail.length} points{row.trailDate ? ` · ${row.trailDate}` : ''}
                                </span>
                                <a
                                  href={buildMapsRouteUrl(row)}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{ fontSize: 11, fontWeight: 700, color: '#1d4ed8', textDecoration: 'none' }}
                                >
                                  Full route in Maps →
                                </a>
                              </div>
                              <div style={{ maxHeight: 160, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                                {[...row.trail].reverse().map((pt, idx) => (
                                  <div
                                    key={`${pt.atMs}-${idx}`}
                                    style={{
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      fontSize: 11,
                                      color: '#334155',
                                      borderBottom: idx === row.trail.length - 1 ? 'none' : '1px solid #e2e8f0',
                                      paddingBottom: 3,
                                    }}
                                  >
                                    <span style={{ fontWeight: 700 }}>{formatIstTime(pt.atMs)}</span>
                                    <span>
                                      {pt.lat.toFixed(5)}, {pt.lng.toFixed(5)} · {haversineKm(HQ_LAT, HQ_LNG, pt.lat, pt.lng).toFixed(1)} km
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="panel" style={{ overflow: 'hidden', borderColor: '#bfdbfe', position: 'sticky', top: 16 }}>
              {(() => {
                const mapLat = activeFocusRow?.lat ?? HQ_LAT;
                const mapLng = activeFocusRow?.lng ?? HQ_LNG;
                const d = 0.012;
                const osmSrc = `https://www.openstreetmap.org/export/embed.html?bbox=${mapLng - d}%2C${mapLat - d}%2C${mapLng + d}%2C${mapLat + d}&layer=mapnik&marker=${mapLat}%2C${mapLng}`;
                return (
                  <>
                    <div
                      style={{
                        padding: '12px 14px',
                        background: '#eff6ff',
                        borderBottom: '1px solid #bfdbfe',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f172a' }}>
                          {activeFocusRow ? `${activeFocusRow.name} · Live Map` : 'Store HQ · Live Map'}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#475569' }}>
                          {activeFocusRow
                            ? `${mapLat.toFixed(5)}, ${mapLng.toFixed(5)} · ${activeFocusRow.updatedAtMs > 0 ? formatIstTime(activeFocusRow.updatedAtMs) : '—'}${activeFocusRow.accuracy != null ? ` · ±${activeFocusRow.accuracy}m` : ''}`
                            : 'Select a rider with GPS to center the map'}
                        </div>
                      </div>
                      <a
                        href={activeFocusRow ? buildMapsRouteUrl(activeFocusRow) : `https://www.google.com/maps?q=${HQ_LAT},${HQ_LNG}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          borderRadius: 8,
                          background: '#1d4ed8',
                          color: '#ffffff',
                          padding: '6px 11px',
                          fontSize: 11.5,
                          fontWeight: 700,
                          textDecoration: 'none',
                        }}
                      >
                        <ExternalLink size={12} />
                        Open in Google Maps
                      </a>
                    </div>
                    <iframe
                      title={activeFocusRow ? `Map for ${activeFocusRow.name}` : 'Store HQ Map'}
                      src={osmSrc}
                      style={{ width: '100%', height: 420, border: 'none', display: 'block', background: '#f1f5f9' }}
                      loading="lazy"
                    />
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      ) : (
        <>
      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>Active Riders</div>
          <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#0f172a' }}>{stats.total}</div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>{stats.onDutyCount} currently on duty</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>Auto-Assign Ready</div>
          <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#1d4ed8' }}>{stats.eligibleAutoCount}</div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>On duty + regions + Yes</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>Covered System Areas</div>
          <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#0f172a' }}>
            {stats.coveredAreasCount} <span style={{ fontSize: 13, color: '#64748b' }}>/ {ALL_AREA_NAMES.length}</span>
          </div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>Rest covered by proximity</div>
        </div>
      </div>

      {/* Search & Filter Toolbar */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 340 }}>
          <Search size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search rider name, phone, area…"
            className="form-input"
            style={{ paddingLeft: 32 }}
          />
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            ['all', 'All'],
            ['on_duty', 'On Duty'],
            ['auto_on', 'Auto-Assign Ready'],
            ['no_region', 'No Region'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterMode(key)}
              style={{
                borderRadius: 9,
                border: filterMode === key ? '1px solid #2563eb' : '1px solid #e2e8f0',
                background: filterMode === key ? '#eff6ff' : '#ffffff',
                color: filterMode === key ? '#1d4ed8' : '#475569',
                padding: '6px 12px',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Riders Table */}
      <div className="panel" style={{ overflowX: 'auto' }}>
        {riders === null ? (
          <div className="loading-state" style={{ padding: 32 }}>
            <Loader2 size={18} className="spin" />
            <span>Loading riders…</span>
          </div>
        ) : filteredRiders.length === 0 ? (
          <div style={{ padding: 32, textAlign: 'center', fontSize: 13, color: '#64748b', fontWeight: 600 }}>
            No matching riders found.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #e2e8f0', background: '#f8fafc', fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: '#64748b' }}>
                <th style={{ padding: '12px 14px' }}>Rider</th>
                <th style={{ padding: '12px 14px' }}>Duty</th>
                <th style={{ padding: '12px 14px' }}>System Areas (19 max)</th>
                <th style={{ padding: '12px 14px' }}>Auto-Assign (Yes / No)</th>
                <th style={{ padding: '12px 14px', textAlign: 'right' }}>Manage</th>
              </tr>
            </thead>
            <tbody>
              {filteredRiders.map((r) => {
                const areas = canonicalizeRiderAreas(r.assignedAreas);
                const autoToggleOn = r.autoAssignEnabled !== false;
                const willReceiveAuto = autoToggleOn && r.onDuty === true && areas.length > 0;
                const isBusy = busyId === r.id;
                return (
                  <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '12px 14px' }}>
                      <div style={{ fontWeight: 800, color: '#0f172a' }}>{r.name || 'Rider'}</div>
                      <div style={{ fontSize: 11.5, color: '#64748b' }}>
                        {r.phone || r.email || '—'} · {Number(r.activeOrderCount) || 0} open
                      </div>
                      {(() => {
                        const liveRow = liveRowById.get(r.id);
                        if (!liveRow || !liveRow.updatedAtMs) return null;
                        return (
                          <div style={{ marginTop: 4 }}>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                borderRadius: 999,
                                border: liveRow.isLive ? '1px solid #93c5fd' : '1px solid #cbd5e1',
                                background: liveRow.isLive ? '#eff6ff' : '#f1f5f9',
                                color: liveRow.isLive ? '#1d4ed8' : '#475569',
                                padding: '1px 7px',
                                fontSize: 10.5,
                                fontWeight: 700,
                              }}
                            >
                              <Radio size={10} />
                              GPS {formatAge(liveRow.ageMs)}
                              {liveRow.distanceKm != null ? ` · ${liveRow.distanceKm.toFixed(1)} km` : ''}
                            </span>
                          </div>
                        );
                      })()}
                    </td>
                    <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                      {canEditRiders ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => toggleRiderDuty(r)}
                          style={{
                            borderRadius: 999,
                            border: r.onDuty ? '1px solid #93c5fd' : '1px solid #cbd5e1',
                            background: r.onDuty ? '#dbeafe' : '#f1f5f9',
                            color: r.onDuty ? '#1e40af' : '#475569',
                            padding: '4px 11px',
                            fontSize: 11,
                            fontWeight: 800,
                            cursor: isBusy ? 'not-allowed' : 'pointer',
                          }}
                        >
                          {r.onDuty ? 'On Duty' : 'Off Duty'}
                        </button>
                      ) : (
                        <span style={{ fontSize: 11.5, fontWeight: 700, color: r.onDuty ? '#1e40af' : '#64748b' }}>
                          {r.onDuty ? 'On Duty' : 'Off Duty'}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', minWidth: 220 }}>
                      {areas.length > 0 ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {areas.map((a) => (
                            <span
                              key={a}
                              style={{
                                borderRadius: 7,
                                border: '1px solid #dbeafe',
                                background: '#eff6ff',
                                color: '#1e40af',
                                padding: '2px 8px',
                                fontSize: 11,
                                fontWeight: 700,
                              }}
                            >
                              {a}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            borderRadius: 7,
                            background: '#fffbeb',
                            border: '1px solid #fde68a',
                            color: '#b45309',
                            padding: '2px 8px',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
                          <AlertTriangle size={11} /> No region (not auto-assigned)
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                        {canEditRiders ? (
                          <div
                            style={{
                              display: 'inline-flex',
                              borderRadius: 9,
                              border: '1px solid #cbd5e1',
                              background: '#f8fafc',
                              padding: 2,
                            }}
                          >
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => !autoToggleOn && toggleRiderAutoAssign(r)}
                              style={{
                                borderRadius: 7,
                                border: 'none',
                                padding: '4px 10px',
                                fontSize: 11,
                                fontWeight: 800,
                                cursor: isBusy ? 'not-allowed' : 'pointer',
                                background: autoToggleOn ? '#2563eb' : 'transparent',
                                color: autoToggleOn ? '#ffffff' : '#64748b',
                              }}
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => autoToggleOn && toggleRiderAutoAssign(r)}
                              style={{
                                borderRadius: 7,
                                border: 'none',
                                padding: '4px 10px',
                                fontSize: 11,
                                fontWeight: 800,
                                cursor: isBusy ? 'not-allowed' : 'pointer',
                                background: !autoToggleOn ? '#334155' : 'transparent',
                                color: !autoToggleOn ? '#ffffff' : '#64748b',
                              }}
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <span style={{ fontWeight: 800, color: autoToggleOn ? '#1d4ed8' : '#475569' }}>
                            {autoToggleOn ? 'Yes' : 'No'}
                          </span>
                        )}
                        <span style={{ fontSize: 10.5, color: willReceiveAuto ? '#1d4ed8' : '#64748b', fontWeight: 600 }}>
                          {areas.length === 0
                            ? 'Skipped (no region)'
                            : !autoToggleOn
                              ? 'Manual only'
                              : r.onDuty
                                ? 'Receiving auto-assign'
                                : 'Off duty'}
                        </span>
                      </div>
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {canEditRiderDetails && (
                          <button
                            type="button"
                            onClick={() => openProfileModal(r)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              borderRadius: 9,
                              border: '1px solid #cbd5e1',
                              background: '#ffffff',
                              color: '#1e293b',
                              padding: '6px 11px',
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <Pencil size={12} />
                            Edit Details
                          </button>
                        )}
                        {canEditRiders && (
                          <button
                            type="button"
                            onClick={() => openAreaModal(r)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              borderRadius: 9,
                              border: '1px solid #bfdbfe',
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              padding: '6px 11px',
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <MapPin size={12} />
                            Edit Areas
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
        </>
      )}

      {/* Admin / Dev Rider Profile Edit Modal */}
      {editingProfileRider && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 65,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(15, 23, 42, 0.55)',
            padding: 16,
          }}
          onClick={() => !savingProfile && setEditingProfileRider(null)}
        >
          <form
            className="panel"
            style={{ width: '100%', maxWidth: 500, background: '#ffffff', borderRadius: 16, overflow: 'hidden', boxShadow: '0 20px 50px rgba(15,23,42,0.22)' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={saveRiderProfile}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                  <Pencil size={15} style={{ color: '#2563eb' }} />
                  <span>Edit Rider Details · {editingProfileRider.name || 'Rider'}</span>
                </div>
                <p style={{ margin: '3px 0 0', fontSize: 11.5, color: '#64748b' }}>
                  Update rider name, mobile, login email, vehicle info, notes, or password.
                </p>
              </div>
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => setEditingProfileRider(null)}
                style={{ border: 'none', background: 'transparent', color: '#64748b', cursor: 'pointer', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                <div>
                  <label className="form-label">Full Name *</label>
                  <input
                    className="form-input"
                    required
                    maxLength={60}
                    value={profileForm.name}
                    onChange={(e) => setProfileForm((p) => ({ ...p, name: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="form-label">Mobile Number</label>
                  <input
                    className="form-input"
                    inputMode="numeric"
                    placeholder="10 digits"
                    value={profileForm.phone}
                    onChange={(e) => setProfileForm((p) => ({ ...p, phone: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="form-label">Email (Login) *</label>
                  <input
                    type="email"
                    className="form-input"
                    required
                    maxLength={120}
                    value={profileForm.email}
                    onChange={(e) => setProfileForm((p) => ({ ...p, email: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="form-label">Vehicle Number</label>
                  <input
                    className="form-input"
                    maxLength={30}
                    placeholder="e.g. MH12 AB 1234"
                    value={profileForm.vehicleNumber}
                    onChange={(e) => setProfileForm((p) => ({ ...p, vehicleNumber: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label className="form-label">Notes (optional)</label>
                <input
                  className="form-input"
                  maxLength={300}
                  placeholder="Optional note for admin/ops"
                  value={profileForm.notes}
                  onChange={(e) => setProfileForm((p) => ({ ...p, notes: e.target.value }))}
                />
              </div>

              <div style={{ borderRadius: 10, background: '#fffbeb', border: '1px solid #fde68a', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#92400e', lineHeight: 1.4 }}>
                  Password Reset Warning: Entering a new password signs out all active Rider App sessions immediately. They must log in again with the new password.
                </div>
                <input
                  type="text"
                  autoComplete="off"
                  className="form-input"
                  maxLength={64}
                  placeholder="New password (leave blank to keep current)"
                  value={profileForm.password}
                  onChange={(e) => setProfileForm((p) => ({ ...p, password: e.target.value }))}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  disabled={savingProfile}
                  onClick={() => setEditingProfileRider(null)}
                  style={{ borderRadius: 9, border: '1px solid #e2e8f0', background: '#ffffff', color: '#475569', padding: '8px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="btn-primary"
                  style={{ padding: '8px 18px', fontSize: 12.5 }}
                >
                  {savingProfile ? 'Saving…' : 'Save Details'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Strict 19-System-Area Picker Modal */}
      {editingAreasRider && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(15, 23, 42, 0.55)',
            padding: 16,
          }}
          onClick={() => !savingAreas && setEditingAreasRider(null)}
        >
          <div
            className="panel"
            style={{ width: '100%', maxWidth: 540, background: '#ffffff', borderRadius: 16, overflow: 'hidden', boxShadow: '0 20px 50px rgba(15,23,42,0.22)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                  <UserCheck size={16} style={{ color: '#2563eb' }} />
                  <span>Assign System Areas · {editingAreasRider.name}</span>
                </div>
                <p style={{ margin: '3px 0 0', fontSize: 11.5, color: '#64748b' }}>
                  Only our 19 system areas are selectable. Uncovered areas route to the nearest auto-assign rider by proximity.
                </p>
              </div>
              <button
                type="button"
                disabled={savingAreas}
                onClick={() => setEditingAreasRider(null)}
                style={{ border: 'none', background: 'transparent', color: '#64748b', cursor: 'pointer', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                type="text"
                className="form-input"
                value={areaSearch}
                onChange={(e) => setAreaSearch(e.target.value)}
                placeholder="Search system area…"
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, maxHeight: 250, overflowY: 'auto', padding: 10, borderRadius: 12, border: '1px solid #e2e8f0', background: '#f8fafc' }}>
                {filteredSystemAreas.map((areaName) => {
                  const selected = draftAreas.some(
                    (a) => normalizeAreaKey(a) === normalizeAreaKey(areaName)
                  );
                  const otherOwner = areaOwnerMap.get(areaName);
                  const locked = Boolean(otherOwner && !selected);
                  return (
                    <button
                      key={areaName}
                      type="button"
                      disabled={locked}
                      onClick={() => {
                        setDraftAreas((prev) =>
                          selected
                            ? prev.filter((a) => normalizeAreaKey(a) !== normalizeAreaKey(areaName))
                            : [...prev, areaName]
                        );
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        borderRadius: 9,
                        padding: '6px 11px',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: locked ? 'not-allowed' : 'pointer',
                        border: selected
                          ? '1px solid #2563eb'
                          : '1px solid #cbd5e1',
                        background: selected
                          ? '#2563eb'
                          : locked
                            ? '#e2e8f0'
                            : '#ffffff',
                        color: selected
                          ? '#ffffff'
                          : locked
                            ? '#94a3b8'
                            : '#1e293b',
                      }}
                    >
                      {selected && <Check size={12} />}
                      <span>{areaName}</span>
                      {locked && <span style={{ fontSize: 10.5 }}>· {otherOwner}</span>}
                    </button>
                  );
                })}
              </div>

              {draftAreas.length === 0 && (
                <div style={{ borderRadius: 10, background: '#fffbeb', border: '1px solid #fde68a', padding: '8px 12px', fontSize: 12, fontWeight: 700, color: '#b45309' }}>
                  No system region selected: this rider will NOT receive auto-assigned orders.
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  disabled={savingAreas}
                  onClick={() => setDraftAreas([])}
                  style={{ borderRadius: 9, border: '1px solid #e2e8f0', background: '#ffffff', color: '#475569', padding: '8px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}
                >
                  Clear Regions
                </button>
                <button
                  type="button"
                  disabled={savingAreas}
                  onClick={saveAreas}
                  className="btn-primary"
                  style={{ padding: '8px 18px', fontSize: 12.5 }}
                >
                  {savingAreas ? 'Saving…' : 'Save Areas'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingConfirm && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 80,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(15, 23, 42, 0.55)',
            padding: 16,
          }}
          onClick={() => setPendingConfirm(null)}
        >
          <div
            className="panel"
            style={{ width: '100%', maxWidth: 420, background: '#ffffff', borderRadius: 16, overflow: 'hidden', boxShadow: '0 20px 50px rgba(15,23,42,0.22)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0', background: pendingConfirm.tone === 'amber' ? '#fffbeb' : '#eff6ff', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                <AlertTriangle size={16} style={{ color: pendingConfirm.tone === 'amber' ? '#d97706' : '#2563eb' }} />
                <span>{pendingConfirm.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                style={{ border: 'none', background: 'transparent', color: '#64748b', cursor: 'pointer', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 18 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: '#334155' }}>
                {pendingConfirm.body}
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
                <button
                  type="button"
                  onClick={() => setPendingConfirm(null)}
                  style={{ borderRadius: 9, border: '1px solid #e2e8f0', background: '#ffffff', color: '#475569', padding: '8px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fn = pendingConfirm.onConfirm;
                    setPendingConfirm(null);
                    fn?.();
                  }}
                  style={{
                    borderRadius: 9,
                    border: 'none',
                    background: pendingConfirm.tone === 'amber' ? '#d97706' : '#2563eb',
                    color: '#ffffff',
                    padding: '8px 16px',
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  {pendingConfirm.confirmLabel || 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
