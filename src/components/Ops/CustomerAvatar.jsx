import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { User, X } from 'lucide-react';
import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { useOverlayEscape } from '../../lib/overlayStack';

const uidCache = new Map();
const phoneCache = new Map();

function isValidHttpUrl(v) {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  return /^https?:\/\//i.test(s);
}

export function seedAvatarPhotoCache(uid, url = '', phone = '') {
  const cleanUid = String(uid || '').trim();
  const cleanUrl = isValidHttpUrl(url) ? String(url).trim() : '';
  if (cleanUid) uidCache.set(cleanUid, cleanUrl);
  const key10 = last10Digits(phone);
  if (key10.length === 10 && cleanUrl) phoneCache.set(key10, cleanUrl);
}

export function clearAvatarPhotoCache() {
  uidCache.clear();
  phoneCache.clear();
}

export function extractCustomerPhotoUrl(data) {
  if (!data || typeof data !== 'object') return '';
  if (data.profilePhotoRemoved === true) return '';
  if (Object.prototype.hasOwnProperty.call(data, 'profilePhotoUrl')) {
    const raw = String(data.profilePhotoUrl || '').trim();
    return isValidHttpUrl(raw) ? raw : '';
  }
  const keys = ['profilePhotoUrl', 'photoURL', 'photoUrl', 'profileImage', 'profilePicture', 'avatarUrl'];
  for (const k of keys) {
    const raw = String(data[k] || '').trim();
    if (isValidHttpUrl(raw)) return raw;
  }
  return '';
}

function last10Digits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

async function resolveCustomerPhotoUrl({ userId, phone, photoUrl }) {
  if (isValidHttpUrl(photoUrl)) return String(photoUrl).trim();
  const uid = String(userId || '').trim();
  const rawPhone = String(phone || '').trim();
  const key10 = last10Digits(rawPhone);

  if (uid && uidCache.has(uid)) return uidCache.get(uid) || '';
  if (!uid && key10.length === 10 && phoneCache.has(key10)) return phoneCache.get(key10) || '';

  let found = '';
  if (uid) {
    try {
      const snap = await getDoc(doc(db, 'users', uid));
      if (snap.exists()) {
        found = extractCustomerPhotoUrl(snap.data());
      } else {
        const qSnap = await getDocs(query(collection(db, 'users'), where('uid', '==', uid), limit(1)));
        if (!qSnap.empty) found = extractCustomerPhotoUrl(qSnap.docs[0].data());
      }
    } catch {
      found = '';
    }
    uidCache.set(uid, found);
    if (key10.length === 10 && found) phoneCache.set(key10, found);
    if (found || key10.length !== 10) return found;
  }

  if (key10.length === 10) {
    if (phoneCache.has(key10)) return phoneCache.get(key10) || '';
    const candidates = [...new Set([rawPhone, `+91${key10}`, key10].filter(Boolean))];
    try {
      const pSnap = await getDocs(query(collection(db, 'users'), where('mobile', 'in', candidates), limit(1)));
      if (!pSnap.empty) found = extractCustomerPhotoUrl(pSnap.docs[0].data());
    } catch {
      found = '';
    }
    phoneCache.set(key10, found);
  }
  return found;
}

export default function CustomerAvatar({ userId = '', phone = '', name = '', photoUrl = '', size = 40 }) {
  const [url, setUrl] = useState(() => {
    if (isValidHttpUrl(photoUrl)) return String(photoUrl).trim();
    const uid = String(userId || '').trim();
    if (uid && uidCache.has(uid)) return uidCache.get(uid) || '';
    const key10 = last10Digits(phone);
    if (key10.length === 10 && phoneCache.has(key10)) return phoneCache.get(key10) || '';
    return '';
  });
  const [failed, setFailed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  useOverlayEscape(previewOpen, () => setPreviewOpen(false));

  useEffect(() => {
    let alive = true;
    setFailed(false);
    if (isValidHttpUrl(photoUrl)) {
      setUrl(String(photoUrl).trim());
      return undefined;
    }
    const uid = String(userId || '').trim();
    const key10 = last10Digits(phone);
    if (uid && uidCache.has(uid)) {
      setUrl(uidCache.get(uid) || '');
      return undefined;
    }
    if (!uid && key10.length === 10 && phoneCache.has(key10)) {
      setUrl(phoneCache.get(key10) || '');
      return undefined;
    }
    if (!uid && key10.length !== 10) {
      setUrl('');
      return undefined;
    }
    setUrl('');
    resolveCustomerPhotoUrl({ userId: uid, phone, photoUrl }).then((res) => {
      if (alive) {
        setUrl(res || '');
        setFailed(false);
      }
    });
    return () => { alive = false; };
  }, [userId, phone, photoUrl]);

  const showImage = Boolean(url && !failed);
  const baseStyle = {
    width: size,
    height: size,
    borderRadius: '50%',
    flexShrink: 0,
    background: 'var(--ck-accent-soft)',
    border: '1px solid var(--ck-accent-border)',
    color: 'var(--ck-accent-2)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  };

  if (!showImage) {
    return (
      <span style={baseStyle} aria-label={name ? `${name} avatar` : 'Customer avatar'}>
        <User size={Math.round(size * 0.5)} />
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setPreviewOpen(true);
        }}
        title={name ? `View ${name}'s photo` : 'View customer photo'}
        style={{
          ...baseStyle,
          padding: 0,
          cursor: 'pointer',
        }}
      >
        <img
          src={url}
          alt={name || 'Customer'}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          onError={() => setFailed(true)}
        />
      </button>
      {previewOpen && typeof document !== 'undefined' && createPortal(
        <div
          onClick={(e) => {
            e.stopPropagation();
            setPreviewOpen(false);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9900,
            background: 'var(--ck-backdrop)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={name ? `${name} photo preview` : 'Customer photo preview'}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'relative',
              background: 'var(--ck-surface)',
              border: '1px solid var(--ck-border-strong)',
              borderRadius: 16,
              padding: 12,
              maxWidth: 360,
              width: '100%',
              boxShadow: 'var(--ck-shadow-lg)',
              textAlign: 'center',
            }}
          >
            <button
              type="button"
              onClick={() => setPreviewOpen(false)}
              aria-label="Close preview"
              style={{
                position: 'absolute',
                top: 8,
                right: 8,
                width: 30,
                height: 30,
                borderRadius: '50%',
                border: '1px solid var(--ck-border-strong)',
                background: 'var(--ck-surface-2)',
                color: 'var(--ck-text)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
            <img
              src={url}
              alt={name || 'Customer'}
              style={{
                width: '100%',
                maxHeight: 320,
                objectFit: 'cover',
                borderRadius: 12,
                display: 'block',
              }}
            />
            {name && (
              <div style={{ marginTop: 10, fontWeight: 700, fontSize: 14, color: 'var(--ck-text)' }}>
                {name}
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
