import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Clock, MapPin, Package, Phone, User } from 'lucide-react';
import { maskPhone } from '../../firebase';
import { bagDisplayCode, laneMeta, stageMeta } from '../../lib/darkStore';
import {
  classifyOrderDelay,
  evaluateStaleRackBag,
  formatShortIstDate,
  formatShortIstDateTime,
} from '../../lib/delayClassification';

const EMPTY_SIBLINGS = [];
const EMPTY_STALE = { isStale: false, dwellLabel: '', warningText: '' };

function isTouchOnlyDevice() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

export default function BagHoverPopover({ data, showRawPhone = false }) {
  const cardRef = useRef(null);
  const [pos, setPos] = useState({ left: -9999, top: -9999, ready: false });

  useLayoutEffect(() => {
    if (!data?.bag || isTouchOnlyDevice() || typeof window === 'undefined') {
      setPos({ left: -9999, top: -9999, ready: false });
      return undefined;
    }
    const el = cardRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardWidth = 310;
    const realH = el ? Math.min(el.scrollHeight || 290, vh - 24) : 290;
    const x = data.x || 0;
    const y = data.y || 0;
    const left = Math.max(10, Math.min(x + 14, vw - cardWidth - 12));
    const top = y + 14 + realH > vh - 12 ? Math.max(12, y - realH - 12) : Math.max(12, y + 14);
    setPos({ left, top, ready: true });
    return undefined;
  }, [data?.bag, data?.x, data?.y]);

  const bag = data?.bag || null;
  const order = data?.order || null;
  const siblingBags = data?.siblingBags || EMPTY_SIBLINGS;

  const stale = useMemo(
    () => (bag ? evaluateStaleRackBag(bag, order) : EMPTY_STALE),
    [bag, order],
  );
  const delay = useMemo(
    () => (order ? classifyOrderDelay(order, { bags: bag ? [bag, ...siblingBags] : siblingBags }) : null),
    [order, bag, siblingBags],
  );
  const others = useMemo(
    () => (bag ? siblingBags.filter((sb) => sb && sb.id !== bag.id) : EMPTY_SIBLINGS),
    [bag, siblingBags],
  );

  if (!bag || isTouchOnlyDevice()) return null;

  const code = bagDisplayCode(bag);
  const slot = bag.slot_id || bag.slotId || '—';
  const stage = stageMeta(bag.bag_stage);
  const lane = laneMeta(bag.service_lane);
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

  return createPortal(
    <div
      ref={cardRef}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: cardWidth,
        maxHeight: 'calc(100dvh - 24px)',
        overflowY: 'auto',
        zIndex: 9050,
        pointerEvents: 'none',
        opacity: pos.ready ? 1 : 0,
        background: 'var(--ck-surface)',
        color: 'var(--ck-text)',
        border: isCancelledBag
          ? '2px solid var(--ck-danger-solid)'
          : stale.isStale
            ? '1.5px solid var(--ck-warn)'
            : bag.conflict_flag
              ? '1.5px solid #c026d3'
              : '1px solid var(--ck-accent-border)',
        borderRadius: 12,
        padding: '11px 13px',
        boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)',
        fontSize: 11.5,
        lineHeight: 1.4,
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontFamily: 'monospace', fontSize: 13.5, fontWeight: 900, color: 'var(--ck-accent-2)' }}>
            #{code}
          </span>
          <span style={{ fontFamily: 'monospace', fontSize: 10.5, fontWeight: 800, background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', border: '1px solid var(--ck-accent-border)', padding: '1px 6px', borderRadius: 5 }}>
            {slot}
          </span>
          {stage?.label && (
            <span style={{ fontSize: 10, fontWeight: 800, background: 'var(--ck-surface-2)', color: 'var(--ck-text-dim)', border: '1px solid var(--ck-border)', padding: '1px 6px', borderRadius: 5 }}>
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
              background: stale.isStale ? 'var(--ck-warn-soft)' : 'var(--ck-surface-2)',
              border: `1px solid ${stale.isStale ? 'var(--ck-warn-border)' : 'var(--ck-border)'}`,
              color: stale.isStale ? 'var(--ck-warn)' : 'var(--ck-text-dim)',
            }}
          >
            <Clock size={10} /> {stale.dwellLabel}
          </span>
        )}
      </div>

      {/* Cancelled order STOP warning */}
      {isCancelledBag && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'var(--ck-danger-solid)', border: '1px solid var(--ck-danger-border)', color: '#fafafa', borderRadius: 7, padding: '6px 8px', fontSize: 11, fontWeight: 900, marginBottom: 6 }}>
          <AlertTriangle size={14} /> CANCELLED · DO NOT PROCESS
        </div>
      )}

      {/* Stale warning */}
      {stale.isStale && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)', borderRadius: 7, padding: '4px 7px', fontSize: 10.5, fontWeight: 700, marginBottom: 6 }}>
          <AlertTriangle size={12} /> {stale.warningText}
        </div>
      )}

      {/* Conflict warning */}
      {bag.conflict_flag && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'rgba(192,38,211,0.16)', border: '1px solid rgba(232,121,249,0.5)', color: '#e879f9', borderRadius: 7, padding: '4px 7px', fontSize: 10.5, fontWeight: 700, marginBottom: 6 }}>
          <AlertTriangle size={12} /> Conflict: {bag.conflict_reason || 'Flagged'}
        </div>
      )}

      {/* Order & Customer */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, borderTop: '1px solid var(--ck-border)', paddingTop: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 800, color: 'var(--ck-text)' }}>
            <User size={11} style={{ color: 'var(--ck-accent-2)' }} /> {customerName}
          </span>
          {orderNum && (
            <span style={{ fontFamily: 'monospace', fontSize: 10.5, fontWeight: 800, color: 'var(--ck-accent-2)' }}>
              #{orderNum}
            </span>
          )}
        </div>
        {(customerPhone || area) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', color: 'var(--ck-text-dim)', fontSize: 10.5 }}>
            {customerPhone && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <Phone size={10} /> {maskPhone(customerPhone, showRawPhone)}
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
      <div style={{ borderTop: '1px solid var(--ck-border)', marginTop: 6, paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
            <Package size={11} /> {bag.current_service || lane?.label || 'Unassigned'}
          </span>
          {(pcs != null || kg != null) && (
            <span style={{ color: 'var(--ck-text)', fontSize: 10.5 }}>
              · {pcs != null ? `${pcs} pcs` : ''}{pcs != null && kg ? ' / ' : ''}{kg ? `${kg} kg` : ''}
            </span>
          )}
        </div>
        {bdParts.length > 0 && (
          <div style={{ fontSize: 10, color: 'var(--ck-accent-2)' }}>{bdParts.join(' · ')}</div>
        )}
        {bag.order_items_summary && (
          <div style={{ fontSize: 10, color: 'var(--ck-text-dim)', maxHeight: 34, overflow: 'hidden' }}>
            {bag.order_items_summary}
          </div>
        )}
      </div>

      {/* Dates & Delay */}
      {order && (
        <div style={{ borderTop: '1px solid var(--ck-border)', marginTop: 6, paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, color: 'var(--ck-text-dim)' }}>
            <span>Booked: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDateTime(delay?.bookedMs)}</strong></span>
            <span>Pickup: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDate(delay?.pickupDay)}</strong></span>
            <span>Drop: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDate(delay?.dropDay)}</strong></span>
          </div>
          {delay && (delay.isOperationalDelay || delay.isCustomerHold) && (
            <span
              className={`ck-pill ck-pill-xs ${delay.isCustomerHold ? 'ck-pill-violet' : delay.category === 'pickup_delay' ? 'ck-pill-danger' : 'ck-pill-warn'}`}
              style={{ alignSelf: 'flex-start', marginTop: 2 }}
            >
              {delay.delayText}
            </span>
          )}
          {riderName && (
            <div style={{ color: 'var(--ck-text-muted)' }}>
              Rider: <strong style={{ color: 'var(--ck-text)' }}>{riderName}</strong>
            </div>
          )}
        </div>
      )}

      {/* Sibling bags */}
      {others.length > 0 && (
        <div style={{ borderTop: '1px solid var(--ck-border)', marginTop: 6, paddingTop: 5, fontSize: 10, color: 'var(--ck-accent-2)' }}>
          Multi-bag ({others.length + 1} total): {others.map((sb) => `${bagDisplayCode(sb)}${sb.slot_id ? ` @ ${sb.slot_id}` : ''}`).join(', ')}
        </div>
      )}
    </div>,
    document.body,
  );
}
