'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { io } from 'socket.io-client';
import { Heart, Search, LayoutDashboard, MessageCircle, UserCog, LogOut, LogIn, Shield, Bell, CheckCheck, Crown } from 'lucide-react';
import { API_ORIGIN, apiRequest, clearAuthSession, getAuthSession } from '../lib/api';
import AuthModal from './AuthModal';

export default function TenantHeader({ subdomain, tenant, onAuthChange, openAuthRequest }) {
  const [session, setSession] = useState({ token: null, user: null });
  const [authModal, setAuthModal] = useState({ open: false, mode: 'login' });
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const notifContainerRef = useRef(null);

  const syncSession = () => {
    setSession(getAuthSession(subdomain));
  };

  useEffect(() => {
    syncSession();
    const handler = (e) => {
      if (!e.detail?.subdomain || e.detail.subdomain === subdomain) {
        syncSession();
      }
    };
    window.addEventListener('matrimony-auth-changed', handler);
    window.addEventListener('storage', syncSession);
    return () => {
      window.removeEventListener('matrimony-auth-changed', handler);
      window.removeEventListener('storage', syncSession);
    };
  }, [subdomain]);

  useEffect(() => {
    if (openAuthRequest?.open) {
      setAuthModal({ open: true, mode: openAuthRequest.mode || 'login' });
    }
  }, [openAuthRequest]);

  // Close notification popover on outside click
  useEffect(() => {
    const onDocClick = (e) => {
      if (notifContainerRef.current && !notifContainerRef.current.contains(e.target)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const loadNotifications = useCallback(async () => {
    const { token, user } = getAuthSession(subdomain);
    if (!token || !user || user.role === 'tenant_admin') {
      setNotifications([]);
      setUnreadCount(0);
      return;
    }

    try {
      const data = await apiRequest('/api/notifications', { subdomain, token });
      setNotifications(data.notifications || []);
      setUnreadCount(data.unreadCount || 0);
    } catch {
      // Ignore transient errors
    }
  }, [subdomain]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications, session.token]);

  // Real-time notification listener via Socket.io
  useEffect(() => {
    const { token, user } = session;
    if (!token || !user || user.role === 'tenant_admin') return;

    const socket = io(API_ORIGIN, {
      auth: { token },
      transports: ['websocket', 'polling']
    });

    socket.on('notification', (notif) => {
      setNotifications((prev) => (prev.some((n) => n._id === notif._id) ? prev : [notif, ...prev].slice(0, 25)));
      setUnreadCount((c) => c + 1);
    });

    return () => {
      socket.disconnect();
    };
  }, [session.token, session.user]);

  const handleMarkAllRead = async () => {
    try {
      await apiRequest('/api/notifications/read', { subdomain, method: 'PUT' });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch {
      // Ignore
    }
  };

  const primaryColor = tenant?.branding?.colors?.primary || '#E11D48';
  const currentUser = session.user;

  const handleLogout = () => {
    clearAuthSession(subdomain);
    syncSession();
    setNotifications([]);
    setUnreadCount(0);
    onAuthChange?.(null);
  };

  return (
    <>
      <header className="border-b bg-white sticky top-0 z-40 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 min-h-16 py-2 flex flex-wrap items-center justify-between gap-3">
          <Link href={`/tenant/${subdomain}`} className="flex items-center space-x-3">
            <div
              className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center text-white shadow shrink-0"
              style={{ backgroundColor: primaryColor }}
            >
              <Heart className="w-5 h-5 fill-white" />
            </div>
            <div>
              <span className="text-base sm:text-xl font-bold text-slate-900 leading-tight block">
                {tenant?.name || subdomain}
              </span>
              <span className="block text-[11px] text-slate-400 font-mono">
                {tenant?.customDomain || `${subdomain}.matrimonysaas.com`}
              </span>
            </div>
          </Link>

          <nav className="flex flex-wrap items-center gap-2 sm:gap-3">
            <Link
              href={`/tenant/${subdomain}/search`}
              className="px-3 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold text-xs sm:text-sm hover:bg-slate-50 transition flex items-center space-x-1.5"
            >
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <span>Matches</span>
            </Link>
            <Link
              href={`/tenant/${subdomain}/plans`}
              className="px-3 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold text-xs sm:text-sm hover:bg-slate-50 transition flex items-center space-x-1.5"
            >
              <Crown className="w-3.5 h-3.5 text-amber-500" />
              <span>Plans</span>
            </Link>

            {currentUser && currentUser.role !== 'tenant_admin' && (
              <>
                <Link
                  href={`/tenant/${subdomain}/dashboard`}
                  className="px-3 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold text-xs sm:text-sm hover:bg-slate-50 transition flex items-center space-x-1.5"
                >
                  <LayoutDashboard className="w-3.5 h-3.5 text-slate-500" />
                  <span>Dashboard</span>
                </Link>
                <Link
                  href={`/tenant/${subdomain}/chat`}
                  className="px-3 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold text-xs sm:text-sm hover:bg-slate-50 transition flex items-center space-x-1.5"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-slate-500" />
                  <span>Chat</span>
                </Link>
                <Link
                  href={`/tenant/${subdomain}/profile/edit`}
                  className="px-3 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold text-xs sm:text-sm hover:bg-slate-50 transition flex items-center space-x-1.5"
                >
                  <UserCog className="w-3.5 h-3.5 text-slate-500" />
                  <span>My Profile</span>
                </Link>
              </>
            )}

            <Link
              href={`/tenant/${subdomain}/admin`}
              className="px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition shadow flex items-center space-x-1"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Agency Admin</span>
            </Link>

            {currentUser ? (
              <div className="flex items-center space-x-2 pl-1">
                {currentUser.role !== 'tenant_admin' && (
                  <div className="relative" ref={notifContainerRef}>
                    <button
                      type="button"
                      onClick={() => setNotifOpen((o) => !o)}
                      aria-label="Notifications"
                      className="relative p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 transition"
                    >
                      <Bell className="w-4 h-4" />
                      {unreadCount > 0 && (
                        <span
                          className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-white text-[10px] font-bold flex items-center justify-center shadow"
                          style={{ backgroundColor: primaryColor }}
                        >
                          {unreadCount}
                        </span>
                      )}
                    </button>

                    {notifOpen && (
                      <div className="absolute right-0 mt-2 w-80 bg-white rounded-2xl border border-slate-200 shadow-2xl z-50 overflow-hidden">
                        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                            Notifications
                          </span>
                          {unreadCount > 0 && (
                            <button
                              type="button"
                              onClick={handleMarkAllRead}
                              className="text-[11px] font-semibold text-slate-500 hover:text-slate-900 inline-flex items-center space-x-1"
                            >
                              <CheckCheck className="w-3.5 h-3.5" />
                              <span>Mark all read</span>
                            </button>
                          )}
                        </div>
                        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                          {notifications.length === 0 ? (
                            <div className="p-6 text-center text-xs text-slate-400">
                              No notifications yet.
                            </div>
                          ) : (
                            notifications.map((n) => (
                              <Link
                                key={n._id}
                                href={`/tenant/${subdomain}${n.link || '/dashboard'}`}
                                onClick={() => setNotifOpen(false)}
                                className={`block px-4 py-3 hover:bg-slate-50 transition ${
                                  n.isRead ? 'bg-white' : 'bg-rose-50/40'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-bold text-slate-900">{n.title}</span>
                                  {!n.isRead && (
                                    <span
                                      className="w-2 h-2 rounded-full shrink-0"
                                      style={{ backgroundColor: primaryColor }}
                                    />
                                  )}
                                </div>
                                <p className="text-xs text-slate-600 mt-0.5">{n.message}</p>
                                <span className="block text-[10px] text-slate-400 mt-1">
                                  {new Date(n.createdAt).toLocaleString()}
                                </span>
                              </Link>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <span className="text-xs font-semibold text-slate-700 bg-slate-100 px-2.5 py-1.5 rounded-lg">
                  Hi, {currentUser.personal?.firstName || 'Member'}
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  title="Logout"
                  className="p-2 rounded-lg border border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-200 transition"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setAuthModal({ open: true, mode: 'login' })}
                  className="px-3 py-2 rounded-lg border border-slate-300 text-slate-800 text-xs sm:text-sm font-semibold hover:bg-slate-50 transition flex items-center space-x-1"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign In</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAuthModal({ open: true, mode: 'register' })}
                  className="px-4 py-2 rounded-lg text-white text-xs sm:text-sm font-semibold shadow transition hover:opacity-90"
                  style={{ backgroundColor: primaryColor }}
                >
                  Register Free
                </button>
              </div>
            )}
          </nav>
        </div>

        {tenant?.subscriptionState?.inGracePeriod && (
          <div className="bg-amber-50 border-t border-amber-200 px-4 py-2 text-xs text-amber-900">
            <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>Subscription Grace Period:</strong> Agency plan ended{' '}
                {tenant.subscriptionState.expiresAt
                  ? `on ${new Date(tenant.subscriptionState.expiresAt).toLocaleDateString()}`
                  : 'recently'}
                . Grace access remains open until{' '}
                {tenant.subscriptionState.graceEndsAt
                  ? new Date(tenant.subscriptionState.graceEndsAt).toLocaleDateString()
                  : 'soon'}{' '}
                (new member registrations &amp; upgrades are paused).
              </span>
              <Link href={`/tenant/${subdomain}/admin`} className="font-bold underline text-amber-950 hover:text-amber-800">
                Agency Admin Renewal →
              </Link>
            </div>
          </div>
        )}
      </header>

      <AuthModal
        isOpen={authModal.open}
        initialMode={authModal.mode}
        onClose={() => setAuthModal({ ...authModal, open: false })}
        subdomain={subdomain}
        tenantName={tenant?.name}
        primaryColor={primaryColor}
        quotaReached={Boolean(tenant?.quotaReached)}
        onSuccess={(data) => {
          syncSession();
          onAuthChange?.(data.user);
        }}
      />
    </>
  );
}
