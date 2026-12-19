'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Heart,
  Inbox,
  Send,
  Users,
  Check,
  X,
  Phone,
  Mail,
  MapPin,
  Briefcase,
  ShieldCheck,
  Crown,
  UserCog,
  Search,
  Lock,
  MessageCircle,
  Bookmark,
  ShieldOff,
  Receipt
} from 'lucide-react';
import TenantHeader from '../../../../components/TenantHeader';
import PortalUnavailable from '../../../../components/PortalUnavailable';
import MediaImage from '../../../../components/MediaImage';
import { apiRequest, calculateAge, getAuthSession } from '../../../../lib/api';

const TABS = [
  { id: 'received', label: 'Received Requests', icon: Inbox },
  { id: 'sent', label: 'Sent Requests', icon: Send },
  { id: 'accepted', label: 'Connected Matches', icon: Users },
  { id: 'shortlisted', label: 'Shortlisted', icon: Bookmark },
  { id: 'blocked', label: 'Blocked', icon: ShieldOff }
];

export default function MemberDashboardPage({ params }) {
  const { subdomain } = params;
  const [tenant, setTenant] = useState(null);
  const [user, setUser] = useState(null);
  const [activeTab, setActiveTab] = useState('received');
  const [interests, setInterests] = useState([]);
  const [shortlistedProfiles, setShortlistedProfiles] = useState([]);
  const [blockedProfiles, setBlockedProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [listLoading, setListLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [portalError, setPortalError] = useState(null);
  const [authTrigger, setAuthTrigger] = useState({ open: false, mode: 'login', seq: 0 });

  const loadHeaderAndUser = useCallback(async () => {
    try {
      const tenantData = await apiRequest(`/api/tenants/config/${subdomain}`);
      setTenant(tenantData.tenant);
      setPortalError(null);

      const { token } = getAuthSession(subdomain);
      if (token) {
        const meData = await apiRequest('/api/auth/me', { subdomain, token });
        setUser(meData.user);
      } else {
        setUser(null);
      }
    } catch (err) {
      if (
        err.status === 404 ||
        ['SUBSCRIPTION_EXPIRED', 'TENANT_SUSPENDED', 'SUBSCRIPTION_CANCELED'].includes(err.code)
      ) {
        setPortalError(err);
      } else if (err.status === 401) {
        setUser(null);
      }
    } finally {
      setLoading(false);
    }
  }, [subdomain]);

  const loadInterests = useCallback(async (tabType) => {
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setInterests([]);
      setShortlistedProfiles([]);
      setBlockedProfiles([]);
      return;
    }
    setListLoading(true);
    setErrorMsg(null);
    try {
      if (tabType === 'shortlisted') {
        const data = await apiRequest('/api/users/shortlisted', { subdomain, token });
        setShortlistedProfiles(data.profiles || []);
      } else if (tabType === 'blocked') {
        const data = await apiRequest('/api/users/blocked', { subdomain, token });
        setBlockedProfiles(data.profiles || []);
      } else {
        const data = await apiRequest(`/api/interests?type=${tabType}`, { subdomain, token });
        setInterests(data.interests || []);
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setListLoading(false);
    }
  }, [subdomain]);

  const handleRemoveShortlist = async (profileId) => {
    try {
      await apiRequest(`/api/users/${profileId}/shortlist`, { subdomain, method: 'POST' });
      setShortlistedProfiles((prev) => prev.filter((p) => p._id !== profileId));
      setStatusMsg('Removed from shortlist.');
      setTimeout(() => setStatusMsg(null), 2500);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleUnblockProfile = async (profileId) => {
    try {
      await apiRequest(`/api/users/${profileId}/block`, { subdomain, method: 'POST' });
      setBlockedProfiles((prev) => prev.filter((p) => p._id !== profileId));
      setStatusMsg('Profile unblocked. They can now view and connect with you again.');
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  useEffect(() => {
    loadHeaderAndUser();
  }, [loadHeaderAndUser]);

  useEffect(() => {
    if (user) {
      loadInterests(activeTab);
    }
  }, [user, activeTab, loadInterests]);

  const handleRespond = async (interestId, status) => {
    try {
      const data = await apiRequest(`/api/interests/${interestId}/respond`, {
        subdomain,
        method: 'PUT',
        body: { status }
      });
      setStatusMsg(data.message);
      loadInterests(activeTab);
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleWithdraw = async (interestId) => {
    try {
      const data = await apiRequest(`/api/interests/${interestId}/cancel`, {
        subdomain,
        method: 'PUT'
      });
      setStatusMsg(data.message);
      loadInterests(activeTab);
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const primaryColor = tenant?.branding?.colors?.primary || '#E11D48';

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div
          className="w-10 h-10 border-4 border-t-transparent rounded-full animate-spin"
          style={{ borderColor: `${primaryColor} transparent transparent transparent` }}
        />
      </div>
    );
  }

  if (portalError || !tenant) {
    return <PortalUnavailable subdomain={subdomain} error={portalError} />;
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      <TenantHeader
        subdomain={subdomain}
        tenant={tenant}
        openAuthRequest={authTrigger}
        onAuthChange={() => loadHeaderAndUser()}
      />

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
        {!user ? (
          <div className="max-w-md mx-auto bg-white p-8 rounded-3xl border border-slate-200 shadow-sm text-center mt-10">
            <div
              className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center text-white mb-4 shadow"
              style={{ backgroundColor: primaryColor }}
            >
              <Lock className="w-7 h-7" />
            </div>
            <h2 className="text-2xl font-bold text-slate-900">Member Sign In Required</h2>
            <p className="text-sm text-slate-600 mt-2">
              Sign in to view your received interests, accept or decline match requests, and access unlocked contact numbers.
            </p>
            <button
              type="button"
              onClick={() => setAuthTrigger({ open: true, mode: 'login', seq: Date.now() })}
              className="mt-6 w-full py-3 rounded-xl text-white font-bold text-sm shadow hover:opacity-90 transition"
              style={{ backgroundColor: primaryColor }}
            >
              Sign In to My Account
            </button>
          </div>
        ) : (
          <div className="space-y-8">
            {/* Member Welcome Banner */}
            <div className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
              <div className="flex items-center space-x-4">
                <MediaImage
                  subdomain={subdomain}
                  src={user.photos?.[0]?.url}
                  alt={user.personal?.firstName}
                  className="w-16 h-16 rounded-2xl object-cover border border-slate-200 shrink-0"
                />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-2xl font-bold text-slate-900">
                      {user.personal?.firstName} {user.personal?.lastName}
                    </h1>
                    {user.verification?.verificationBadge && (
                      <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold flex items-center space-x-1">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>Verified</span>
                      </span>
                    )}
                    <span className="px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold uppercase flex items-center space-x-1">
                      <Crown className="w-3 h-3" />
                      <span>{user.membership?.planType || 'free'} Plan</span>
                    </span>
                  </div>
                  <p className="text-sm text-slate-500 mt-1">
                    {user.professional?.occupation || 'Member'} • {user.location?.city || 'India'} • Contacts left:{' '}
                    <strong className="text-slate-800">{user.membership?.contactsRemaining || 0}</strong>
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-3">
                <Link
                  href={`/tenant/${subdomain}/plans`}
                  className="px-4 py-2.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 font-semibold text-sm hover:bg-amber-100 transition flex items-center space-x-1.5"
                >
                  <Receipt className="w-4 h-4" />
                  <span>Plans &amp; Receipts</span>
                </Link>
                <Link
                  href={`/tenant/${subdomain}/profile/edit`}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold text-sm hover:bg-slate-50 transition flex items-center space-x-1.5"
                >
                  <UserCog className="w-4 h-4" />
                  <span>Edit Profile & Preferences</span>
                </Link>
                <Link
                  href={`/tenant/${subdomain}/search`}
                  className="px-5 py-2.5 rounded-xl text-white font-semibold text-sm shadow hover:opacity-90 transition flex items-center space-x-1.5"
                  style={{ backgroundColor: primaryColor }}
                >
                  <Search className="w-4 h-4" />
                  <span>Find Matches</span>
                </Link>
              </div>
            </div>

            {statusMsg && (
              <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium">
                {statusMsg}
              </div>
            )}
            {errorMsg && (
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-medium">
                {errorMsg}
              </div>
            )}

            {/* Interests Navigation Tabs */}
            <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-4">
              {TABS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`px-5 py-2.5 rounded-xl text-sm font-bold flex items-center space-x-2 transition ${
                    activeTab === id
                      ? 'text-white shadow-md'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                  style={activeTab === id ? { backgroundColor: primaryColor } : undefined}
                >
                  <Icon className="w-4 h-4" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {/* Interests / Shortlisted List */}
            {listLoading ? (
              <div className="py-16 text-center text-slate-500 text-sm">Loading...</div>
            ) : activeTab === 'shortlisted' ? (
              shortlistedProfiles.length === 0 ? (
                <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center">
                  <Bookmark className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                  <h3 className="text-lg font-bold text-slate-900">No Shortlisted Profiles Yet</h3>
                  <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
                    Click the bookmark icon on any match card to save profiles for easy comparison later.
                  </p>
                  <Link
                    href={`/tenant/${subdomain}/search`}
                    className="mt-5 inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl text-white text-sm font-semibold shadow"
                    style={{ backgroundColor: primaryColor }}
                  >
                    <Search className="w-4 h-4" />
                    <span>Browse Matches</span>
                  </Link>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {shortlistedProfiles.map((p) => {
                    const age = calculateAge(p.personal?.dob);
                    return (
                      <div
                        key={p._id}
                        className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex items-center justify-between gap-4"
                      >
                        <div className="flex items-center gap-4 min-w-0">
                          <MediaImage
                            subdomain={subdomain}
                            src={p.photos?.[0]?.url}
                            alt={p.personal?.firstName}
                            className="w-16 h-20 rounded-xl object-cover border border-slate-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <Link
                              href={`/tenant/${subdomain}/profile/${p._id}`}
                              className="text-base font-bold text-slate-900 hover:underline truncate block"
                            >
                              {p.personal?.firstName} {p.personal?.lastName}
                            </Link>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {age} yrs • {p.religious?.religion} {p.religious?.caste ? `(${p.religious.caste})` : ''}
                            </p>
                            <p className="text-xs text-slate-500 truncate mt-1">
                              {p.professional?.occupation || 'Member'} • {p.location?.city || 'India'}
                            </p>
                            {p.compatibility && (
                              <span className="inline-block mt-1.5 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[11px] font-bold">
                                {p.compatibility.score}% Match
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-col items-end space-y-2 shrink-0">
                          <Link
                            href={`/tenant/${subdomain}/profile/${p._id}`}
                            className="px-3.5 py-1.5 rounded-lg text-white text-xs font-bold shadow"
                            style={{ backgroundColor: primaryColor }}
                          >
                            View Biodata
                          </Link>
                          <button
                            type="button"
                            onClick={() => handleRemoveShortlist(p._id)}
                            className="text-[11px] font-semibold text-slate-400 hover:text-rose-600"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : activeTab === 'blocked' ? (
              blockedProfiles.length === 0 ? (
                <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center">
                  <ShieldOff className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                  <h3 className="text-lg font-bold text-slate-900">No Blocked Profiles</h3>
                  <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
                    Profiles you block are hidden from matchmaking search and prevented from sending you requests. You can unblock them here anytime.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {blockedProfiles.map((p) => {
                    const age = calculateAge(p.personal?.dob);
                    return (
                      <div
                        key={p._id}
                        className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex items-center justify-between gap-4"
                      >
                        <div className="flex items-center gap-4 min-w-0">
                          <MediaImage
                            subdomain={subdomain}
                            src={p.photos?.[0]?.url}
                            alt={p.personal?.firstName}
                            className="w-14 h-16 rounded-xl object-cover border border-slate-200 shrink-0 grayscale"
                          />
                          <div className="min-w-0">
                            <div className="text-base font-bold text-slate-900 truncate">
                              {p.personal?.firstName} {p.personal?.lastName}
                            </div>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {age} yrs &bull; {p.religious?.religion || 'Member'}
                            </p>
                            <p className="text-xs text-slate-400 truncate mt-1">
                              {p.professional?.occupation || 'Member'} &bull; {p.location?.city || 'India'}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleUnblockProfile(p._id)}
                          className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-300 text-xs font-bold shrink-0 transition"
                        >
                          Unblock
                        </button>
                      </div>
                    );
                  })}
                </div>
              )
            ) : interests.length === 0 ? (
              <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center">
                <Heart className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                <h3 className="text-lg font-bold text-slate-900">
                  {activeTab === 'received' && 'No Received Requests Yet'}
                  {activeTab === 'sent' && 'You Haven’t Sent Any Interests Yet'}
                  {activeTab === 'accepted' && 'No Mutual Connections Yet'}
                </h3>
                <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
                  Explore verified profiles and express interest to start connecting with prospective partners.
                </p>
                <Link
                  href={`/tenant/${subdomain}/search`}
                  className="mt-5 inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl text-white text-sm font-semibold shadow"
                  style={{ backgroundColor: primaryColor }}
                >
                  <Search className="w-4 h-4" />
                  <span>Browse Matches</span>
                </Link>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {interests.map((item) => {
                  const p = item.profile;
                  const age = calculateAge(p.personal?.dob);

                  return (
                    <div
                      key={item._id}
                      className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="flex items-start gap-4">
                        {p.isPhotoLocked && p.photoPrivacyMode === 'request_only' ? (
                          <div className="w-20 h-24 rounded-xl bg-slate-900 text-white flex flex-col items-center justify-center p-2 text-center shrink-0">
                            <Lock className="w-5 h-5 text-amber-400 mb-1" />
                            <span className="text-[9px] font-bold uppercase leading-tight">Photo Locked</span>
                          </div>
                        ) : (
                          <div className="relative w-20 h-24 rounded-xl overflow-hidden border border-slate-200 shrink-0 bg-slate-100">
                            <MediaImage
                              subdomain={subdomain}
                              src={p.photos?.[0]?.url}
                              alt={p.personal?.firstName}
                              className={`w-full h-full object-cover ${
                                p.isPhotoLocked && p.photoPrivacyMode === 'blurred'
                                  ? 'blur-lg scale-110 opacity-80'
                                  : ''
                              }`}
                            />
                            {p.isPhotoLocked && p.photoPrivacyMode === 'blurred' && (
                              <div className="absolute inset-0 bg-black/30 flex items-center justify-center">
                                <Lock className="w-4 h-4 text-amber-300" />
                              </div>
                            )}
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <Link
                              href={`/tenant/${subdomain}/profile/${p._id}`}
                              className="text-lg font-bold text-slate-900 hover:underline truncate"
                            >
                              {p.personal?.firstName} {p.personal?.lastName}
                            </Link>
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase shrink-0 ${
                                item.status === 'accepted'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : item.status === 'declined'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {item.status}
                            </span>
                          </div>

                          <p className="text-xs text-slate-500 mt-0.5">
                            {age} yrs • {p.religious?.religion} {p.religious?.caste ? `(${p.religious.caste})` : ''}
                          </p>

                          <div className="mt-2 space-y-1 text-xs text-slate-600">
                            <div className="flex items-center space-x-1.5">
                              <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span className="truncate">{p.professional?.occupation || 'Professional'}</span>
                            </div>
                            <div className="flex items-center space-x-1.5">
                              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span className="truncate">{p.location?.city || 'India'}, {p.location?.state || ''}</span>
                            </div>
                          </div>

                          {item.message && (
                            <p className="mt-2.5 text-xs italic text-slate-500 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                              "{item.message}"
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Unlocked Contacts when Accepted */}
                      {item.status === 'accepted' && !p.isContactLocked && (p.phone || p.email) && (
                        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center space-x-1.5 font-mono">
                            <Phone className="w-3.5 h-3.5 text-emerald-700" />
                            <span>{p.phone}</span>
                          </span>
                          <span className="flex items-center space-x-1.5 font-mono">
                            <Mail className="w-3.5 h-3.5 text-emerald-700" />
                            <span>{p.email}</span>
                          </span>
                        </div>
                      )}

                      {/* Card Footer Actions */}
                      <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                        <Link
                          href={`/tenant/${subdomain}/profile/${p._id}`}
                          className="text-xs font-semibold text-slate-600 hover:text-slate-900"
                        >
                          View Full Biodata →
                        </Link>

                        {activeTab === 'received' && item.status === 'pending' && (
                          <div className="flex items-center space-x-2">
                            <button
                              type="button"
                              onClick={() => handleRespond(item._id, 'declined')}
                              className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-rose-50 hover:text-rose-700 text-xs font-bold flex items-center space-x-1"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Decline</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRespond(item._id, 'accepted')}
                              className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center space-x-1 shadow-sm"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Accept</span>
                            </button>
                          </div>
                        )}

                        {activeTab === 'sent' && item.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => handleWithdraw(item._id)}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-rose-50 hover:text-rose-700 text-xs font-bold"
                          >
                            Withdraw Request
                          </button>
                        )}

                        {item.status === 'accepted' && (
                          <Link
                            href={`/tenant/${subdomain}/chat?partnerId=${p._id}`}
                            className="px-3.5 py-1.5 rounded-lg text-white text-xs font-bold flex items-center space-x-1.5 shadow-sm hover:opacity-90 transition"
                            style={{ backgroundColor: primaryColor }}
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>Chat Now</span>
                          </Link>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
