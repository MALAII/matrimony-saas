'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { 
  Users, 
  ShieldCheck, 
  Palette, 
  TrendingUp, 
  CheckCircle2, 
  Search, 
  ExternalLink,
  Crown,
  Save,
  Lock,
  LogOut,
  CreditCard,
  FileText,
  Check,
  X,
  Flag,
  AlertTriangle
} from 'lucide-react';
import PortalUnavailable from '../../../../components/PortalUnavailable';
import MediaImage from '../../../../components/MediaImage';
import { apiRequest, clearAuthSession, getAuthSession, openProtectedMedia, setAuthSession } from '../../../../lib/api';

export default function TenantAdminDashboard({ params }) {
  const { subdomain } = params;
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'members' | 'reports' | 'plans' | 'branding'
  const [publicTenant, setPublicTenant] = useState(null);
  const [stats, setStats] = useState(null);
  const [members, setMembers] = useState([]);
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [loginForm, setLoginForm] = useState({ loginIdentifier: '', password: '' });
  const [loginSubmitting, setLoginSubmitting] = useState(false);
  const [actionMsg, setActionMsg] = useState(null);
  const [portalUnavailable, setPortalUnavailable] = useState(null);
  const [expiredRenewalMode, setExpiredRenewalMode] = useState(false);
  const [adminResetToken, setAdminResetToken] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetSuccessMsg, setResetSuccessMsg] = useState(null);

  // Branding Customizer State
  const [brandingForm, setBrandingForm] = useState({
    primaryColor: '#E11D48',
    secondaryColor: '#4F46E5',
    tagline: '',
    contactEmail: '',
    contactPhone: '',
    customDomain: ''
  });
  const [savingBranding, setSavingBranding] = useState(false);

  // B2C Membership Plans & Gateway State
  const [plansForm, setPlansForm] = useState([]);
  const [gatewayForm, setGatewayForm] = useState({
    provider: 'none',
    accountId: '',
    currency: 'INR'
  });
  const [savingPlans, setSavingPlans] = useState(false);

  // B2B Agency SaaS Subscription State
  const [saasInfo, setSaasInfo] = useState({ subscription: null, subscriptionState: null, memberUsage: null, isActive: true, plans: [], invoices: [] });
  const [saasCycle, setSaasCycle] = useState('monthly');
  const [saasProvider, setSaasProvider] = useState('stripe');
  const [creatingSaasOrder, setCreatingSaasOrder] = useState(null);
  const [pendingSaasOrder, setPendingSaasOrder] = useState(null);
  const [confirmingSaasOrder, setConfirmingSaasOrder] = useState(false);

  // Member search & filter
  const [memberSearch, setMemberSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [kycFilter, setKycFilter] = useState('');

  // Fetch Stats and Members (with JWT verification)
  const loadAdminData = useCallback(async () => {
    setLoading(true);
    let portalExpiredOnly = false;
    try {
      try {
        const configRes = await apiRequest(`/api/tenants/config/${subdomain}`);
        if (configRes?.tenant) {
          setPublicTenant(configRes.tenant);
        }
        setPortalUnavailable(null);
        setExpiredRenewalMode(false);
      } catch (cfgErr) {
        if (cfgErr.code === 'SUBSCRIPTION_EXPIRED') {
          portalExpiredOnly = true;
          setPortalUnavailable(cfgErr);
          setExpiredRenewalMode(true);
        } else if (
          cfgErr.status === 404 ||
          ['TENANT_SUSPENDED', 'SUBSCRIPTION_CANCELED'].includes(cfgErr.code)
        ) {
          setPortalUnavailable(cfgErr);
          setExpiredRenewalMode(false);
          setAuthRequired(false);
          return;
        }
      }

      const { token } = getAuthSession(subdomain);
      if (!token) {
        setAuthRequired(true);
        return;
      }

      if (portalExpiredOnly) {
        const saasData = await apiRequest('/api/tenants/admin/subscription', { subdomain, token });
        setAuthRequired(false);
        setAuthError(null);
        if (saasData?.success) {
          setSaasInfo({
            subscription: saasData.subscription,
            subscriptionState: saasData.subscriptionState || null,
            memberUsage: saasData.memberUsage || null,
            isActive: saasData.isActive !== false,
            plans: saasData.plans || [],
            invoices: saasData.invoices || []
          });
          setActiveTab('saas');
        }
        return;
      }

      const [statsData, membersData, reportsData, saasData] = await Promise.all([
        apiRequest('/api/tenants/admin/stats', { subdomain, token }),
        apiRequest('/api/tenants/admin/members', { subdomain, token }),
        apiRequest('/api/tenants/admin/reports', { subdomain, token }),
        apiRequest('/api/tenants/admin/subscription', { subdomain, token })
      ]);

      setAuthRequired(false);
      setAuthError(null);

      if (saasData?.success) {
        setSaasInfo({
          subscription: saasData.subscription,
          subscriptionState: saasData.subscriptionState || null,
          memberUsage: saasData.memberUsage || null,
          isActive: saasData.isActive !== false,
          plans: saasData.plans || [],
          invoices: saasData.invoices || []
        });
      }

      if (statsData.success) {
        setStats(statsData.stats);
        if (statsData.stats.tenant?.branding) {
          setBrandingForm({
            primaryColor: statsData.stats.tenant.branding.colors?.primary || '#E11D48',
            secondaryColor: statsData.stats.tenant.branding.colors?.secondary || '#4F46E5',
            tagline: statsData.stats.tenant.branding.tagline || '',
            contactEmail: statsData.stats.tenant.contact?.email || '',
            contactPhone: statsData.stats.tenant.contact?.phone || '',
            customDomain: statsData.stats.tenant.customDomain || ''
          });
        }
        if (statsData.stats.tenant?.membershipPlans) {
          setPlansForm(
            statsData.stats.tenant.membershipPlans.map((p) => ({
              ...p,
              featuresText: (p.features || []).join('\n')
            }))
          );
        }
        setGatewayForm({
          provider: statsData.stats.tenant?.config?.paymentGateway?.provider || 'none',
          accountId: statsData.stats.tenant?.config?.paymentGateway?.accountId || '',
          currency: statsData.stats.tenant?.config?.currency || 'INR'
        });
      }

      if (membersData.success) {
        setMembers(membersData.members);
      }

      if (reportsData.success) {
        setReports(reportsData.reports || []);
      }
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setAuthRequired(true);
        setAuthError(err.message);
      } else {
        console.error('Error fetching admin data:', err);
      }
    } finally {
      setLoading(false);
    }
  }, [subdomain]);

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const urlParams = new URLSearchParams(window.location.search);
    const saasPay = urlParams.get('saas_payment');
    const sessionId = urlParams.get('session_id');
    const { token } = getAuthSession(subdomain);

    if (saasPay === 'success' && sessionId && token) {
      (async () => {
        try {
          const data = await apiRequest('/api/tenants/admin/subscription/verify-payment', {
            subdomain,
            token,
            method: 'POST',
            body: { orderId: sessionId }
          });
          setActionMsg(data.message);
          setActiveTab('saas');
          window.history.replaceState({}, '', window.location.pathname);
          await loadAdminData();
        } catch (err) {
          setActionMsg(err.message);
        }
      })();
    } else if (saasPay === 'canceled') {
      setActionMsg('SaaS subscription checkout was canceled.');
      window.history.replaceState({}, '', window.location.pathname);
    }

    const tokenParam = urlParams.get('resetToken');
    if (tokenParam && tokenParam.trim().length >= 32) {
      setAdminResetToken(tokenParam.trim());
    }
  }, [subdomain, loadAdminData]);

  const handleCompleteAdminReset = async (e) => {
    e.preventDefault();
    setResetSubmitting(true);
    setAuthError(null);
    setResetSuccessMsg(null);
    try {
      const data = await apiRequest('/api/tenants/admin/complete-password-reset', {
        subdomain,
        method: 'POST',
        body: { token: adminResetToken, newPassword: resetNewPassword }
      });
      setResetSuccessMsg(data.message || 'Password updated. Please sign in below.');
      setAdminResetToken('');
      setResetNewPassword('');
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', window.location.pathname);
      }
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleAdminLogin = async (e) => {
    e.preventDefault();
    setLoginSubmitting(true);
    setAuthError(null);

    try {
      const loginEndpoint = expiredRenewalMode
        ? '/api/tenants/admin/subscription/renew-auth'
        : '/api/auth/login';
      const data = await apiRequest(loginEndpoint, {
        subdomain,
        method: 'POST',
        body: loginForm
      });

      if (data.user?.role !== 'tenant_admin') {
        throw new Error('This account is a member account. Please sign in with your Agency Admin credentials.');
      }

      setAuthSession(subdomain, data.token, data.user);
      setAuthRequired(false);
      await loadAdminData();
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setLoginSubmitting(false);
    }
  };

  const handleAdminLogout = () => {
    clearAuthSession(subdomain);
    setStats(null);
    setMembers([]);
    setReports([]);
    setAuthRequired(true);
  };

  // Handle Member Status Toggle
  const handleToggleStatus = async (memberId, currentStatus) => {
    try {
      const newStatus = currentStatus === 'active' ? 'suspended' : 'active';
      await apiRequest(`/api/tenants/admin/members/${memberId}/status`, {
        subdomain,
        method: 'PUT',
        body: { status: newStatus }
      });
      setActionMsg(`Member status updated to ${newStatus}`);
      loadAdminData();
      setTimeout(() => setActionMsg(null), 3000);
    } catch (err) {
      setActionMsg(err.message);
    }
  };

  // Handle Verification Badge Toggle
  const handleToggleVerification = async (memberId, currentBadge) => {
    try {
      await apiRequest(`/api/tenants/admin/members/${memberId}/status`, {
        subdomain,
        method: 'PUT',
        body: { verificationBadge: !currentBadge }
      });
      setActionMsg('ID Verification badge updated!');
      loadAdminData();
      setTimeout(() => setActionMsg(null), 3000);
    } catch (err) {
      setActionMsg(err.message);
    }
  };

  // Handle KYC Review (Approve / Reject)
  const handleReviewKyc = async (memberId, kycStatus) => {
    try {
      await apiRequest(`/api/tenants/admin/members/${memberId}/status`, {
        subdomain,
        method: 'PUT',
        body: { kycStatus }
      });
      setActionMsg(`Member KYC ${kycStatus} successfully.`);
      loadAdminData();
      setTimeout(() => setActionMsg(null), 3500);
    } catch (err) {
      setActionMsg(err.message);
    }
  };

  // Handle Safety Report Resolution
  const handleResolveReport = async (reportId, status, suspendUser = false) => {
    try {
      const data = await apiRequest(`/api/tenants/admin/reports/${reportId}`, {
        subdomain,
        method: 'PUT',
        body: {
          status,
          suspendUser,
          adminNote: suspendUser
            ? 'Resolved by agency admin with member suspension'
            : `Marked ${status} by agency admin`
        }
      });
      setActionMsg(data.message || `Report ${status} successfully.`);
      loadAdminData();
      setTimeout(() => setActionMsg(null), 4000);
    } catch (err) {
      setActionMsg(err.message);
    }
  };

  // Handle B2C Plans Save
  const handleSavePlans = async (e) => {
    e.preventDefault();
    setSavingPlans(true);
    try {
      const payload = plansForm.map((p) => ({
        planType: p.planType,
        name: p.name,
        price: Number(p.price) || 0,
        durationDays: Number(p.durationDays) || 30,
        contactLimit: Number(p.contactLimit) || 10,
        isPopular: Boolean(p.isPopular),
        features: String(p.featuresText || '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
      }));

      await Promise.all([
        apiRequest('/api/tenants/plans', {
          subdomain,
          method: 'PUT',
          body: { membershipPlans: payload }
        }),
        apiRequest('/api/tenants/branding', {
          subdomain,
          method: 'PUT',
          body: {
            config: {
              currency: gatewayForm.currency || 'INR',
              paymentGateway: {
                provider: gatewayForm.provider || 'none',
                accountId: gatewayForm.accountId || ''
              }
            }
          }
        })
      ]);
      setActionMsg('B2C membership pricing & gateway configuration updated live!');
      loadAdminData();
      setTimeout(() => setActionMsg(null), 4000);
    } catch (err) {
      setActionMsg(err.message);
    } finally {
      setSavingPlans(false);
    }
  };

  // Handle Branding Save
  const handleSaveBranding = async (e) => {
    e.preventDefault();
    setSavingBranding(true);
    try {
      await apiRequest('/api/tenants/branding', {
        subdomain,
        method: 'PUT',
        body: {
          customDomain: brandingForm.customDomain,
          branding: {
            colors: {
              primary: brandingForm.primaryColor,
              secondary: brandingForm.secondaryColor
            },
            tagline: brandingForm.tagline
          },
          contact: {
            email: brandingForm.contactEmail,
            phone: brandingForm.contactPhone
          }
        }
      });
      setActionMsg('Branding & theme updated live! Changes will reflect across your portal.');
      loadAdminData();
      setTimeout(() => setActionMsg(null), 4000);
    } catch (err) {
      setActionMsg(err.message);
    } finally {
      setSavingBranding(false);
    }
  };

  // Handle Agency B2B SaaS Subscription Upgrade
  const handleStartSaasUpgrade = async (plan) => {
    setCreatingSaasOrder(plan);
    try {
      const data = await apiRequest('/api/tenants/admin/subscription/create-order', {
        subdomain,
        method: 'POST',
        body: { plan, billingCycle: saasCycle, provider: saasProvider }
      });
      const order = data.order;
      if (order?.mode === 'live' && order?.checkoutUrl) {
        window.location.href = order.checkoutUrl;
        return;
      }
      setPendingSaasOrder(order);
    } catch (err) {
      setActionMsg(err.message);
    } finally {
      setCreatingSaasOrder(null);
    }
  };

  const handleConfirmSaasSandbox = async () => {
    if (!pendingSaasOrder) return;
    setConfirmingSaasOrder(true);
    try {
      const paymentId = `pay_saas_${Date.now().toString(36)}`;
      const data = await apiRequest('/api/tenants/admin/subscription/verify-payment', {
        subdomain,
        method: 'POST',
        body: {
          orderId: pendingSaasOrder.orderId,
          paymentId,
          sandboxConfirmToken: pendingSaasOrder.sandboxConfirmToken
        }
      });
      setPendingSaasOrder(null);
      setActionMsg(data.message);
      await loadAdminData();
      setTimeout(() => setActionMsg(null), 5000);
    } catch (err) {
      setActionMsg(err.message);
    } finally {
      setConfirmingSaasOrder(false);
    }
  };

  // Color preset options
  const colorPresets = [
    { name: 'Royal Crimson', primary: '#E11D48', secondary: '#4F46E5' },
    { name: 'Imperial Violet', primary: '#7C3AED', secondary: '#EC4899' },
    { name: 'Sapphire Blue', primary: '#2563EB', secondary: '#06B6D4' },
    { name: 'Emerald Heritage', primary: '#059669', secondary: '#10B981' },
    { name: 'Golden Amber', primary: '#D97706', secondary: '#F59E0B' },
    { name: 'Velvet Rose', primary: '#BE123C', secondary: '#831843' }
  ];

  const primaryColor = brandingForm.primaryColor || publicTenant?.branding?.colors?.primary || '#E11D48';

  const filteredMembers = members.filter((m) => {
    const matchesSearch = memberSearch === '' || 
      `${m.personal?.firstName} ${m.personal?.lastName}`.toLowerCase().includes(memberSearch.toLowerCase()) ||
      m.email?.toLowerCase().includes(memberSearch.toLowerCase()) ||
      m.phone?.includes(memberSearch);
    const matchesStatus = statusFilter === '' || m.status === statusFilter;
    const matchesKyc = kycFilter === '' || (m.verification?.kycStatus || 'not_submitted') === kycFilter;
    return matchesSearch && matchesStatus && matchesKyc;
  });

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="w-12 h-12 border-4 border-slate-800 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (portalUnavailable && !expiredRenewalMode) {
    return <PortalUnavailable subdomain={subdomain} error={portalUnavailable} />;
  }

  if (authRequired) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 shadow-xl p-8">
          <div className="text-center mb-6">
            <div
              className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center text-white mb-4 shadow"
              style={{ backgroundColor: primaryColor }}
            >
              <Lock className="w-7 h-7" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900">
              {expiredRenewalMode ? 'Admin Billing Sign In' : 'Agency Admin Sign In'}
            </h1>
            <p className="text-xs text-slate-500 font-mono mt-1">
              {publicTenant?.name || portalUnavailable?.data?.portalName || subdomain} ({subdomain}.matrimonysaas.com)
            </p>
          </div>

          {expiredRenewalMode && (
            <div className="mb-4 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
              <div className="font-bold flex items-center space-x-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Agency SaaS Subscription Expired</span>
              </div>
              <p className="text-amber-800">
                Sign in with your Agency Administrator credentials to renew your subscription plan and restore immediate portal access.
              </p>
            </div>
          )}

          {authError && (
            <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {authError}
            </div>
          )}

          {resetSuccessMsg && (
            <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium">
              {resetSuccessMsg}
            </div>
          )}

          {adminResetToken ? (
            <form onSubmit={handleCompleteAdminReset} className="space-y-4">
              <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs">
                Set a new administrator password for <strong>{subdomain}</strong> using the reset link initiated by Platform Super Admin.
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">New Admin Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  placeholder="At least 6 characters"
                  value={resetNewPassword}
                  onChange={(e) => setResetNewPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>
              <button
                type="submit"
                disabled={resetSubmitting}
                className="w-full py-3 rounded-xl bg-indigo-600 text-white font-bold text-sm hover:bg-indigo-700 transition disabled:opacity-50"
              >
                {resetSubmitting ? 'Updating Password...' : 'Save New Admin Password'}
              </button>
              <button
                type="button"
                onClick={() => setAdminResetToken('')}
                className="w-full py-2 text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                Back to Admin Sign In
              </button>
            </form>
          ) : (
            <form onSubmit={handleAdminLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Admin Email or Phone</label>
              <input
                type="text"
                required
                placeholder={`admin@${subdomain}.com`}
                value={loginForm.loginIdentifier}
                onChange={(e) => setLoginForm({ ...loginForm, loginIdentifier: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Password</label>
              <input
                type="password"
                required
                placeholder="••••••••"
                value={loginForm.password}
                onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={loginSubmitting}
              className="w-full py-3 rounded-xl bg-slate-900 text-white font-bold text-sm hover:bg-slate-800 transition disabled:opacity-50"
            >
              {loginSubmitting ? 'Verifying...' : 'Access Agency Backoffice'}
            </button>
            </form>
          )}

          <div className="mt-6 text-center">
            <Link
              href={`/tenant/${subdomain}`}
              className="text-xs font-semibold text-slate-500 hover:text-slate-900"
            >
              ← Return to Public Portal
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-800">
      {/* Top Navbar */}
      <header className="bg-slate-900 text-white sticky top-0 z-40 shadow-lg">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div 
              className="w-9 h-9 rounded-xl flex items-center justify-center text-white font-bold text-lg shadow"
              style={{ backgroundColor: primaryColor }}
            >
              {stats?.tenant?.name?.[0] || 'A'}
            </div>
            <div>
              <span className="font-bold text-lg tracking-tight">
                {stats?.tenant?.name || portalUnavailable?.data?.portalName || subdomain}
              </span>
              <span className="block text-xs text-slate-400 font-mono">
                {expiredRenewalMode ? 'Billing Renewal Mode' : 'Agency Admin Backoffice'}
              </span>
            </div>
          </div>

          <div className="flex items-center space-x-3">
            {!expiredRenewalMode && (
              <Link
                href={`/tenant/${subdomain}`}
                target="_blank"
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold flex items-center space-x-1.5 transition text-slate-200"
              >
                <span>View Live Portal</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </Link>
            )}
            <button
              type="button"
              onClick={handleAdminLogout}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-rose-600 text-xs font-semibold flex items-center space-x-1 transition text-slate-200"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <div className="max-w-7xl mx-auto px-6 py-8">
        {/* Toast Alert */}
        {actionMsg && (
          <div className="mb-6 p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-sm flex items-center space-x-2 animate-fade-in">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span className="font-medium">{actionMsg}</span>
          </div>
        )}

        {/* Expired Subscription Lock Banner */}
        {expiredRenewalMode && (
          <div className="mb-6 p-5 rounded-3xl bg-amber-50 border border-amber-300 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start space-x-3">
              <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h2 className="font-extrabold text-base">Agency Subscription Expired</h2>
                <p className="text-xs text-amber-900 mt-1">
                  Your portal and member management tools are temporarily locked because your subscription ended{' '}
                  {saasInfo.subscriptionState?.expiresAt
                    ? `on ${new Date(saasInfo.subscriptionState.expiresAt).toLocaleDateString()}`
                    : 'recently'}
                  . All member data is preserved safely — select a plan below to renew immediately.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Grace Period Warning Banner */}
        {!expiredRenewalMode && (saasInfo.subscriptionState?.inGracePeriod || stats?.subscriptionState?.inGracePeriod) && (
          <div className="mb-6 p-4 rounded-2xl bg-orange-50 border border-orange-300 text-orange-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start space-x-2.5 text-xs">
              <AlertTriangle className="w-5 h-5 text-orange-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-extrabold">Subscription Grace Period Active: </span>
                <span>
                  Your agency plan expired{' '}
                  {(saasInfo.subscriptionState?.expiresAt || stats?.subscriptionState?.expiresAt) &&
                    `on ${new Date(saasInfo.subscriptionState?.expiresAt || stats?.subscriptionState?.expiresAt).toLocaleDateString()}`}
                  . Grace access ends{' '}
                  {(saasInfo.subscriptionState?.graceEndsAt || stats?.subscriptionState?.graceEndsAt) &&
                    `on ${new Date(saasInfo.subscriptionState?.graceEndsAt || stats?.subscriptionState?.graceEndsAt).toLocaleDateString()}`}
                  . New member registrations and B2C plan purchases are paused until renewed.
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('saas')}
              className="px-4 py-2 rounded-xl bg-orange-600 text-white text-xs font-bold hover:bg-orange-700 shrink-0"
            >
              Renew Subscription
            </button>
          </div>
        )}

        {/* Quota Reached / Over Limit Warning Banner */}
        {!expiredRenewalMode && (stats?.isOverQuota || stats?.isQuotaReached) && (
          <div className="mb-6 p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start space-x-2.5 text-xs">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-extrabold">
                  {stats.isOverQuota ? 'Member Quota Exceeded: ' : 'Member Quota Reached: '}
                </span>
                <span>
                  {stats.totalMembers} / {stats.maxMembers} seats used ({stats.saasPlan || 'trial'} plan limit).{' '}
                  {stats.isOverQuota
                    ? `All existing ${stats.totalMembers} members are preserved, but new member registrations are blocked until count drops below ${stats.maxMembers} or you upgrade.`
                    : 'New member registrations are blocked until slots open or you upgrade your SaaS plan.'}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('saas')}
              className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 shrink-0"
            >
              Upgrade SaaS Plan
            </button>
          </div>
        )}

        {/* Tab Navigation */}
        {!expiredRenewalMode && (
          <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-4 mb-8">
          <button
            onClick={() => setActiveTab('overview')}
            className={`px-5 py-2.5 rounded-xl font-bold text-sm flex items-center space-x-2 transition ${
              activeTab === 'overview'
                ? 'bg-slate-900 text-white shadow-md'
                : 'bg-white text-slate-600 hover:bg-slate-200'
            }`}
          >
            <TrendingUp className="w-4 h-4" />
            <span>Overview & Revenue</span>
          </button>

          <button
            onClick={() => setActiveTab('members')}
            className={`px-5 py-2.5 rounded-xl font-bold text-sm flex items-center space-x-2 transition ${
              activeTab === 'members'
                ? 'bg-slate-900 text-white shadow-md'
                : 'bg-white text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Members & KYC</span>
            <span className="ml-1 text-xs px-2 py-0.5 rounded-full bg-slate-700 text-white">
              {members.length}
            </span>
            {(stats?.pendingKycCount || 0) > 0 && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-amber-500 text-white font-bold">
                {stats.pendingKycCount} KYC
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('reports')}
            className={`px-5 py-2.5 rounded-xl font-bold text-sm flex items-center space-x-2 transition ${
              activeTab === 'reports'
                ? 'bg-slate-900 text-white shadow-md'
                : 'bg-white text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Flag className="w-4 h-4" />
            <span>Safety Reports</span>
            {(stats?.openReportsCount || 0) > 0 && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-rose-600 text-white font-bold">
                {stats.openReportsCount} Open
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('plans')}
            className={`px-5 py-2.5 rounded-xl font-bold text-sm flex items-center space-x-2 transition ${
              activeTab === 'plans'
                ? 'bg-slate-900 text-white shadow-md'
                : 'bg-white text-slate-600 hover:bg-slate-200'
            }`}
          >
            <CreditCard className="w-4 h-4" />
            <span>B2C Plans & Pricing</span>
          </button>

          <button
            onClick={() => setActiveTab('branding')}
            className={`px-5 py-2.5 rounded-xl font-bold text-sm flex items-center space-x-2 transition ${
              activeTab === 'branding'
                ? 'bg-slate-900 text-white shadow-md'
                : 'bg-white text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Palette className="w-4 h-4" />
            <span>Live Theme Customizer</span>
          </button>

          <button
            onClick={() => setActiveTab('saas')}
            className={`px-5 py-2.5 rounded-xl font-bold text-sm flex items-center space-x-2 transition ${
              activeTab === 'saas'
                ? 'bg-slate-900 text-white shadow-md'
                : 'bg-white text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Crown className="w-4 h-4 text-amber-500" />
            <span>SaaS Subscription</span>
          </button>
          </div>
        )}

        {/* TAB 1: OVERVIEW & METRICS */}
        {activeTab === 'overview' && (
          <div className="space-y-8">
            {/* Top Metrics Cards */}
            <div className="grid grid-cols-1 md:grid-cols-5 gap-5">
              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Total Members</span>
                  {(stats?.isOverQuota || stats?.isQuotaReached) && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-extrabold uppercase">
                      {stats.isOverQuota ? 'Over Limit' : 'Quota Full'}
                    </span>
                  )}
                </div>
                <div className="text-3xl font-black text-slate-900 mt-2">{stats?.totalMembers || 0}</div>
                <div className="mt-3 text-xs text-slate-500 flex items-center justify-between gap-1">
                  <span>Capacity: {stats?.totalMembers ?? 0} / {stats?.maxMembers || 500}</span>
                  <span className="uppercase font-semibold text-[10px] text-slate-400">{stats?.saasPlan || 'trial'}</span>
                </div>
                <div className="w-full bg-slate-100 rounded-full h-1.5 mt-2 overflow-hidden">
                  <div 
                    className="h-full rounded-full" 
                    style={{ 
                      width: `${stats?.quotaUsagePct ?? Math.min(100, ((stats?.totalMembers || 0) / (stats?.maxMembers || 500)) * 100)}%`,
                      backgroundColor: (stats?.isOverQuota || stats?.isQuotaReached) ? '#E11D48' : primaryColor
                    }}
                  ></div>
                </div>
              </div>

              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Brides (F)</span>
                <div className="text-3xl font-black text-rose-600 mt-2">{stats?.bridesCount || 0}</div>
                <p className="mt-3 text-xs text-slate-500">Registered bride profiles</p>
              </div>

              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Grooms (M)</span>
                <div className="text-3xl font-black text-indigo-600 mt-2">{stats?.groomsCount || 0}</div>
                <p className="mt-3 text-xs text-slate-500">Registered groom profiles</p>
              </div>

              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Verified / KYC</span>
                <div className="text-3xl font-black text-emerald-600 mt-2">{stats?.verifiedCount || 0}</div>
                <p className="mt-3 text-xs text-amber-600 font-semibold">
                  {stats?.pendingKycCount || 0} pending KYC review
                </p>
              </div>

              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">B2C Revenue</span>
                <div className="text-3xl font-black text-slate-900 mt-2">
                  ₹ {(stats?.b2cRevenue || 0).toLocaleString()}
                </div>
                <p className="mt-3 text-xs text-slate-500">{stats?.b2cOrdersCount || 0} membership orders</p>
              </div>
            </div>

            {/* Recent B2C Payments */}
            {stats?.recentPayments?.length > 0 && (
              <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-6 border-b border-slate-100">
                  <h3 className="font-bold text-slate-900">Recent Member Membership Purchases</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs text-slate-600">
                    <thead className="bg-slate-50 text-slate-400 uppercase font-bold border-b border-slate-200">
                      <tr>
                        <th className="px-6 py-3">Member</th>
                        <th className="px-6 py-3">Plan</th>
                        <th className="px-6 py-3">Credits</th>
                        <th className="px-6 py-3">Amount</th>
                        <th className="px-6 py-3">Reference</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {stats.recentPayments.map((pay) => (
                        <tr key={pay._id}>
                          <td className="px-6 py-3 font-semibold text-slate-900">
                            {pay.userId?.personal?.firstName} {pay.userId?.personal?.lastName} ({pay.userId?.email})
                          </td>
                          <td className="px-6 py-3 uppercase font-bold">{pay.planName}</td>
                          <td className="px-6 py-3">+{pay.contactCreditsAdded} contacts</td>
                          <td className="px-6 py-3 font-bold text-emerald-700">₹ {pay.amount.toLocaleString()}</td>
                          <td className="px-6 py-3 font-mono text-slate-400">{pay.transactionRef}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* SaaS Subscription Info Box */}
            <div className="bg-gradient-to-r from-slate-900 to-slate-800 text-white rounded-3xl p-8 shadow-xl flex flex-col md:flex-row items-center justify-between">
              <div className="space-y-2">
                <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-white/10 text-white text-xs font-semibold">
                  <Crown className="w-3.5 h-3.5 text-amber-400" />
                  <span className="uppercase">Plan: {stats?.saasPlan}</span>
                </div>
                <h3 className="text-2xl font-bold">Your Matrimony SaaS License is Active</h3>
                <p className="text-sm text-slate-400 max-w-xl">
                  You are powered by the MatrimonyCloud multi-tenant engine. You have full access to white-label custom subdomains, unlimited searches, and automated member billing.
                </p>
              </div>

              <div className="mt-6 md:mt-0 flex flex-col items-end space-y-2">
                <div className="text-xs text-slate-400">Subdomain:</div>
                <code className="px-3 py-1.5 rounded-lg bg-black/40 text-rose-400 font-mono text-sm">
                  {subdomain}.matrimonysaas.com
                </code>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: MEMBER MODERATION */}
        {activeTab === 'members' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            {/* Table Header Filter Bar */}
            <div className="p-6 border-b border-slate-200 flex flex-col md:flex-row items-center justify-between gap-4">
              <div className="relative w-full md:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3.5" />
                <input
                  type="text"
                  placeholder="Search by name, email, phone..."
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900 bg-slate-50"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
                <span
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                    stats?.isOverQuota || stats?.isQuotaReached
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {stats?.totalMembers ?? filteredMembers.length} / {stats?.maxMembers || 500} Seats Used
                </span>
                <select
                  value={kycFilter}
                  onChange={(e) => setKycFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white focus:outline-none"
                >
                  <option value="">All KYC Statuses</option>
                  <option value="pending">Pending KYC Review</option>
                  <option value="approved">KYC Approved</option>
                  <option value="rejected">KYC Rejected</option>
                  <option value="not_submitted">KYC Not Submitted</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white focus:outline-none"
                >
                  <option value="">All Account Statuses</option>
                  <option value="active">Active Only</option>
                  <option value="suspended">Suspended Only</option>
                </select>
              </div>
            </div>

            {/* Members Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-slate-600">
                <thead className="bg-slate-50 text-xs text-slate-400 uppercase font-bold tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-6 py-4">Member</th>
                    <th className="px-6 py-4">Contact</th>
                    <th className="px-6 py-4">Gender</th>
                    <th className="px-6 py-4">Plan Tier</th>
                    <th className="px-6 py-4">KYC Document Review</th>
                    <th className="px-6 py-4">Status</th>
                    <th className="px-6 py-4 text-right">Moderation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMembers.map((m) => (
                    <tr key={m._id} className="hover:bg-slate-50 transition">
                      {/* Name & Photo */}
                      <td className="px-6 py-4">
                        <div className="flex items-center space-x-3">
                          <MediaImage
                            subdomain={subdomain}
                            src={m.photos?.[0]?.url}
                            alt=""
                            className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0"
                          />
                          <div>
                            <span className="font-bold text-slate-900 block">
                              {m.personal?.firstName} {m.personal?.lastName}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleToggleVerification(m._id, m.verification?.verificationBadge)}
                              className={`text-[11px] font-semibold inline-flex items-center space-x-1 ${
                                m.verification?.verificationBadge ? 'text-emerald-600' : 'text-slate-400 hover:text-slate-700'
                              }`}
                            >
                              <ShieldCheck className="w-3 h-3" />
                              <span>{m.verification?.verificationBadge ? 'Verified Badge ✓' : 'Grant Badge'}</span>
                            </button>
                          </div>
                        </div>
                      </td>

                      {/* Contact */}
                      <td className="px-6 py-4 font-mono text-xs">
                        <p>{m.email}</p>
                        <p className="text-slate-400">{m.phone}</p>
                      </td>

                      {/* Gender */}
                      <td className="px-6 py-4 capitalize text-xs font-semibold">
                        {m.personal?.gender === 'female' ? (
                          <span className="text-rose-600">Bride (F)</span>
                        ) : m.personal?.gender === 'male' ? (
                          <span className="text-indigo-600">Groom (M)</span>
                        ) : (
                          <span>Other</span>
                        )}
                      </td>

                      {/* Membership Tier */}
                      <td className="px-6 py-4">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-bold uppercase tracking-wider ${
                          m.membership?.planType === 'platinum' 
                            ? 'bg-purple-100 text-purple-700'
                            : m.membership?.planType === 'gold'
                            ? 'bg-amber-100 text-amber-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}>
                          {m.membership?.planType || 'Free'}
                        </span>
                        <span className="block text-[11px] text-slate-400 mt-1">
                          {m.membership?.contactsRemaining || 0} credits
                        </span>
                      </td>

                      {/* KYC Review */}
                      <td className="px-6 py-4 text-xs">
                        <div className="space-y-1.5">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              m.verification?.kycStatus === 'approved'
                                ? 'bg-emerald-100 text-emerald-800'
                                : m.verification?.kycStatus === 'pending'
                                ? 'bg-amber-100 text-amber-800'
                                : m.verification?.kycStatus === 'rejected'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {(m.verification?.kycStatus || 'not_submitted').replace('_', ' ')}
                          </span>

                          {m.verification?.idDocumentUrl && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  openProtectedMedia(m.verification.idDocumentUrl, { subdomain }).catch((err) =>
                                    setActionMsg(err.message)
                                  )
                                }
                                className="inline-flex items-center space-x-1 text-slate-700 underline font-semibold hover:text-slate-900"
                              >
                                <FileText className="w-3 h-3" />
                                <span>{m.verification?.idType || 'View ID'}</span>
                              </button>
                              {m.verification?.kycStatus === 'pending' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleReviewKyc(m._id, 'approved')}
                                    className="px-2 py-0.5 rounded bg-emerald-600 text-white font-bold inline-flex items-center space-x-0.5 hover:bg-emerald-700"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>Approve</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleReviewKyc(m._id, 'rejected')}
                                    className="px-2 py-0.5 rounded bg-rose-600 text-white font-bold inline-flex items-center space-x-0.5 hover:bg-rose-700"
                                  >
                                    <X className="w-3 h-3" />
                                    <span>Reject</span>
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Status */}
                      <td className="px-6 py-4">
                        <span className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-xs font-bold ${
                          m.status === 'active'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}>
                          <span>{m.status}</span>
                        </span>
                      </td>

                      {/* Actions */}
                      <td className="px-6 py-4 text-right">
                        <button
                          onClick={() => handleToggleStatus(m._id, m.status)}
                          className={`text-xs px-3 py-1.5 rounded-lg font-bold transition ${
                            m.status === 'active'
                              ? 'bg-rose-50 text-rose-600 hover:bg-rose-100'
                              : 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100'
                          }`}
                        >
                          {m.status === 'active' ? 'Suspend' : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: B2C PLANS & PRICING BUILDER */}
        {activeTab === 'plans' && (
          <form onSubmit={handleSavePlans} className="space-y-6">
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-slate-900">Member Subscription Plans (B2C Pricing)</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Customize the Silver, Gold, and Platinum membership tiers shown in your portal&apos;s contact unlock paywall.
                </p>
              </div>
              <button
                type="submit"
                disabled={savingPlans}
                className="px-6 py-3 rounded-xl bg-slate-900 text-white font-bold text-sm shadow hover:bg-slate-800 transition flex items-center space-x-2 disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>{savingPlans ? 'Saving Plans...' : 'Save Pricing Live'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {plansForm.map((plan, idx) => (
                <div key={plan.planType} className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-4">
                  <div className="flex items-center justify-between border-b pb-3">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                      Tier: {plan.planType}
                    </span>
                    <label className="flex items-center space-x-1.5 text-xs font-semibold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(plan.isPopular)}
                        onChange={(e) =>
                          setPlansForm((prev) =>
                            prev.map((item, i) => ({
                              ...item,
                              isPopular: i === idx ? e.target.checked : false
                            }))
                          )
                        }
                      />
                      <span>Popular Badge</span>
                    </label>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Display Name</label>
                    <input
                      type="text"
                      required
                      value={plan.name}
                      onChange={(e) =>
                        setPlansForm((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item))
                        )
                      }
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Price (₹)</label>
                      <input
                        type="number"
                        min="0"
                        required
                        value={plan.price}
                        onChange={(e) =>
                          setPlansForm((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, price: e.target.value } : item))
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Days</label>
                      <input
                        type="number"
                        min="1"
                        required
                        value={plan.durationDays}
                        onChange={(e) =>
                          setPlansForm((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, durationDays: e.target.value } : item))
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Contacts</label>
                      <input
                        type="number"
                        min="1"
                        required
                        value={plan.contactLimit}
                        onChange={(e) =>
                          setPlansForm((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, contactLimit: e.target.value } : item))
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Features (one per line)
                    </label>
                    <textarea
                      rows={4}
                      value={plan.featuresText}
                      onChange={(e) =>
                        setPlansForm((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, featuresText: e.target.value } : item))
                        )
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <div>
                <h4 className="text-lg font-bold text-slate-900">Payment Gateway &amp; Currency Settings</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Set your agency&apos;s billing currency and default checkout gateway for member upgrades (<code className="font-mono">/plans</code>).
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Billing Currency</label>
                  <select
                    value={gatewayForm.currency}
                    onChange={(e) => setGatewayForm({ ...gatewayForm, currency: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white"
                  >
                    <option value="INR">INR (₹ Indian Rupee)</option>
                    <option value="USD">USD ($ US Dollar)</option>
                    <option value="AED">AED (UAE Dirham)</option>
                    <option value="GBP">GBP (£ British Pound)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Default Checkout Gateway</label>
                  <select
                    value={gatewayForm.provider}
                    onChange={(e) => setGatewayForm({ ...gatewayForm, provider: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white"
                  >
                    <option value="none">Built-in Sandbox / Flexible Choice</option>
                    <option value="razorpay">Razorpay (UPI / Cards / NetBanking)</option>
                    <option value="stripe">Stripe Checkout</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Merchant / Account ID (Optional)</label>
                  <input
                    type="text"
                    placeholder="acc_... or acct_..."
                    value={gatewayForm.accountId}
                    onChange={(e) => setGatewayForm({ ...gatewayForm, accountId: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              </div>
            </div>
          </form>
        )}

        {/* TAB 3.5: SAFETY & PROFILE REPORTS QUEUE */}
        {activeTab === 'reports' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-xl font-bold text-slate-900 flex items-center space-x-2">
                  <Flag className="w-5 h-5 text-rose-600" />
                  <span>Safety &amp; Member Report Queue</span>
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Review reported profiles, resolve disputes, or suspend policy-violating members.
                </p>
              </div>
              <div className="text-xs font-bold px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700">
                Open Reports: {stats?.openReportsCount || 0} &bull; Total: {reports.length}
              </div>
            </div>

            {reports.length === 0 ? (
              <div className="p-12 text-center text-slate-500">
                <ShieldCheck className="w-10 h-10 mx-auto text-emerald-500 mb-3" />
                <p className="font-bold text-slate-800">All clear &mdash; no safety reports submitted.</p>
                <p className="text-xs text-slate-500 mt-1">
                  Reports submitted from member profiles will appear here for moderation.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 text-slate-500 uppercase font-bold border-b border-slate-200">
                    <tr>
                      <th className="px-6 py-4">Reported Member</th>
                      <th className="px-6 py-4">Reported By</th>
                      <th className="px-6 py-4">Reason &amp; Details</th>
                      <th className="px-6 py-4">Status</th>
                      <th className="px-6 py-4 text-right">Moderation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reports.map((rep) => {
                      const reportedName = rep.reportedUserId?.personal?.firstName
                        ? `${rep.reportedUserId.personal.firstName} ${rep.reportedUserId.personal.lastName || ''}`.trim()
                        : rep.reportedUserId?.email || 'Unknown Member';
                      const reporterName = rep.reporterId?.personal?.firstName
                        ? `${rep.reporterId.personal.firstName} ${rep.reporterId.personal.lastName || ''}`.trim()
                        : rep.reporterId?.email || 'Unknown Reporter';
                      const formattedReason = (rep.reason || 'other').replace(/_/g, ' ');

                      return (
                        <tr key={rep._id} className="hover:bg-slate-50 transition">
                          <td className="px-6 py-4">
                            <div className="font-bold text-slate-900 flex items-center space-x-2">
                              <span>{reportedName}</span>
                              {rep.reportedUserId?._id && (
                                <a
                                  href={`/tenant/${subdomain}/profile/${rep.reportedUserId._id}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-slate-400 hover:text-slate-700"
                                  title="View Reported Profile"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </a>
                              )}
                            </div>
                            <div className="text-slate-500 mt-0.5">{rep.reportedUserId?.email}</div>
                            {rep.reportedUserId?.status && (
                              <span
                                className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                  rep.reportedUserId.status === 'suspended'
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-emerald-100 text-emerald-700'
                                }`}
                              >
                                Account: {rep.reportedUserId.status}
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-4">
                            <div className="font-semibold text-slate-800">{reporterName}</div>
                            <div className="text-slate-500 mt-0.5">{rep.reporterId?.email}</div>
                            {rep.createdAt && (
                              <div className="text-[11px] text-slate-400 mt-1">
                                {new Date(rep.createdAt).toLocaleDateString()}
                              </div>
                            )}
                          </td>
                          <td className="px-6 py-4 max-w-xs">
                            <span className="inline-block px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-bold uppercase text-[10px] tracking-wide">
                              {formattedReason}
                            </span>
                            {rep.details ? (
                              <p className="text-slate-600 mt-1.5 leading-relaxed">{rep.details}</p>
                            ) : (
                              <p className="text-slate-400 italic mt-1.5">No additional details provided</p>
                            )}
                            {rep.adminNote && (
                              <p className="text-[11px] text-slate-500 mt-1.5 border-l-2 border-slate-300 pl-2">
                                Note: {rep.adminNote}
                              </p>
                            )}
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`px-2.5 py-1 rounded-full font-bold uppercase text-[10px] ${
                                rep.status === 'open'
                                  ? 'bg-rose-100 text-rose-700'
                                  : rep.status === 'resolved'
                                    ? 'bg-emerald-100 text-emerald-700'
                                    : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {rep.status}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-right">
                            {rep.status === 'open' ? (
                              <div className="flex flex-col sm:flex-row justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleResolveReport(rep._id, 'resolved', true)}
                                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold transition"
                                >
                                  Suspend &amp; Resolve
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleResolveReport(rep._id, 'resolved', false)}
                                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition inline-flex items-center justify-center space-x-1"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Resolve Only</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleResolveReport(rep._id, 'dismissed', false)}
                                  className="px-3 py-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold transition inline-flex items-center justify-center space-x-1"
                                >
                                  <X className="w-3.5 h-3.5" />
                                  <span>Dismiss</span>
                                </button>
                              </div>
                            ) : (
                              <span className="text-slate-400 font-medium capitalize">
                                Closed ({rep.status})
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: LIVE THEME & BRANDING CUSTOMIZER */}
        {activeTab === 'branding' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {/* Editor Form */}
            <div className="lg:col-span-2 bg-white p-8 rounded-3xl border border-slate-200 shadow-sm">
              <div className="flex items-center space-x-2 mb-6">
                <Palette className="w-6 h-6" style={{ color: primaryColor }} />
                <h3 className="text-xl font-bold text-slate-900">White-Label Branding Customizer</h3>
              </div>

              <form onSubmit={handleSaveBranding} className="space-y-6">
                {/* Color Presets */}
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                    Quick Color Themes
                  </label>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    {colorPresets.map((preset) => (
                      <button
                        key={preset.name}
                        type="button"
                        onClick={() => {
                          setBrandingForm({
                            ...brandingForm,
                            primaryColor: preset.primary,
                            secondaryColor: preset.secondary
                          });
                        }}
                        className={`p-3 rounded-xl border text-left flex items-center space-x-2.5 transition ${
                          brandingForm.primaryColor === preset.primary
                            ? 'border-slate-900 bg-slate-50 shadow-sm ring-2 ring-slate-900'
                            : 'border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div 
                          className="w-5 h-5 rounded-full shadow-sm" 
                          style={{ backgroundColor: preset.primary }}
                        ></div>
                        <span className="text-xs font-semibold text-slate-800">{preset.name}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Custom Hex Inputs */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Primary Brand Color (Hex)
                    </label>
                    <div className="flex items-center space-x-2">
                      <input
                        type="color"
                        value={brandingForm.primaryColor}
                        onChange={(e) => setBrandingForm({ ...brandingForm, primaryColor: e.target.value })}
                        className="w-10 h-10 rounded-lg cursor-pointer border-0 p-0"
                      />
                      <input
                        type="text"
                        value={brandingForm.primaryColor}
                        onChange={(e) => setBrandingForm({ ...brandingForm, primaryColor: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono text-sm bg-slate-50"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Secondary Color (Hex)
                    </label>
                    <div className="flex items-center space-x-2">
                      <input
                        type="color"
                        value={brandingForm.secondaryColor}
                        onChange={(e) => setBrandingForm({ ...brandingForm, secondaryColor: e.target.value })}
                        className="w-10 h-10 rounded-lg cursor-pointer border-0 p-0"
                      />
                      <input
                        type="text"
                        value={brandingForm.secondaryColor}
                        onChange={(e) => setBrandingForm({ ...brandingForm, secondaryColor: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono text-sm bg-slate-50"
                      />
                    </div>
                  </div>
                </div>

                {/* Tagline */}
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Homepage Tagline
                  </label>
                  <input
                    type="text"
                    value={brandingForm.tagline}
                    onChange={(e) => setBrandingForm({ ...brandingForm, tagline: e.target.value })}
                    placeholder="e.g. Find Your Perfect Life Partner"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>

                {/* Custom Domain */}
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Custom Domain (White-Label DNS Mapping)
                  </label>
                  <input
                    type="text"
                    value={brandingForm.customDomain}
                    onChange={(e) => setBrandingForm({ ...brandingForm, customDomain: e.target.value })}
                    placeholder="e.g. matrimony.myagency.com"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                  <p className="text-[11px] text-slate-400 mt-1">
                    Point a CNAME record from your domain to <code className="font-mono">matrimonysaas.com</code> to serve your portal on your own domain.
                  </p>
                </div>

                {/* Contact Info */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Support Email
                    </label>
                    <input
                      type="email"
                      value={brandingForm.contactEmail}
                      onChange={(e) => setBrandingForm({ ...brandingForm, contactEmail: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Support Phone
                    </label>
                    <input
                      type="text"
                      value={brandingForm.contactPhone}
                      onChange={(e) => setBrandingForm({ ...brandingForm, contactPhone: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={savingBranding}
                  className="px-6 py-3 rounded-xl bg-slate-900 text-white font-bold text-sm shadow hover:bg-slate-800 transition flex items-center space-x-2 disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  <span>{savingBranding ? 'Saving...' : 'Save & Publish Changes Live'}</span>
                </button>
              </form>
            </div>

            {/* Live Preview Card */}
            <div className="lg:col-span-1">
              <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm sticky top-24 space-y-4">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                  Live Preview Preview
                </span>

                <div className="p-4 rounded-2xl border border-slate-200 space-y-3">
                  <div className="flex items-center space-x-2">
                    <div 
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-white text-xs font-bold"
                      style={{ backgroundColor: brandingForm.primaryColor }}
                    >
                      ★
                    </div>
                    <span className="font-bold text-slate-900 text-sm">{stats?.tenant?.name}</span>
                  </div>

                  <p className="text-xs text-slate-600 italic">
                    "{brandingForm.tagline || 'Your custom tagline will display here'}"
                  </p>

                  <div className="pt-2">
                    <button 
                      type="button"
                      className="w-full py-2 rounded-xl text-white font-bold text-xs shadow"
                      style={{ backgroundColor: brandingForm.primaryColor }}
                    >
                      Primary Action Button
                    </button>
                  </div>
                </div>

                <p className="text-xs text-slate-400">
                  When you click Save, all buttons, badges, highlights, and logos on your live site will dynamically render using these exact colors.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: AGENCY B2B SAAS SUBSCRIPTION */}
        {activeTab === 'saas' && (
          <div className="space-y-8">
            <div className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div>
                <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-bold uppercase mb-2">
                  <Crown className="w-3.5 h-3.5" />
                  <span>Agency Platform Subscription</span>
                </div>
                <h3 className="text-2xl font-extrabold text-slate-900 capitalize">
                  Current Plan: {saasInfo.subscriptionState?.plan || saasInfo.subscription?.plan || stats?.saasPlan || 'trial'} (
                  {(saasInfo.subscriptionState?.effectiveStatus || saasInfo.subscription?.status || stats?.saasStatus || 'trialing').replace('_', ' ')}
                  )
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Member Capacity: {saasInfo.memberUsage?.currentMembers ?? stats?.totalMembers ?? 0} / {saasInfo.memberUsage?.maxMembers || saasInfo.subscription?.maxMembers || stats?.maxMembers || 500} members
                  {(saasInfo.memberUsage?.isOverQuota || stats?.isOverQuota)
                    ? ' (Over Limit — registrations paused)'
                    : (saasInfo.memberUsage?.isQuotaReached || stats?.isQuotaReached)
                    ? ' (Quota Reached)'
                    : ''}
                  {(saasInfo.subscriptionState?.startedAt || saasInfo.subscription?.startedAt)
                    ? ` • Started ${new Date(saasInfo.subscriptionState?.startedAt || saasInfo.subscription.startedAt).toLocaleDateString()}`
                    : ''}
                  {(saasInfo.subscriptionState?.expiresAt || saasInfo.subscription?.expiresAt)
                    ? ` • ${saasInfo.subscriptionState?.isExpired ? 'Expired' : 'Ends'} ${new Date(saasInfo.subscriptionState?.expiresAt || saasInfo.subscription.expiresAt).toLocaleDateString()}`
                    : ''}
                  {saasInfo.subscriptionState?.inGracePeriod && saasInfo.subscriptionState?.graceEndsAt
                    ? ` • Grace Ends ${new Date(saasInfo.subscriptionState.graceEndsAt).toLocaleDateString()}`
                    : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex bg-slate-100 p-1 rounded-xl">
                  {['monthly', 'yearly'].map((cyc) => (
                    <button
                      key={cyc}
                      type="button"
                      onClick={() => setSaasCycle(cyc)}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold capitalize transition ${
                        saasCycle === cyc ? 'bg-white shadow text-slate-900' : 'text-slate-500'
                      }`}
                    >
                      {cyc} {cyc === 'yearly' ? '(Save ~20%)' : ''}
                    </button>
                  ))}
                </div>
                <select
                  value={saasProvider}
                  onChange={(e) => setSaasProvider(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white"
                >
                  <option value="stripe">Stripe (USD)</option>
                  <option value="razorpay">Razorpay</option>
                  <option value="demo_checkout">Sandbox Card</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {(saasInfo.plans || []).map((tier) => {
                const price = saasCycle === 'yearly' ? tier.priceYearlyUsd : tier.priceMonthlyUsd;
                const isCurrent = (saasInfo.subscription?.plan || stats?.saasPlan) === tier.plan;
                return (
                  <div
                    key={tier.plan}
                    className={`bg-white rounded-3xl p-7 border flex flex-col justify-between ${
                      tier.plan === 'growth' ? 'border-2 shadow-lg' : 'border-slate-200 shadow-sm'
                    }`}
                    style={tier.plan === 'growth' ? { borderColor: primaryColor } : undefined}
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <h4 className="text-xl font-extrabold text-slate-900">{tier.name}</h4>
                        {isCurrent && (
                          <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                            Active
                          </span>
                        )}
                      </div>
                      <div className="mt-4 flex items-baseline space-x-1">
                        <span className="text-3xl font-black text-slate-900">${price}</span>
                        <span className="text-xs text-slate-500 font-semibold">/ {saasCycle === 'yearly' ? 'year' : 'month'}</span>
                      </div>
                      <ul className="mt-5 space-y-2 text-xs text-slate-600">
                        {(tier.features || []).map((feat, idx) => (
                          <li key={idx} className="flex items-center space-x-2">
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled={creatingSaasOrder === tier.plan}
                      onClick={() => handleStartSaasUpgrade(tier.plan)}
                      className="mt-6 w-full py-2.5 rounded-xl text-white font-bold text-xs shadow hover:opacity-90 disabled:opacity-50"
                      style={{ backgroundColor: tier.plan === 'growth' ? primaryColor : '#0F172A' }}
                    >
                      {creatingSaasOrder === tier.plan
                        ? 'Creating Order...'
                        : isCurrent
                          ? `Extend ${tier.name}`
                          : `Upgrade to ${tier.name}`}
                    </button>
                  </div>
                );
              })}
            </div>

            {saasInfo.invoices?.length > 0 && (
              <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-6 border-b border-slate-100">
                  <h4 className="font-bold text-slate-900">Agency SaaS Billing Invoices</h4>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs text-slate-600">
                    <thead className="bg-slate-50 text-slate-400 uppercase font-bold border-b border-slate-200">
                      <tr>
                        <th className="px-6 py-3">Date</th>
                        <th className="px-6 py-3">Receipt</th>
                        <th className="px-6 py-3">SaaS Tier</th>
                        <th className="px-6 py-3">Amount</th>
                        <th className="px-6 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {saasInfo.invoices.map((inv) => (
                        <tr key={inv._id}>
                          <td className="px-6 py-3">{new Date(inv.paidAt || inv.createdAt).toLocaleDateString()}</td>
                          <td className="px-6 py-3 font-mono font-bold text-slate-800">{inv.receiptNumber || inv.transactionRef}</td>
                          <td className="px-6 py-3 font-semibold text-slate-900">{inv.planName}</td>
                          <td className="px-6 py-3 font-bold">${inv.amount} {inv.currency}</td>
                          <td className="px-6 py-3">
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-bold uppercase text-[10px]">
                              {inv.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* SaaS Subscription Sandbox Confirmation Modal */}
      {pendingSaasOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-7 shadow-2xl space-y-5">
            <div className="flex items-start justify-between">
              <div>
                <span className="inline-block px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[10px] font-black uppercase">
                  B2B SaaS {pendingSaasOrder.provider} &bull; {pendingSaasOrder.mode}
                </span>
                <h3 className="text-xl font-extrabold text-slate-900 mt-1.5">Confirm Agency Upgrade</h3>
              </div>
              <button
                type="button"
                onClick={() => setPendingSaasOrder(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Order ID</span>
                <span className="font-mono font-bold text-slate-800">{pendingSaasOrder.orderId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Plan</span>
                <span className="font-bold text-slate-900">
                  {pendingSaasOrder.saasPlan?.name} ({pendingSaasOrder.billingCycle})
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-200 text-sm">
                <span className="font-bold text-slate-700">Total Payable</span>
                <span className="font-black text-slate-900">
                  ${pendingSaasOrder.amount} {pendingSaasOrder.currency}
                </span>
              </div>
            </div>
            <div className="flex space-x-3">
              <button
                type="button"
                onClick={() => setPendingSaasOrder(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmingSaasOrder}
                onClick={handleConfirmSaasSandbox}
                className="flex-1 py-2.5 rounded-xl text-white font-bold text-sm shadow hover:opacity-90 disabled:opacity-50"
                style={{ backgroundColor: primaryColor }}
              >
                {confirmingSaasOrder ? 'Activating...' : 'Confirm Upgrade'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
