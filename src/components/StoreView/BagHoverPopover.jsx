import React from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Clock, MapPin, Package, Phone, User } from 'lucide-react';
import { bagDisplayCode, laneMeta, stageMeta } from '../../lib/darkStore';
import {
  classifyOrderDelay,
  evaluateStaleRackBag,
  formatShortIstDate,
  formatShortIstDateTime,
} from '../../lib/delayClassification';

function isTouchOnlyDevice() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

export default function BagHoverPopover({ data }) {
  if (!data?.bag || isTouchOnlyDevice()) return null;
  const { bag, order = null, siblingBags = [], x = 0, y = 0 } = data;

  const code = bagDisplayCode(bag);
  const slot = bag.slot_id || bag.slotId || '—';
  const stage = stageMeta(bag.bag_stage);
  const lane = laneMeta(bag.service_lane);
  const stale = evaluateStaleRackBag(bag, order);
  const delay = order ? classifyOrderDelay(order, { bags: [bag, ...siblingBags] }) : null;
  const isCancelledBag =
    bag?.order_cancelled === true ||
    order?.deleted === true ||
    /cancel/i.test(String(order?.status || order?.zoneStatus || ''));

  const orderNum =
    bag.order_global_number ||
    order?.globalOrderNumber ||
    bag.order_number ||
    (bag.current_order_id ? String(bag.current_order_id).slice(-6).toUpperCase() : '');
  const customerName = bag.current_customer_name || order?.userName || order?.customerName || 'Unassigned Bag';
  const customerPhone = bag.current_customer_phone || order?.userMobile || order?.customerNumber || order?.phoneNumber || '';
  const area = bag.area_zone || order?.area || '';
  const riderName = order?.deliveryRiderName || order?.pickupRiderName || order?.riderName || '';
  const pcs = bag.cloth_count ?? bag.verified_cloth_count ?? bag.order_total_pieces ?? null;
  const kg = bag.weight_kg ?? bag.order_total_kg ?? null;
  const bd = bag.service_breakdown || null;
  const bdParts = [];
  if (bd && typeof bd === 'object') {
    if (bd.wash_and_iron?.qty || bd.wash_and_iron?.kg) bdParts.push(`W&I ${bd.wash_and_iron.qty || 0}p${bd.wash_and_iron.kg ? `/${bd.wash_and_iron.kg}kg` : ''}`);
    if (bd.wash_and_fold?.qty || bd.wash_and_fold?.kg) bdParts.push(`W&F ${bd.wash_and_fold.qty || 0}p${bd.wash_and_fold.kg ? `/${bd.wash_and_fold.kg}kg` : ''}`);
    if (bd.only_iron?.qty || bd.iron_only?.qty) bdParts.push(`Iron ${(bd.only_iron?.qty || bd.iron_only?.qty || 0)}p`);
    if (bd.dry_clean?.qty) bdParts.push(`DC ${bd.dry_clean.qty}p`);
    if (bd.other?.qty) bdParts.push(`Other ${bd.other.qty}p`);
  }

  const cardWidth = 310;
  const cardHeightEst = 290;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const left = Math.max(10, Math.min(x + 14, vw - cardWidth - 12));
  const top = y + 14 + cardHeightEst > vh ? Math.max(10, y - cardHeightEst - 12) : Math.max(10, y + 14);

  const others = siblingBags.filter((sb) => sb && sb.id !== bag.id);

  return createPortal(
    <div
      style={{
        position: 'fixed',
        left,
        top,
        width: cardWidth,
        zIndex: 9999,
        pointerEvents: 'none',
        background: '#0b1329',
        color: '#f8fafc',
        border: isCancelledBag ? '2px solid #dc2626' : stale.isStale ? '1.5px solid #f59e0b' : bag.conflict_flag ? '1.5px solid #e879f9' : '1px solid #3b82f6',
        borderRadius: 12,
        padding: '11px 13px',
        boxShadow: '0 18px 40px rgba(11, 19, 41, 0.45)',
        fontSize: 11.5,
        lineHeight: 1.4,
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontFamily: 'monospace', fontSize: 13.5, fontWeight: 900, color: '#93c5fd' }}>
            #{code}
          </span>
          <span style={{ fontFamily: 'monospace', fontSize: 10.5, fontWeight: 800, background: '#1e3a8a', color: '#dbeafe', padding: '1px 6px', borderRadius: 5 }}>
            {slot}
          </span>
          {stage?.label && (
            <span style={{ fontSize: 10, fontWeight: 800, background: 'rgba(147,197,253,0.16)', color: '#bfdbfe', padding: '1px 6px', borderRadius: 5 }}>
              {stage.label}
            </span>
          )}
        </div>
        {stale.dwellLabel && (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              fontWeight: 800,
              padding: '1px 6px',
              borderRadius: 5,
              background: stale.isStale ? '#d97706' : 'rgba(255,255,255,0.12)',
              color: stale.isStale ? '#fff' : '#cbd5e1',
            }}
          >
            <Clock size={10} /> {stale.dwellLabel}
          </span>
        )}
      </div>

      {/* Cancelled order STOP warning */}
      {isCancelledBag && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#dc2626', border: '1px solid #fecaca', color: '#ffffff', borderRadius: 7, padding: '6px 8px', fontSize: 11, fontWeight: 900, marginBottom: 6 }}>
          <AlertTriangle size={14} /> CANCELLED · DO NOT PROCESS
        </div>
      )}

      {/* Stale warning */}
      {stale.isStale && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'rgba(217,119,6,0.22)', border: '1px solid rgba(251,191,36,0.5)', color: '#fde68a', borderRadius: 7, padding: '4px 7px', fontSize: 10.5, fontWeight: 700, marginBottom: 6 }}>
          <AlertTriangle size={12} /> {stale.warningText}
        </div>
      )}

      {/* Conflict warning */}
      {bag.conflict_flag && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'rgba(192,38,211,0.25)', border: '1px solid #e879f9', color: '#f5d0fe', borderRadius: 7, padding: '4px 7px', fontSize: 10.5, fontWeight: 700, marginBottom: 6 }}>
          <AlertTriangle size={12} /> Conflict: {bag.conflict_reason || 'Flagged'}
        </div>
      )}

      {/* Order & Customer */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, borderTop: '1px solid rgba(148,163,184,0.2)', paddingTop: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 800, color: '#ffffff' }}>
            <User size={11} style={{ color: '#93c5fd' }} /> {customerName}
          </span>
          {orderNum && (
            <span style={{ fontFamily: 'monospace', fontSize: 10.5, fontWeight: 800, color: '#bfdbfe' }}>
              #{orderNum}
            </span>
          )}
        </div>
        {(customerPhone || area) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', color: '#cbd5e1', fontSize: 10.5 }}>
            {customerPhone && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <Phone size={10} /> {customerPhone}
              </span>
            )}
            {area && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <MapPin size={10} /> {area}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Service & Contents */}
      <div style={{ borderTop: '1px solid rgba(148,163,184,0.2)', marginTop: 6, paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontWeight: 700, color: '#93c5fd' }}>
            <Package size={11} /> {bag.current_service || lane?.label || 'Unassigned'}
          </span>
          {(pcs != null || kg != null) && (
            <span style={{ color: '#e2e8f0', fontSize: 10.5 }}>
              · {pcs != null ? `${pcs} pcs` : ''}{pcs != null && kg ? ' / ' : ''}{kg ? `${kg} kg` : ''}
            </span>
          )}
        </div>
        {bdParts.length > 0 && (
          <div style={{ fontSize: 10, color: '#bfdbfe' }}>{bdParts.join(' · ')}</div>
        )}
        {bag.order_items_summary && (
          <div style={{ fontSize: 10, color: '#cbd5e1', maxHeight: 34, overflow: 'hidden' }}>
            {bag.order_items_summary}
          </div>
        )}
      </div>

      {/* Dates & Delay */}
      {order && (
        <div style={{ borderTop: '1px solid rgba(148,163,184,0.2)', marginTop: 6, paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, color: '#cbd5e1' }}>
            <span>Booked: <strong style={{ color: '#f8fafc' }}>{formatShortIstDateTime(delay?.bookedMs)}</strong></span>
            <span>Pickup: <strong style={{ color: '#f8fafc' }}>{formatShortIstDate(delay?.pickupDay)}</strong></span>
            <span>Drop: <strong style={{ color: '#f8fafc' }}>{formatShortIstDate(delay?.dropDay)}</strong></span>
          </div>
          {delay && (delay.isOperationalDelay || delay.isCustomerHold) && (
            <span
              style={{
                alignSelf: 'flex-start',
                marginTop: 2,
                borderRadius: 5,
                padding: '1px 6px',
                fontSize: 10,
                fontWeight: 800,
                background: delay.isCustomerHold ? '#312e81' : delay.category === 'pickup_delay' ? '#be123c' : '#b45309',
                color: '#ffffff',
              }}
            >
              {delay.delayText}
            </span>
          )}
          {riderName && (
            <div style={{ color: '#94a3b8' }}>
              Rider: <strong style={{ color: '#e2e8f0' }}>{riderName}</strong>
            </div>
          )}
        </div>
      )}

      {/* Sibling bags */}
      {others.length > 0 && (
        <div style={{ borderTop: '1px solid rgba(148,163,184,0.2)', marginTop: 6, paddingTop: 5, fontSize: 10, color: '#93c5fd' }}>
          Multi-bag ({others.length + 1} total): {others.map((sb) => `${bagDisplayCode(sb)}${sb.slot_id ? ` @ ${sb.slot_id}` : ''}`).join(', ')}
        </div>
      )}
    </div>,
    document.body,
  );
}
