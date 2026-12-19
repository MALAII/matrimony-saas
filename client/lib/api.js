export const API_ORIGIN = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

const tokenKey = (subdomain) => `matrimony_token_${subdomain}`;
const userKey = (subdomain) => `matrimony_user_${subdomain}`;

export function getAuthSession(subdomain) {
  if (typeof window === 'undefined' || !subdomain) {
    return { token: null, user: null };
  }
  try {
    const token = window.localStorage.getItem(tokenKey(subdomain));
    const rawUser = window.localStorage.getItem(userKey(subdomain));
    const user = rawUser ? JSON.parse(rawUser) : null;
    return { token, user };
  } catch {
    return { token: null, user: null };
  }
}

export function setAuthSession(subdomain, token, user) {
  if (typeof window === 'undefined' || !subdomain) return;
  if (token) {
    window.localStorage.setItem(tokenKey(subdomain), token);
  }
  if (user) {
    window.localStorage.setItem(userKey(subdomain), JSON.stringify(user));
  }
  window.dispatchEvent(new CustomEvent('matrimony-auth-changed', { detail: { subdomain } }));
}

export function clearAuthSession(subdomain) {
  if (typeof window === 'undefined' || !subdomain) return;
  window.localStorage.removeItem(tokenKey(subdomain));
  window.localStorage.removeItem(userKey(subdomain));
  window.dispatchEvent(new CustomEvent('matrimony-auth-changed', { detail: { subdomain } }));
}

export async function apiRequest(path, { subdomain, method = 'GET', body, token } = {}) {
  const headers = {
    'Content-Type': 'application/json'
  };

  if (subdomain) {
    headers['x-tenant-subdomain'] = subdomain;
  }

  const activeToken = token !== undefined ? token : (subdomain ? getAuthSession(subdomain).token : null);
  if (activeToken) {
    headers['Authorization'] = `Bearer ${activeToken}`;
  }

  const res = await fetch(`${API_ORIGIN}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || null;
    err.data = data;
    throw err;
  }

  return data;
}

export async function apiUpload(path, { subdomain, formData, token } = {}) {
  const headers = {};
  if (subdomain) {
    headers['x-tenant-subdomain'] = subdomain;
  }
  const activeToken = token !== undefined ? token : (subdomain ? getAuthSession(subdomain).token : null);
  if (activeToken) {
    headers['Authorization'] = `Bearer ${activeToken}`;
  }

  const res = await fetch(`${API_ORIGIN}${path}`, {
    method: 'POST',
    headers,
    body: formData
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `Upload failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const DEFAULT_AVATAR_URL =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">' +
      '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0%" stop-color="#e2e8f0"/><stop offset="100%" stop-color="#cbd5e1"/>' +
      '</linearGradient></defs>' +
      '<rect width="400" height="400" fill="url(#bg)"/>' +
      '<circle cx="200" cy="150" r="68" fill="#94a3b8"/>' +
      '<path d="M84 352c16-70 64-112 116-112s100 42 116 112" fill="#94a3b8"/>' +
      '</svg>'
  );

export function resolveMediaUrl(url, fallback = DEFAULT_AVATAR_URL) {
  if (!url) return fallback;
  if (url.startsWith('/uploads/') || url.startsWith('/api/files/')) return `${API_ORIGIN}${url}`;
  return url;
}

export function isProtectedMediaUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const resolved = resolveMediaUrl(url, '');
  return resolved.startsWith(`${API_ORIGIN}/uploads/`) || resolved.startsWith(`${API_ORIGIN}/api/files/`);
}

export async function fetchProtectedBlob(url, { subdomain, token } = {}) {
  const resolved = resolveMediaUrl(url, '');
  if (!resolved) {
    throw new Error('Document URL is unavailable.');
  }

  const headers = {};
  if (subdomain) {
    headers['x-tenant-subdomain'] = subdomain;
  }
  const activeToken = token !== undefined ? token : (subdomain ? getAuthSession(subdomain).token : null);
  if (activeToken) {
    headers['Authorization'] = `Bearer ${activeToken}`;
  }

  const res = await fetch(resolved, { headers });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const err = new Error(errBody.message || `Failed to load file (${res.status})`);
    err.status = res.status;
    throw err;
  }

  return await res.blob();
}

export async function openProtectedMedia(url, { subdomain, token, filename = 'document' } = {}) {
  const previewWin = typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null;
  try {
    const blob = await fetchProtectedBlob(url, { subdomain, token });
    const objectUrl = URL.createObjectURL(blob);

    if (previewWin && !previewWin.closed) {
      previewWin.opener = null;
      previewWin.location.href = objectUrl;
    } else if (typeof document !== 'undefined') {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }

    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  } catch (err) {
    if (previewWin && !previewWin.closed) {
      previewWin.close();
    }
    throw err;
  }
}

export function calculateAge(dob, fallback = 25) {
  if (!dob) return fallback;
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return fallback;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    age--;
  }
  return age;
}

export function formatIncomeLakhs(annualIncome) {
  if (!annualIncome || Number(annualIncome) <= 0) return 'Undisclosed';
  return `₹ ${(Number(annualIncome) / 100000).toFixed(1)} Lakhs / yr`;
}
