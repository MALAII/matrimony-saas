'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Heart,
  ArrowLeft,
  ShieldCheck,
  Lock,
  Unlock,
  Phone,
  Mail,
  Send,
  CheckCircle2,
  Sparkles,
  Crown,
  Check,
  X,
  MessageCircle,
  Bookmark,
  Ban,
  Flag
} from 'lucide-react';
import TenantHeader from '../../../../../components/TenantHeader';
import PortalUnavailable from '../../../../../components/PortalUnavailable';
import MediaImage from '../../../../../components/MediaImage';
import {
  apiRequest,
  calculateAge,
  formatIncomeLakhs,
  getAuthSession,
  setAuthSession
} from '../../../../../lib/api';
import { openRazorpayCheckout } from '../../../../../lib/payments';

export default function ProfileDetailsPage({ params }) {
  const { subdomain, id } = params;
  const [tenant, setTenant] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showPaywallModal, setShowPaywallModal] = useState(false);
  const [unlockLoading, setUnlockLoading] = useState(false);
  const [checkoutLoadingPlan, setCheckoutLoadingPlan] = useState(null);
  const [pendingPaywallOrder, setPendingPaywallOrder] = useState(null);
  const [verifyingPaywallOrder, setVerifyingPaywallOrder] = useState(false);
  const [checkoutMessage, setCheckoutMessage] = useState(null);
  const [interestLoading, setInterestLoading] = useState(false);
  const [interestError, setInterestError] = useState(null);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportForm, setReportForm] = useState({ reason: 'fake_profile', details: '' });
  const [reportSubmitting, setReportSubmitting] = useState(false);
  const [portalError, setPortalError] = useState(null);
  const [authTrigger, setAuthTrigger] = useState({ open: false, mode: 'login', seq: 0 });
  const [isTenantAdmin, setIsTenantAdmin] = useState(false);

  useEffect(() => {
    const syncRole = () => {
      setIsTenantAdmin(getAuthSession(subdomain).user?.role === 'tenant_admin');
    };
    syncRole();
    window.addEventListener('matrimony-auth-changed', syncRole);
    window.addEventListener('storage', syncRole);
    return () => {
      window.removeEventListener('matrimony-auth-changed', syncRole);
      window.removeEventListener('storage', syncRole);
    };
  }, [subdomain]);

  const loadData = useCallback(async () => {
    try {
      const tenantData = await apiRequest(`/api/tenants/config/${subdomain}`);
      setTenant(tenantData.tenant);
      setPortalError(null);
      const profileData = await apiRequest(`/api/users/${id}`, { subdomain });
      setProfile(profileData.profile);
    } catch (err) {
      if (
        err.status === 404 ||
        ['SUBSCRIPTION_EXPIRED', 'TENANT_SUSPENDED', 'SUBSCRIPTION_CANCELED'].includes(err.code)
      ) {
        setPortalError(err);
      } else {
        console.error('Failed to load profile details', err);
      }
    } finally {
      setLoading(false);
    }
  }, [subdomain, id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSendInterest = async () => {
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }

    setInterestLoading(true);
    setInterestError(null);
    try {
      await apiRequest('/api/interests', {
        subdomain,
        method: 'POST',
        body: { receiverId: profile._id }
      });
      await loadData();
    } catch (err) {
      if (err.status === 401) {
        setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      } else {
        setInterestError(err.message);
      }
    } finally {
      setInterestLoading(false);
    }
  };

  const handleRespondInterest = async (status) => {
    if (!profile?.connection?.id) return;
    setInterestLoading(true);
    setInterestError(null);
    try {
      await apiRequest(`/api/interests/${profile.connection.id}/respond`, {
        subdomain,
        method: 'PUT',
        body: { status }
      });
      await loadData();
    } catch (err) {
      setInterestError(err.message);
    } finally {
      setInterestLoading(false);
    }
  };

  const handleUnlockWithCredit = async () => {
    const { token, user } = getAuthSession(subdomain);
    if (!token) {
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }

    setUnlockLoading(true);
    setInterestError(null);
    try {
      const data = await apiRequest(`/api/users/${id}/unlock-contact`, {
        subdomain,
        method: 'POST'
      });
      if (user) {
        setAuthSession(subdomain, token, {
          ...user,
          membership: { ...(user.membership || {}), contactsRemaining: data.contactsRemaining }
        });
      }
      setCheckoutMessage('Contact unlocked using 1 credit!');
      await loadData();
      setTimeout(() => setCheckoutMessage(null), 3500);
    } catch (err) {
      if (err.status === 402) {
        setShowPaywallModal(true);
      } else if (err.status === 401) {
        setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      } else {
        setInterestError(err.message);
      }
    } finally {
      setUnlockLoading(false);
    }
  };

  const completePaywallVerification = async (verifyBody) => {
    const { token } = getAuthSession(subdomain);
    const verifyData = await apiRequest('/api/users/membership/verify-payment', {
      subdomain,
      token,
      method: 'POST',
      body: verifyBody
    });
    if (verifyData.user) {
      setAuthSession(subdomain, token, verifyData.user);
    }
    setPendingPaywallOrder(null);
    setShowPaywallModal(false);
    setCheckoutMessage(
      `${verifyData.message} Receipt: ${verifyData.payment?.receiptNumber || verifyData.payment?.transactionRef}`
    );
    await loadData();
    setTimeout(() => setCheckoutMessage(null), 5000);
  };

  const handleCheckoutPlan = async (planType) => {
    const { token, user: sessionUser } = getAuthSession(subdomain);
    if (!token) {
      setShowPaywallModal(false);
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }

    setCheckoutLoadingPlan(planType);
    setInterestError(null);
    try {
      const configuredProvider = tenant?.config?.paymentGateway?.provider;
      const provider = ['razorpay', 'stripe'].includes(configuredProvider) ? configuredProvider : 'demo_checkout';
      const data = await apiRequest('/api/users/membership/create-order', {
        subdomain,
        token,
        method: 'POST',
        body: { planType, provider }
      });

      const order = data.order;
      if (order?.mode === 'live' && order?.checkoutUrl) {
        window.location.href = order.checkoutUrl;
        return;
      }

      if (order?.mode === 'live' && order?.provider === 'razorpay') {
        const rzpRes = await openRazorpayCheckout({
          order,
          portalName: tenant?.name || subdomain,
          user: sessionUser,
          themeColor: tenant?.branding?.colors?.primary || '#E11D48'
        });
        await completePaywallVerification({
          orderId: rzpRes.razorpay_order_id,
          paymentId: rzpRes.razorpay_payment_id,
          signature: rzpRes.razorpay_signature
        });
        return;
      }

      setPendingPaywallOrder(order);
    } catch (err) {
      setInterestError(err.message);
    } finally {
      setCheckoutLoadingPlan(null);
    }
  };

  const handleConfirmPaywallSandbox = async () => {
    if (!pendingPaywallOrder) return;
    setVerifyingPaywallOrder(true);
    setInterestError(null);
    try {
      const paymentId = `pay_${pendingPaywallOrder.provider}_${Date.now().toString(36)}`;
      await completePaywallVerification({
        orderId: pendingPaywallOrder.orderId,
        paymentId,
        sandboxConfirmToken: pendingPaywallOrder.sandboxConfirmToken
      });
    } catch (err) {
      setInterestError(err.message);
    } finally {
      setVerifyingPaywallOrder(false);
    }
  };

  const handleToggleShortlist = async () => {
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }
    try {
      const data = await apiRequest(`/api/users/${id}/shortlist`, { subdomain, method: 'POST' });
      setProfile((prev) => ({ ...prev, isShortlisted: data.shortlisted }));
      setCheckoutMessage(data.message);
      setTimeout(() => setCheckoutMessage(null), 2500);
    } catch (err) {
      setInterestError(err.message);
    }
  };

  const handleToggleBlock = async () => {
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }
    try {
      const data = await apiRequest(`/api/users/${id}/block`, { subdomain, method: 'POST' });
      setProfile((prev) => ({ ...prev, isBlocked: data.blocked }));
      setCheckoutMessage(data.message);
      setTimeout(() => setCheckoutMessage(null), 3500);
    } catch (err) {
      setInterestError(err.message);
    }
  };

  const handleReportSubmit = async (e) => {
    e.preventDefault();
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setShowReportModal(false);
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }

    setReportSubmitting(true);
    try {
      const data = await apiRequest(`/api/users/${id}/report`, {
        subdomain,
        method: 'POST',
        body: reportForm
      });
      setShowReportModal(false);
      setReportForm({ reason: 'fake_profile', details: '' });
      setCheckoutMessage(data.message);
      setTimeout(() => setCheckoutMessage(null), 4000);
    } catch (err) {
      setInterestError(err.message);
    } finally {
      setReportSubmitting(false);
    }
  };

  const primaryColor = tenant?.branding?.colors?.primary || '#E11D48';

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div
          className="w-12 h-12 border-4 border-t-transparent rounded-full animate-spin"
          style={{ borderColor: `${primaryColor} transparent transparent transparent` }}
        ></div>
      </div>
    );
  }

  if (portalError || !tenant) {
    return <PortalUnavailable subdomain={subdomain} error={portalError} />;
  }

  if (!profile) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center max-w-md">
          <Heart className="w-12 h-12 text-slate-300 mx-auto mb-3" />
          <h3 className="text-xl font-bold text-slate-900">Profile Not Found</h3>
          <p className="text-sm text-slate-500 mt-1">This matrimony profile may have been deactivated or removed.</p>
          <Link
            href={`/tenant/${subdomain}/search`}
            className="mt-4 inline-block px-5 py-2 rounded-xl text-white text-sm font-semibold"
            style={{ backgroundColor: primaryColor }}
          >
            Back to Search
          </Link>
        </div>
      </div>
    );
  }

  const age = calculateAge(profile.personal?.dob, 26);
  const conn = profile.connection;
  const plans = tenant?.membershipPlans || [];
  const currencySymbol = tenant?.config?.currency === 'USD' ? '$' : '₹';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 pb-20">
      <TenantHeader
        subdomain={subdomain}
        tenant={tenant}
        openAuthRequest={authTrigger}
        onAuthChange={() => loadData()}
      />

      <div className="max-w-6xl mx-auto px-4 sm:px-6 mt-6">
        <Link
          href={`/tenant/${subdomain}/search`}
          className="inline-flex items-center space-x-2 text-sm font-semibold text-slate-500 hover:text-slate-900 transition mb-6"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Matches</span>
        </Link>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left Column: Photo & Contact Paywall Card */}
          <div className="lg:col-span-1 space-y-6">
            <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-sm sticky top-24">
              {/* Photo */}
              <div className="relative aspect-[3/4] bg-slate-100 overflow-hidden">
                {profile.isPhotoLocked && profile.photoPrivacyMode === 'request_only' ? (
                  <div className="w-full h-full bg-slate-900 text-white flex flex-col items-center justify-center p-6 text-center">
                    <Lock className="w-10 h-10 text-amber-400 mb-3" />
                    <span className="text-sm font-bold uppercase tracking-wider">Photos Protected by Member</span>
                    <span className="text-xs text-slate-300 mt-1.5">
                      Connect or unlock this profile to request photo visibility.
                    </span>
                  </div>
                ) : (
                  <MediaImage
                    subdomain={subdomain}
                    src={profile.photos?.[0]?.url}
                    alt={profile.personal?.firstName}
                    className={`w-full h-full object-cover ${
                      profile.isPhotoLocked && profile.photoPrivacyMode === 'blurred'
                        ? 'blur-2xl scale-110 opacity-80'
                        : ''
                    }`}
                  />
                )}
                {profile.isPhotoLocked && profile.photoPrivacyMode === 'blurred' && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/30 text-white p-4 text-center">
                    <Lock className="w-8 h-8 text-amber-300 mb-2" />
                    <span className="text-xs font-bold uppercase tracking-wider px-3 py-1 rounded-full bg-black/50">
                      Photos Blurred Until Connected
                    </span>
                  </div>
                )}
                {profile.verification?.verificationBadge && (
                  <div className="absolute top-4 left-4 right-4 flex justify-between items-center">
                    <span className="px-3 py-1 rounded-full bg-black/50 backdrop-blur-md text-white text-xs font-semibold flex items-center space-x-1">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Govt ID Verified</span>
                    </span>
                  </div>
                )}
              </div>

              {/* Quick Actions & Paywall Box */}
              <div className="p-6 space-y-4">
                <div>
                  <h2 className="text-2xl font-bold text-slate-900">
                    {profile.personal?.firstName} {profile.personal?.lastName}
                  </h2>
                  <p className="text-sm text-slate-500">
                    Profile Managed by:{' '}
                    <span className="capitalize font-semibold text-slate-700">{profile.profileFor || 'Self'}</span>
                  </p>
                </div>

                {checkoutMessage && (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium">
                    {checkoutMessage}
                  </div>
                )}

                {/* Contact Card: Unlocked vs Locked */}
                {profile.isContactLocked ? (
                  <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 text-left space-y-3">
                    <div className="flex items-center space-x-2 text-amber-800 font-bold text-sm">
                      <Lock className="w-4 h-4" />
                      <span>Contact Information (Locked)</span>
                    </div>

                    <div className="space-y-1 text-xs text-slate-600 font-mono">
                      <div className="flex items-center space-x-2">
                        <Phone className="w-3.5 h-3.5 text-slate-400" />
                        <span>{profile.phone}</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Mail className="w-3.5 h-3.5 text-slate-400" />
                        <span>{profile.email}</span>
                      </div>
                    </div>

                    {profile.isAcceptedOnlyContact ? (
                      <p className="text-xs font-semibold text-amber-900 bg-amber-100/80 px-3 py-2 rounded-xl">
                        Restricted by member privacy: send an interest request — contact unlocks once accepted.
                      </p>
                    ) : profile.viewerContactsRemaining > 0 ? (
                      <button
                        type="button"
                        onClick={handleUnlockWithCredit}
                        disabled={unlockLoading}
                        className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow transition flex items-center justify-center space-x-2 disabled:opacity-50"
                      >
                        <Unlock className="w-4 h-4" />
                        <span>
                          {unlockLoading
                            ? 'Unlocking...'
                            : `Unlock with 1 Credit (${profile.viewerContactsRemaining} left)`}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          const { token } = getAuthSession(subdomain);
                          if (!token) {
                            setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
                          } else {
                            setShowPaywallModal(true);
                          }
                        }}
                        className="w-full py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 text-white font-bold text-xs shadow hover:opacity-95 transition flex items-center justify-center space-x-2"
                      >
                        <Crown className="w-4 h-4" />
                        <span>Upgrade to Unlock Contact</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-left space-y-2.5">
                    <div className="flex items-center space-x-2 text-emerald-800 font-bold text-sm">
                      <Unlock className="w-4 h-4" />
                      <span>Direct Contact Unlocked</span>
                    </div>
                    <div className="space-y-1.5 text-xs text-emerald-900 font-mono">
                      <div className="flex items-center space-x-2">
                        <Phone className="w-3.5 h-3.5 text-emerald-700" />
                        <span>{profile.phone}</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Mail className="w-3.5 h-3.5 text-emerald-700" />
                        <span>{profile.email}</span>
                      </div>
                    </div>
                  </div>
                )}

                {interestError && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                    {interestError}
                  </div>
                )}

                {/* Connection Action State */}
                {isTenantAdmin ? (
                  <div className="space-y-2">
                    <div className="w-full py-2.5 px-3 rounded-2xl bg-slate-100 border border-slate-200 text-slate-600 font-semibold text-xs text-center">
                      Viewing as Agency Admin
                    </div>
                    <Link
                      href={`/tenant/${subdomain}/admin`}
                      className="w-full py-2.5 rounded-2xl bg-slate-900 text-white font-bold text-xs flex items-center justify-center hover:bg-slate-800 transition"
                    >
                      Back to Agency Admin
                    </Link>
                  </div>
                ) : conn?.status === 'accepted' ? (
                  <div className="space-y-2">
                    <div className="w-full py-2.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 font-bold text-xs flex items-center justify-center space-x-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Connected Match ✓</span>
                    </div>
                    <Link
                      href={`/tenant/${subdomain}/chat?partnerId=${profile._id}`}
                      className="w-full py-3 rounded-2xl text-white font-bold text-sm shadow hover:opacity-90 transition flex items-center justify-center space-x-2"
                      style={{ backgroundColor: primaryColor }}
                    >
                      <MessageCircle className="w-4 h-4" />
                      <span>Open Live Chat</span>
                    </Link>
                  </div>
                ) : conn?.direction === 'sent' ? (
                  <div className="w-full py-3 rounded-2xl bg-slate-100 text-slate-600 font-bold text-sm text-center capitalize">
                    Interest {conn.status}
                  </div>
                ) : conn?.direction === 'received' && conn?.status === 'pending' ? (
                  <div className="space-y-2">
                    <p className="text-xs text-center text-slate-600 font-semibold">
                      {profile.personal?.firstName} sent you an interest!
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => handleRespondInterest('declined')}
                        disabled={interestLoading}
                        className="py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs flex items-center justify-center space-x-1 hover:bg-rose-50 hover:text-rose-700"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Decline</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRespondInterest('accepted')}
                        disabled={interestLoading}
                        className="py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs flex items-center justify-center space-x-1 hover:bg-emerald-700"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Accept</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleSendInterest}
                    disabled={interestLoading}
                    className="w-full py-3 rounded-2xl text-white font-bold text-sm shadow hover:opacity-90 transition flex items-center justify-center space-x-2 disabled:opacity-60"
                    style={{ backgroundColor: primaryColor }}
                  >
                    <Send className="w-4 h-4" />
                    <span>{interestLoading ? 'Sending...' : 'Send Free Interest'}</span>
                  </button>
                )}

                {/* Shortlist & Safety Actions */}
                <div className="pt-2 border-t border-slate-100 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={handleToggleShortlist}
                    className={`py-2 px-2 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1 transition ${
                      profile.isShortlisted
                        ? 'bg-amber-50 border-amber-300 text-amber-700'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Bookmark className={`w-3.5 h-3.5 ${profile.isShortlisted ? 'fill-amber-500' : ''}`} />
                    <span>{profile.isShortlisted ? 'Saved' : 'Shortlist'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleBlock}
                    className={`py-2 px-2 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1 transition ${
                      profile.isBlocked
                        ? 'bg-rose-50 border-rose-300 text-rose-700'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>{profile.isBlocked ? 'Unblock' : 'Block'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const { token } = getAuthSession(subdomain);
                      if (!token) {
                        setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
                      } else {
                        setShowReportModal(true);
                      }
                    }}
                    className="py-2 px-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-rose-50 hover:text-rose-700 text-xs font-semibold flex items-center justify-center space-x-1 transition"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>Report</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Full Matrimonial Biodata */}
          <div className="lg:col-span-2 space-y-6">
            {/* Smart Compatibility Scorecard (visible to signed-in members viewing another profile) */}
            {!isTenantAdmin && profile.compatibility && (
              <div className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Partner Compatibility Score</h3>
                    <p className="text-xs text-slate-500">Matched against your saved Partner Expectations</p>
                  </div>
                  <div
                    className="px-4 py-1.5 rounded-2xl text-white font-black text-lg shadow"
                    style={{ backgroundColor: profile.compatibility.score >= 75 ? '#059669' : primaryColor }}
                  >
                    {profile.compatibility.score}% Match
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {profile.compatibility.breakdown.map((item) => (
                    <div
                      key={item.key}
                      className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between ${
                        item.matched
                          ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800'
                          : 'bg-slate-50 border-slate-200 text-slate-500'
                      }`}
                    >
                      <span>{item.label}</span>
                      {item.matched ? (
                        <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <X className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* About Me Card */}
            <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <h3 className="text-lg font-bold text-slate-900 flex items-center space-x-2">
                <Sparkles className="w-5 h-5" style={{ color: primaryColor }} />
                <span>About {profile.personal?.firstName}</span>
              </h3>
              <p className="text-slate-600 leading-relaxed text-sm">
                {profile.personal?.aboutMe || 'Not specified yet.'}
              </p>
            </div>

            {/* Basic & Personal Details */}
            <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <h3 className="text-lg font-bold text-slate-900 border-b pb-3">Basic Information</h3>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-6 text-sm">
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Age / Height</span>
                  <p className="font-bold text-slate-800 mt-1">
                    {age ? `${age} yrs` : 'Not Specified'}
                    {profile.personal?.heightCm ? `, ${profile.personal.heightCm} cm` : ''}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Marital Status</span>
                  <p className="font-bold text-slate-800 mt-1 capitalize">
                    {profile.personal?.maritalStatus
                      ? profile.personal.maritalStatus.replace('_', ' ')
                      : 'Not Specified'}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Mother Tongue</span>
                  <p className="font-bold text-slate-800 mt-1">{profile.personal?.motherTongue || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Location</span>
                  <p className="font-bold text-slate-800 mt-1">
                    {[profile.location?.city, profile.location?.state].filter(Boolean).join(', ') || 'Not Specified'}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Diet Habit</span>
                  <p className="font-bold text-slate-800 mt-1 capitalize">
                    {profile.lifestyle?.diet ? profile.lifestyle.diet.replace('_', ' ') : 'Not Specified'}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Citizenship</span>
                  <p className="font-bold text-slate-800 mt-1">{profile.location?.citizenship || 'Not Specified'}</p>
                </div>
              </div>
            </div>

            {/* Religious & Horoscope Details */}
            <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <h3 className="text-lg font-bold text-slate-900 border-b pb-3">Religious & Horoscope Information</h3>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-6 text-sm">
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Religion</span>
                  <p className="font-bold text-slate-800 mt-1">{profile.religious?.religion || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Caste / Subcaste</span>
                  <p className="font-bold text-slate-800 mt-1">
                    {profile.religious?.caste || 'Not Specified'}
                    {profile.religious?.subCaste ? ` (${profile.religious.subCaste})` : ''}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Gotra</span>
                  <p className="font-bold text-slate-800 mt-1">{profile.religious?.gotra || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Rashi / Sun Sign</span>
                  <p className="font-bold text-slate-800 mt-1">{profile.religious?.rashi || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Nakshatra</span>
                  <p className="font-bold text-slate-800 mt-1">{profile.religious?.nakshatra || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Manglik Status</span>
                  <p className="font-bold text-slate-800 mt-1 capitalize">
                    {profile.religious?.manglik
                      ? profile.religious.manglik.replace('_', ' ')
                      : 'Not Specified'}
                  </p>
                </div>
              </div>
            </div>

            {/* Career & Education Details */}
            <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <h3 className="text-lg font-bold text-slate-900 border-b pb-3">Education & Career</h3>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-6 text-sm">
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Highest Education</span>
                  <p className="font-bold text-slate-800 mt-1">{profile.professional?.highestEducation || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Occupation</span>
                  <p className="font-bold text-slate-800 mt-1">{profile.professional?.occupation || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Employed Sector</span>
                  <p className="font-bold text-slate-800 mt-1 capitalize">
                    {profile.professional?.employedIn
                      ? profile.professional.employedIn.replace('_', ' ')
                      : 'Not Specified'}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Annual Income</span>
                  <p className="font-bold text-emerald-700 mt-1">
                    {formatIncomeLakhs(profile.professional?.annualIncome)}
                  </p>
                </div>
              </div>
            </div>

            {/* Family Background & Partner Preferences */}
            <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <h3 className="text-lg font-bold text-slate-900 border-b pb-3">Family Details & Partner Expectations</h3>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-6 text-sm">
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Family Type</span>
                  <p className="font-bold text-slate-800 mt-1 capitalize">{profile.family?.familyType || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Family Values</span>
                  <p className="font-bold text-slate-800 mt-1 capitalize">{profile.family?.familyValues || 'Not Specified'}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Siblings</span>
                  <p className="font-bold text-slate-800 mt-1">
                    {profile.family?.brothersCount != null || profile.family?.sistersCount != null
                      ? `${profile.family?.brothersCount ?? 0} Brother(s), ${profile.family?.sistersCount ?? 0} Sister(s)`
                      : 'Not Specified'}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Preferred Age</span>
                  <p className="font-bold text-slate-800 mt-1">
                    {profile.preferences?.minAge || 21} – {profile.preferences?.maxAge || 35} yrs
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Preferred Height</span>
                  <p className="font-bold text-slate-800 mt-1">
                    {profile.preferences?.minHeightCm || 150} – {profile.preferences?.maxHeightCm || 190} cm
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* SaaS Paywall & Subscription Packages Modal */}
      {showPaywallModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-8 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-6">
              <div className="flex items-center space-x-2">
                <Crown className="w-6 h-6 text-amber-500" />
                <h3 className="text-2xl font-bold text-slate-900">
                  {pendingPaywallOrder ? 'Authorize & Verify Payment' : 'Unlock Verified Contacts'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPendingPaywallOrder(null);
                  setShowPaywallModal(false);
                }}
                className="text-slate-400 hover:text-slate-700 text-2xl font-bold"
              >
                ×
              </button>
            </div>

            {interestError && (
              <div className="mb-5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {interestError}
              </div>
            )}

            {pendingPaywallOrder ? (
              <div className="space-y-5">
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 space-y-2.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Order ID</span>
                    <span className="font-mono font-bold text-slate-800">{pendingPaywallOrder.orderId}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Plan</span>
                    <span className="font-bold text-slate-900">
                      {pendingPaywallOrder.plan?.name} ({pendingPaywallOrder.provider} &bull; {pendingPaywallOrder.mode})
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Contact Credits</span>
                    <span className="font-bold text-emerald-700">
                      +{pendingPaywallOrder.plan?.contactLimit} Unlocks
                    </span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-slate-200 text-sm">
                    <span className="font-bold text-slate-700">Total Payable</span>
                    <span className="font-black text-slate-900">
                      {pendingPaywallOrder.currency} {Number(pendingPaywallOrder.amount || 0).toLocaleString()}
                    </span>
                  </div>
                </div>

                <div className="flex space-x-3">
                  <button
                    type="button"
                    onClick={() => setPendingPaywallOrder(null)}
                    className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs"
                  >
                    Back to Plans
                  </button>
                  <button
                    type="button"
                    disabled={verifyingPaywallOrder}
                    onClick={handleConfirmPaywallSandbox}
                    className="flex-1 py-2.5 rounded-xl text-white font-bold text-xs shadow hover:opacity-90 disabled:opacity-50"
                    style={{ backgroundColor: primaryColor }}
                  >
                    {verifyingPaywallOrder ? 'Verifying Payment...' : 'Confirm & Verify Payment'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-slate-600 text-sm mb-8">
                  Choose a membership plan for <strong className="text-slate-900">{tenant?.name}</strong> to view direct phone numbers, initiate instant chats, and send unlimited connection requests.
                </p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {plans.map((plan) => (
                    <div
                      key={plan.planType}
                      className={`p-5 rounded-2xl transition flex flex-col justify-between relative ${
                        plan.isPopular
                          ? 'border-2 shadow-lg bg-white'
                          : 'border border-slate-200 hover:border-slate-400 bg-slate-50'
                      }`}
                      style={plan.isPopular ? { borderColor: primaryColor } : undefined}
                    >
                      {plan.isPopular && (
                        <div
                          className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-0.5 rounded-full text-white text-[10px] font-bold uppercase tracking-wider shadow"
                          style={{ backgroundColor: primaryColor }}
                        >
                          Most Popular
                        </div>
                      )}
                      <div>
                        <h4 className="font-bold text-slate-900">{plan.name}</h4>
                        <div className="mt-2 text-2xl font-extrabold text-slate-900">
                          {currencySymbol} {Number(plan.price).toLocaleString()}
                        </div>
                        <p className="text-xs text-slate-500">
                          Validity: {plan.durationDays} Days • {plan.contactLimit} Contacts
                        </p>
                        <ul className="mt-4 space-y-2 text-xs text-slate-600">
                          {(plan.features || []).map((feat, idx) => (
                            <li key={idx} className="flex items-center space-x-1.5">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              <span>{feat}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <button
                        type="button"
                        disabled={checkoutLoadingPlan === plan.planType}
                        onClick={() => handleCheckoutPlan(plan.planType)}
                        className={`mt-6 w-full py-2.5 rounded-xl text-white font-bold text-xs shadow hover:opacity-90 transition disabled:opacity-50 ${
                          plan.isPopular ? '' : 'bg-slate-800'
                        }`}
                        style={plan.isPopular ? { backgroundColor: primaryColor } : undefined}
                      >
                        {checkoutLoadingPlan === plan.planType ? 'Creating Order...' : `Choose ${plan.name}`}
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}

            <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs">
              <span className="text-slate-500">Prefer Razorpay/Stripe gateway or want past invoices?</span>
              <Link
                href={`/tenant/${subdomain}/plans`}
                className="font-bold hover:underline"
                style={{ color: primaryColor }}
              >
                Open Plans &amp; Receipts &rarr;
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Safety Report Modal */}
      {showReportModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-7 shadow-2xl">
            <div className="flex justify-between items-center mb-4">
              <div className="flex items-center space-x-2">
                <Flag className="w-5 h-5 text-rose-600" />
                <h3 className="text-lg font-bold text-slate-900">Report Profile</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowReportModal(false)}
                className="text-slate-400 hover:text-slate-700 text-2xl font-bold"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleReportSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Reason</label>
                <select
                  value={reportForm.reason}
                  onChange={(e) => setReportForm({ ...reportForm, reason: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white"
                >
                  <option value="fake_profile">Fake or Misleading Profile</option>
                  <option value="inappropriate_content">Inappropriate Content / Photos</option>
                  <option value="harassment">Harassment or Unwanted Behavior</option>
                  <option value="scam">Financial Solicitation / Scam</option>
                  <option value="other">Other Policy Violation</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Details</label>
                <textarea
                  rows={3}
                  placeholder="Describe the issue for the agency moderator..."
                  value={reportForm.details}
                  onChange={(e) => setReportForm({ ...reportForm, details: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-slate-50"
                />
              </div>

              <div className="flex space-x-3">
                <button
                  type="button"
                  onClick={() => setShowReportModal(false)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reportSubmitting}
                  className="flex-1 py-2.5 rounded-xl bg-rose-600 text-white font-bold text-sm hover:bg-rose-700 disabled:opacity-50"
                >
                  {reportSubmitting ? 'Submitting...' : 'Submit Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
