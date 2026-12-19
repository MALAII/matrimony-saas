'use client';

import React, { useEffect, useState } from 'react';
import { fetchProtectedBlob, getAuthSession, isProtectedMediaUrl, resolveMediaUrl } from '../lib/api';

const DEFAULT_FALLBACK =
  'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=600&q=80';

/**
 * Renders member photos seamlessly whether public or protected behind JWT + tenant privacy guards.
 */
export default function MediaImage({
  src,
  fallback = DEFAULT_FALLBACK,
  subdomain,
  token,
  alt = '',
  className = '',
  ...rest
}) {
  const directUrl = resolveMediaUrl(src, fallback);
  const [blobSrc, setBlobSrc] = useState(null);
  const [authTick, setAuthTick] = useState(0);

  useEffect(() => {
    const onAuthChanged = () => setAuthTick((n) => n + 1);
    window.addEventListener('matrimony-auth-changed', onAuthChanged);
    window.addEventListener('storage', onAuthChanged);
    return () => {
      window.removeEventListener('matrimony-auth-changed', onAuthChanged);
      window.removeEventListener('storage', onAuthChanged);
    };
  }, []);

  useEffect(() => {
    let active = true;
    let currentObjectUrl = null;

    const needsAuthFetch = isProtectedMediaUrl(src);
    const activeToken = token !== undefined ? token : (subdomain ? getAuthSession(subdomain).token : null);

    if (!needsAuthFetch || !activeToken) {
      setBlobSrc(null);
      return undefined;
    }

    fetchProtectedBlob(src, { subdomain, token: activeToken })
      .then((blob) => {
        if (!active) return;
        currentObjectUrl = URL.createObjectURL(blob);
        setBlobSrc(currentObjectUrl);
      })
      .catch(() => {
        if (active) setBlobSrc(fallback || '');
      });

    return () => {
      active = false;
      if (currentObjectUrl) {
        URL.revokeObjectURL(currentObjectUrl);
      }
    };
  }, [src, fallback, subdomain, token, authTick]);

  const effectiveSrc = isProtectedMediaUrl(src) ? (blobSrc || directUrl) : directUrl;

  return <img src={effectiveSrc} alt={alt} className={className} {...rest} />;
}
