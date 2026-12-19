'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ShieldAlert,
  Building2,
  Users,
  DollarSign,
  HeartHandshake,
  ExternalLink,
  Search,
  Lock,
  LogOut,
  CheckCircle2,
  Power,
  BarChart3,
  Activity,
  Eye,
  X,
  Calendar,
  Receipt,
  CreditCard,
  KeyRound,
  Archive,
  RotateCcw,
  History,
  AlertTriangle
} from 'lucide-react';
import { apiRequest } from '../../lib/api';

const SUPER_TOKEN_KEY = 'matrimony_super_admin_token';

const formatShortDate = (val) => {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
};

const formatDateTime = (val) => {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

export default function SuperAdminPortal() {
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [loginForm, setLoginForm] = useState({ email: '', password: '' });
  const [submitting, setSubmitting] = useState(false);

  const [stats, setStats] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [tenants, setTenants] = useState([]);
  const [activeTab, setActiveTab] = useState('agencies'); // 'agencies' | 'payments' | 'ledger' | 'audit'

  // Overview filters & date range
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [planFilter, setPlanFilter] = useState('');
  const [overviewStartDate, setOverviewStartDate] = useState('');
  const [overviewEndDate, setOverviewEndDate] = useState('');
  const [appliedDateRange, setAppliedDateRange] = useState({ startDate: '', endDate: '' });
  const [toast, setToast] = useState(null);
  const [errorBanner, setErrorBanner] = useState(null);

  // Individual Agency Modal
  const [detailLoading, setDetailLoading] = useState(false);
  const [tenantDetail, setTenantDetail] = useState(null);
  const [quotaInput, setQuotaInput] = useState('');
  const [resetBusyAdminId, setResetBusyAdminId] = useState(null);
  const [archiveConfirmInput, setArchiveConfirmInput] = useState('');
  const [archiveReasonInput, setArchiveReasonInput] = useState('');
  const [archivingBusy, setArchivingBusy] = useState(false);

  // B2B Payment Ledger Tab State
  const [b2bPayments, setB2bPayments] = useState([]);
  const [b2bSummary, setB2bSummary] = useState(null);
  const [b2bPagination, setB2bPagination] = useState({ total: 0, page: 1, limit: 15, totalPages: 1 });
  const [payTenantFilter, setPayTenantFilter] = useState('');
  const [payStatusFilter, setPayStatusFilter] = useState('');
  const [payCycleFilter, setPayCycleFilter] = useState('');
  const [paySearch, setPaySearch] = useState('');
  const [payStartDate, setPayStartDate] = useState('');
  const [payEndDate, setPayEndDate] = useState('');
  const [payLoading, setPayLoading] = useState(false);
  const [payError, setPayError] = useState(null);

  // Usage Ledger Tab State
  const [ledgerEntries, setLedgerEntries] = useState([]);
  const [ledgerSummary, setLedgerSummary] = useState([]);
  const [ledgerEventTypes, setLedgerEventTypes] = useState([]);
  const [ledgerTenantFilter, setLedgerTenantFilter] = useState('');
  const [ledgerEventFilter, setLedgerEventFilter] = useState('');
  const [ledgerLoading, setLedgerLoading] = useState(false);

  // Audit Logs Tab State
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditActions, setAuditActions] = useState([]);
  const [auditPagination, setAuditPagination] = useState({ total: 0, page: 1, limit: 20, totalPages: 1 });
  const [auditTenantFilter, setAuditTenantFilter] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState(null);

  const getToken = () =>
    typeof window !== 'undefined' ? window.localStorage.getItem(SUPER_TOKEN_KEY) : null;

  const showToastMsg = (msg) => {
    setErrorBanner(null);
    setToast(msg);
    setTimeout(() => setToast(null), 4500);
  };

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setErrorBanner(null);
    const token = getToken();
    if (!token) {
      setAuthRequired(true);
      setLoading(false);
      return;
    }

    try {
      const qs = new URLSearchParams();
      if (appliedDateRange.startDate) qs.set('startDate', appliedDateRange.startDate);
      if (appliedDateRange.endDate) qs.set('endDate', appliedDateRange.endDate);
      const querySuffix = qs.toString() ? `?${qs.toString()}` : '';
      const data = await apiRequest(`/api/super-admin/overview${querySuffix}`, { token });
      setStats(data.stats);
      setAnalytics(data.analytics || null);
      setTenants(data.tenants || []);
      setAuthRequired(false);
      setAuthError(null);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        if (typeof window !== 'undefined') window.localStorage.removeItem(SUPER_TOKEN_KEY);
        setAuthRequired(true);
        setAuthError(err.message);
      } else {
        setErrorBanner(err.message || 'Failed to load Super Admin overview.');
      }
    } finally {
      setLoading(false);
    }
  }, [appliedDateRange]);

  const loadB2bPayments = useCallback(
    async (targetPage = 1) => {
      const token = getToken();
      if (!token) return;
      setPayLoading(true);
      setPayError(null);
      try {
        const qs = new URLSearchParams();
        qs.set('page', String(targetPage));
        qs.set('limit', '15');
        if (payTenantFilter) qs.set('tenantId', payTenantFilter);
        if (payStatusFilter) qs.set('status', payStatusFilter);
        if (payCycleFilter) qs.set('billingCycle', payCycleFilter);
        if (paySearch.trim()) qs.set('search', paySearch.trim());
        if (payStartDate) qs.set('startDate', payStartDate);
        if (payEndDate) qs.set('endDate', payEndDate);

        const data = await apiRequest(`/api/super-admin/payments?${qs.toString()}`, { token });
        setB2bPayments(data.payments || []);
        setB2bSummary(data.summary || null);
        setB2bPagination(data.pagination || { total: 0, page: 1, limit: 15, totalPages: 1 });
      } catch (err) {
        setPayError(err.message || 'Unable to load payment ledger.');
      } finally {
        setPayLoading(false);
      }
    },
    [payTenantFilter, payStatusFilter, payCycleFilter, paySearch, payStartDate, payEndDate]
  );

  const loadUsageLedger = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    setLedgerLoading(true);
    try {
      const qs = new URLSearchParams();
      if (ledgerTenantFilter) qs.set('tenantId', ledgerTenantFilter);
      if (ledgerEventFilter) qs.set('eventType', ledgerEventFilter);
      qs.set('limit', '100');
      const data = await apiRequest(`/api/super-admin/usage-ledger?${qs.toString()}`, { token });
      setLedgerEntries(data.entries || []);
      setLedgerSummary(data.summary || []);
      setLedgerEventTypes(data.eventTypes || []);
    } catch (err) {
      setErrorBanner(err.message);
    } finally {
      setLedgerLoading(false);
    }
  }, [ledgerTenantFilter, ledgerEventFilter]);

  const loadAuditLogs = useCallback(
    async (targetPage = 1) => {
      const token = getToken();
      if (!token) return;
      setAuditLoading(true);
      setAuditError(null);
      try {
        const qs = new URLSearchParams();
        qs.set('page', String(targetPage));
        qs.set('limit', '20');
        if (auditTenantFilter) qs.set('tenantId', auditTenantFilter);
        if (auditActionFilter) qs.set('action', auditActionFilter);
        const data = await apiRequest(`/api/super-admin/audit-logs?${qs.toString()}`, { token });
        setAuditLogs(data.logs || []);
        setAuditActions(data.actions || []);
        setAuditPagination(data.pagination || { total: 0, page: 1, limit: 20, totalPages: 1 });
      } catch (err) {
        setAuditError(err.message || 'Unable to load audit logs.');
      } finally {
        setAuditLoading(false);
      }
    },
    [auditTenantFilter, auditActionFilter]
  );

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (!authRequired && activeTab === 'payments') {
      loadB2bPayments(1);
    }
  }, [authRequired, activeTab, loadB2bPayments]);

  useEffect(() => {
    if (!authRequired && activeTab === 'ledger') {
      loadUsageLedger();
    }
  }, [authRequired, activeTab, loadUsageLedger]);

  useEffect(() => {
    if (!authRequired && activeTab === 'audit') {
      loadAuditLogs(1);
    }
  }, [authRequired, activeTab, loadAuditLogs]);

  const handleLogin = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setAuthError(null);

    try {
      const data = await apiRequest('/api/super-admin/login', {
        method: 'POST',
        body: loginForm
      });
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(SUPER_TOKEN_KEY, data.token);
      }
      await loadOverview();
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = () => {
    if (typeof window !== 'undefined') window.localStorage.removeItem(SUPER_TOKEN_KEY);
    setStats(null);
    setAnalytics(null);
    setTenants([]);
    setTenantDetail(null);
    setAuthRequired(true);
  };

  const openTenantDetail = async (tenantId) => {
    const token = getToken();
    if (!token) return;
    setDetailLoading(true);
    setArchiveConfirmInput('');
    setArchiveReasonInput('');
    try {
      const data = await apiRequest(`/api/super-admin/tenants/${tenantId}`, { token });
      setTenantDetail(data);
      setQuotaInput(
        String(data.tenant?.subscriptionState?.maxMembers || data.tenant?.saasSubscription?.maxMembers || 500)
      );
    } catch (err) {
      setErrorBanner(err.message);
    } finally {
      setDetailLoading(false);
    }
  };

  const updateTenant = async (tenantId, payload) => {
    try {
      const token = getToken();
      const data = await apiRequest(`/api/super-admin/tenants/${tenantId}`, {
        method: 'PUT',
        token,
        body: payload
      });
      showToastMsg(data.message);
      await loadOverview();
      if (tenantDetail?.tenant?._id === tenantId) {
        await openTenantDetail(tenantId);
      }
    } catch (err) {
      setErrorBanner(err.message);
    }
  };

  const handleArchiveTenant = async () => {
    if (!tenantDetail?.tenant?._id) return;
    const token = getToken();
    if (!token) return;
    setArchivingBusy(true);
    try {
      const data = await apiRequest(`/api/super-admin/tenants/${tenantDetail.tenant._id}`, {
        method: 'DELETE',
        token,
        body: {
          confirmSubdomain: archiveConfirmInput.trim(),
          reason: archiveReasonInput.trim() || undefined
        }
      });
      showToastMsg(data.message);
      await loadOverview();
      await openTenantDetail(tenantDetail.tenant._id);
    } catch (err) {
      setErrorBanner(err.message);
    } finally {
      setArchivingBusy(false);
    }
  };

  const handleInitiateAdminReset = async (tenantId, adminUserId) => {
    const token = getToken();
    if (!token) return;
    setResetBusyAdminId(adminUserId);
    try {
      const data = await apiRequest(`/api/super-admin/tenants/${tenantId}/reset-admin-password`, {
        method: 'POST',
        token,
        body: { adminUserId }
      });
      showToastMsg(data.message);
      await openTenantDetail(tenantId);
    } catch (err) {
      setErrorBanner(err.message);
    } finally {
      setResetBusyAdminId(null);
    }
  };

  const filteredTenants = tenants.filter((t) => {
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      const hit =
        t.name?.toLowerCase().includes(q) ||
        t.subdomain?.toLowerCase().includes(q) ||
        t.customDomain?.toLowerCase().includes(q) ||
        t.contact?.email?.toLowerCase().includes(q);
      if (!hit) return false;
    }

    if (planFilter && (t.subscriptionState?.plan || t.saasSubscription?.plan) !== planFilter) {
      return false;
    }

    if (statusFilter) {
      const eff = t.subscriptionState?.effectiveStatus || t.saasSubscription?.status || 'trialing';
      if (statusFilter === 'archived') return Boolean(t.isDeleted);
      if (t.isDeleted) return false;
      if (statusFilter === 'suspended' && t.isActive) return false;
      if (statusFilter === 'active' && (!t.isActive || !['active', 'trialing', 'grace_period'].includes(eff))) return false;
      if (statusFilter === 'trial' && (!t.isActive || eff !== 'trialing')) return false;
      if (['expired', 'canceled', 'past_due', 'grace_period'].includes(statusFilter) && eff !== statusFilter) return false;
    }

    return true;
  });

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950">
        <div className="w-10 h-10 border-4 border-rose-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (authRequired) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl p-8 shadow-2xl">
          <div className="text-center mb-6">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-rose-600 to-indigo-600 mx-auto flex items-center justify-center text-white mb-4 shadow-lg">
              <Lock className="w-7 h-7" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900">Super Admin Portal</h1>
            <p className="text-xs text-slate-500 mt-1">Platform Owner Master Control Center</p>
          </div>

          {authError && (
            <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {authError}
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Owner Email</label>
              <input
                type="email"
                required
                placeholder="owner@yourdomain.com"
                value={loginForm.email}
                onChange={(e) => setLoginForm({ ...loginForm, email: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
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
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl bg-slate-900 text-white font-bold text-sm hover:bg-slate-800 transition disabled:opacity-50"
            >
              {submitting ? 'Authenticating...' : 'Sign In to Master Console'}
            </button>
          </form>

          <div className="mt-6 text-center">
            <Link href="/" className="text-xs font-semibold text-slate-500 hover:text-slate-900">
              ← Return to Platform Landing
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const maxMonthlyRevenue = Math.max(
    1,
    ...((analytics?.monthlyRevenueTrends || []).map((m) => Number(m.revenueUsd) || 0))
  );

  return (
    <div className="min-h-screen bg-slate-100 text-slate-800 pb-16">
      {/* Header */}
      <header className="bg-slate-950 text-white sticky top-0 z-40 shadow-lg">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-rose-500 to-indigo-600 flex items-center justify-center text-white shadow">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <span className="font-bold text-lg tracking-tight">MatrimonyCloud Master</span>
              <span className="block text-[11px] text-slate-400 font-mono">Platform Super Admin Console</span>
            </div>
          </div>

          <div className="flex items-center space-x-3">
            <Link
              href="/"
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 transition"
            >
              Platform Home
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-rose-600 text-xs font-semibold text-slate-200 flex items-center space-x-1 transition"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-8 space-y-6">
        {toast && (
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center space-x-2">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span className="font-medium">{toast}</span>
          </div>
        )}

        {errorBanner && (
          <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-sm flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
              <span className="font-medium">{errorBanner}</span>
            </div>
            <button type="button" onClick={() => setErrorBanner(null)} className="text-rose-700 hover:text-rose-900">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Revenue Date-Range Controls */}
        <div className="bg-white px-5 py-4 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
              B2B SaaS Revenue Filter Window
            </div>
            <p className="text-[11px] text-slate-400">
              Filters verified paid B2B SaaS invoices, failures, monthly trends, and plan totals (B2C volume isolated).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={overviewStartDate}
              onChange={(e) => setOverviewStartDate(e.target.value)}
              aria-label="Analytics start date"
              className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs bg-white"
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="date"
              value={overviewEndDate}
              onChange={(e) => setOverviewEndDate(e.target.value)}
              aria-label="Analytics end date"
              className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs bg-white"
            />
            <button
              type="button"
              onClick={() => setAppliedDateRange({ startDate: overviewStartDate, endDate: overviewEndDate })}
              className="px-3.5 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800"
            >
              Apply
            </button>
            {(appliedDateRange.startDate || appliedDateRange.endDate) && (
              <button
                type="button"
                onClick={() => {
                  setOverviewStartDate('');
                  setOverviewEndDate('');
                  setAppliedDateRange({ startDate: '', endDate: '' });
                }}
                className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-600 text-xs font-semibold hover:bg-slate-200"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between text-slate-400 text-xs font-bold uppercase tracking-wider">
              <span>Registered Agencies</span>
              <Building2 className="w-4 h-4 text-rose-500" />
            </div>
            <div className="text-3xl font-black text-slate-900 mt-2">{stats?.totalTenants || 0}</div>
            <p className="text-xs text-slate-600 font-medium mt-2 leading-relaxed">
              <span className="text-emerald-600 font-bold">{stats?.activeTenants || 0} Active</span>
              {' • '}
              <span className="text-indigo-600 font-bold">{stats?.trialTenants || 0} Trial</span>
              {' • '}
              <span className="text-rose-600 font-bold">{stats?.suspendedTenants || 0} Suspended</span>
              {' • '}
              <span className="text-amber-600 font-bold">{stats?.expiredTenants || 0} Expired</span>
              {(stats?.archivedTenants || 0) > 0 && (
                <>
                  {' • '}
                  <span className="text-slate-500 font-bold">{stats.archivedTenants} Archived</span>
                </>
              )}
            </p>
          </div>

          <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between text-slate-400 text-xs font-bold uppercase tracking-wider">
              <span>Platform Members</span>
              <Users className="w-4 h-4 text-indigo-500" />
            </div>
            <div className="text-3xl font-black text-slate-900 mt-2">{stats?.totalMembers || 0}</div>
            <p className="text-xs text-slate-500 mt-2">
              <span className="font-semibold text-slate-800">{stats?.activeMembers || 0} active</span>
              {' • '}
              <span>{stats?.verifiedMembers || 0} KYC verified</span>
            </p>
            <p className="text-[11px] text-slate-400 mt-1">
              {stats?.totalInterests || 0} interests • {stats?.totalMessages || 0} messages
            </p>
          </div>

          <div className="bg-gradient-to-br from-slate-900 to-slate-800 text-white p-6 rounded-3xl shadow-md">
            <div className="flex items-center justify-between text-slate-300 text-xs font-bold uppercase tracking-wider">
              <span>Collected B2B SaaS Revenue</span>
              <DollarSign className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-3xl font-black mt-2">${stats?.verifiedSaasRevenueUsd || 0}</div>
            <p className="text-xs text-slate-300 mt-2">
              {stats?.verifiedSaasPaymentsCount || 0} paid invoices (Monthly: $
              {stats?.monthlyBillingRevenueUsd || 0} • Yearly: ${stats?.yearlyBillingRevenueUsd || 0})
            </p>
            <p className="text-[11px] text-rose-300 mt-1">
              Excluded: {stats?.failedSaasPaymentsCount || 0} failed • {stats?.pendingSaasPaymentsCount || 0} pending •{' '}
              {stats?.refundedSaasPaymentsCount || 0} refunded
            </p>
          </div>

          <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between text-slate-400 text-xs font-bold uppercase tracking-wider">
              <span>Verified Active MRR</span>
              <HeartHandshake className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-3xl font-black text-slate-900 mt-2">${stats?.activeMrrUsd || 0}</div>
            <p className="text-xs text-slate-600 mt-2">
              ARR: <span className="font-bold text-slate-900">${stats?.arrUsd || 0}/yr</span>
            </p>
            <p className="text-[11px] text-slate-400 mt-1">
              Normalized from paid monthly &amp; annual subscriptions (current mo: ${stats?.currentMonthRevenueUsd || 0})
            </p>
          </div>
        </div>

        {/* Real DB Analytics Row: Monthly Revenue Trends & Plan Distribution */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                  <BarChart3 className="w-4 h-4 text-emerald-600" />
                  <span>Monthly Collected B2B SaaS Revenue</span>
                </h3>
                <p className="text-xs text-slate-500">
                  Deduplicated verified paid B2B SaaS invoices only (pending/failed/refunded excluded)
                </p>
              </div>
            </div>

            {!analytics?.monthlyRevenueTrends || analytics.monthlyRevenueTrends.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                No verified paid B2B SaaS subscription invoices found in this date range.
              </div>
            ) : (
              <div className="space-y-3">
                {analytics.monthlyRevenueTrends.map((row) => {
                  const widthPct = Math.max(8, Math.round(((Number(row.revenueUsd) || 0) / maxMonthlyRevenue) * 100));
                  return (
                    <div key={row.month} className="space-y-1">
                      <div className="flex justify-between text-xs font-semibold text-slate-700">
                        <span className="font-mono">{row.month}</span>
                        <span>
                          ${row.revenueUsd} USD ({row.transactions} paid • Monthly ${row.monthlyCycleRevenueUsd} / Yearly $
                          {row.yearlyCycleRevenueUsd})
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-emerald-600 rounded-full" style={{ width: `${widthPct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                  <Building2 className="w-4 h-4 text-indigo-600" />
                  <span>Plan-Wise Agency &amp; Revenue Breakdown</span>
                </h3>
                <p className="text-xs text-slate-500">
                  Live plan distribution across Trial, Starter, Growth, and Enterprise
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              {(analytics?.planDistribution || []).map((p) => (
                <div key={p.plan} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500">{p.plan}</span>
                    <span className="text-lg font-black text-slate-900">{p.count}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1">
                    {p.activeCount} active • {p.memberCount} members
                  </div>
                  <div className="text-[11px] font-semibold text-emerald-700 mt-0.5">
                    ${p.verifiedRevenueUsd} collected ({p.paidCount || 0} paid)
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    Mo: ${p.monthlyRevenueUsd || 0} • Yr: ${p.yearlyRevenueUsd || 0}
                    {(p.failedCount || 0) > 0 && ` • ${p.failedCount} failed`}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-600 flex flex-wrap gap-2 items-center">
              <span className="font-semibold text-slate-700">
                B2C Member Matchmaking Volume (Tenant Revenue, Excluded from B2B):
              </span>
              {(analytics?.verifiedB2cByCurrency || []).length === 0 ? (
                <span className="text-slate-400">None recorded</span>
              ) : (
                analytics.verifiedB2cByCurrency.map((b) => (
                  <span key={b.currency} className="px-2 py-0.5 rounded-lg bg-slate-100 font-mono">
                    {b.currency} {b.totalAmount.toLocaleString()} ({b.transactions} paid)
                  </span>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('agencies')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-2 transition ${
              activeTab === 'agencies'
                ? 'bg-slate-900 text-white shadow'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>Agencies &amp; Subscriptions ({tenants.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('payments')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-2 transition ${
              activeTab === 'payments'
                ? 'bg-slate-900 text-white shadow'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>B2B Payment Ledger</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('ledger')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-2 transition ${
              activeTab === 'ledger'
                ? 'bg-slate-900 text-white shadow'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Usage Ledger</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('audit')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-2 transition ${
              activeTab === 'audit'
                ? 'bg-slate-900 text-white shadow'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Admin Audit Logs</span>
          </button>
        </div>

        {/* Tab 1: Agencies */}
        {activeTab === 'agencies' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-200 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Registered Matrimony Companies (Tenants)</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Search, filter, inspect agency profiles, manage quotas, initiate admin password resets, suspend, or archive.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
                <div className="relative flex-1 sm:w-64">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    placeholder="Search agency, subdomain, email..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full pl-9 pr-4 py-2 rounded-xl border border-slate-300 text-xs bg-slate-50 focus:outline-none"
                  />
                </div>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Statuses</option>
                  <option value="active">Active</option>
                  <option value="grace_period">Grace Period</option>
                  <option value="suspended">Suspended</option>
                  <option value="expired">Expired</option>
                  <option value="trial">Trial</option>
                  <option value="past_due">Past Due</option>
                  <option value="canceled">Canceled</option>
                  <option value="archived">Archived</option>
                </select>

                <select
                  value={planFilter}
                  onChange={(e) => setPlanFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Plans</option>
                  <option value="trial">Trial</option>
                  <option value="starter">Starter</option>
                  <option value="growth">Growth</option>
                  <option value="enterprise">Enterprise</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-slate-600">
                <thead className="bg-slate-50 text-xs text-slate-400 uppercase font-bold tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-6 py-4">Agency / Subdomain</th>
                    <th className="px-6 py-4">Members &amp; Quota</th>
                    <th className="px-6 py-4">SaaS Plan &amp; B2B Revenue</th>
                    <th className="px-6 py-4">Subscription State</th>
                    <th className="px-6 py-4">Timeline</th>
                    <th className="px-6 py-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTenants.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-10 text-center text-xs text-slate-400">
                        No agencies match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    filteredTenants.map((t) => {
                      const effStatus = t.isDeleted
                        ? 'archived'
                        : t.subscriptionState?.effectiveStatus || t.saasSubscription?.status || 'trialing';
                      const quotaPct = t.subscriptionState?.quotaUsagePct || 0;
                      return (
                        <tr key={t._id} className="hover:bg-slate-50 transition">
                          <td className="px-6 py-4">
                            <div className="flex items-center space-x-3">
                              <span
                                className="w-3.5 h-3.5 rounded-full shrink-0"
                                style={{ backgroundColor: t.branding?.colors?.primary || '#E11D48' }}
                              />
                              <div>
                                <div className="font-bold text-slate-900 flex items-center gap-2">
                                  <span>{t.name}</span>
                                  {t.isDeleted && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-bold uppercase">
                                      Archived
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center space-x-2 text-xs font-mono text-slate-500">
                                  <Link
                                    href={`/tenant/${t.subdomain}`}
                                    target="_blank"
                                    className="text-rose-600 hover:underline inline-flex items-center space-x-1"
                                  >
                                    <span>{t.subdomain}</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </Link>
                                  <span>•</span>
                                  <Link href={`/tenant/${t.subdomain}/admin`} target="_blank" className="hover:underline">
                                    Admin
                                  </Link>
                                </div>
                                <div className="text-[11px] text-slate-400 mt-0.5">{t.contact?.email}</div>
                              </div>
                            </div>
                          </td>

                          <td className="px-6 py-4 text-xs min-w-[160px]">
                            <div className="flex justify-between items-center gap-2">
                              <span className="font-bold text-slate-900">
                                {t.memberCount} / {t.subscriptionState?.maxMembers || t.saasSubscription?.maxMembers || 500}
                              </span>
                              {t.subscriptionState?.isOverQuota || t.subscriptionState?.isQuotaReached ? (
                                <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold uppercase">
                                  {t.subscriptionState?.isOverQuota ? 'Over Limit' : 'Full'}
                                </span>
                              ) : (
                                <span className="text-slate-400">{quotaPct}%</span>
                              )}
                            </div>
                            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-1">
                              <div
                                className={`h-full rounded-full ${
                                  t.subscriptionState?.isOverQuota || t.subscriptionState?.isQuotaReached
                                    ? 'bg-rose-600'
                                    : 'bg-indigo-600'
                                }`}
                                style={{ width: `${quotaPct}%` }}
                              />
                            </div>
                            <div className="text-[11px] text-slate-400 mt-1">
                              {t.activeMemberCount ?? t.memberCount} active • {t.usageEventCount || 0} ledger events
                            </div>
                          </td>

                          <td className="px-6 py-4 space-y-1">
                            <select
                              disabled={t.isDeleted}
                              value={t.saasSubscription?.plan || 'trial'}
                              onChange={(e) => updateTenant(t._id, { plan: e.target.value })}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold bg-white capitalize disabled:opacity-50"
                            >
                              <option value="trial">Trial ($0/mo)</option>
                              <option value="starter">Starter ($49/mo)</option>
                              <option value="growth">Growth ($149/mo)</option>
                              <option value="enterprise">Enterprise ($399/mo)</option>
                            </select>
                            <div className="text-[11px] font-semibold text-emerald-700">
                              ${t.verifiedSaasRevenueUsd || 0} paid ({t.paidSaasInvoicesCount || 0}) • MRR $
                              {t.mrrContributionUsd || 0}
                            </div>
                            <div className="text-[10px] text-slate-400 capitalize">
                              Cycle: {t.saasSubscription?.billingCycle || 'monthly'}
                            </div>
                          </td>

                          <td className="px-6 py-4 space-y-1">
                            <select
                              disabled={t.isDeleted}
                              value={t.saasSubscription?.status || 'trialing'}
                              onChange={(e) => updateTenant(t._id, { status: e.target.value })}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold bg-white capitalize disabled:opacity-50"
                            >
                              <option value="trialing">Trialing</option>
                              <option value="active">Active</option>
                              <option value="past_due">Past Due</option>
                              <option value="expired">Expired</option>
                              <option value="canceled">Canceled</option>
                            </select>
                            <div>
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                  effStatus === 'archived'
                                    ? 'bg-slate-200 text-slate-700'
                                    : effStatus === 'expired'
                                    ? 'bg-amber-100 text-amber-800'
                                    : effStatus === 'grace_period'
                                    ? 'bg-orange-100 text-orange-800'
                                    : effStatus === 'canceled'
                                    ? 'bg-rose-100 text-rose-800'
                                    : effStatus === 'active'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                {effStatus === 'grace_period' ? 'Grace Period' : effStatus}
                              </span>
                            </div>
                          </td>

                          <td className="px-6 py-4 text-[11px] text-slate-500">
                            <div>Created: {formatShortDate(t.createdAt)}</div>
                            <div className={t.subscriptionState?.isExpired ? 'text-amber-700 font-bold' : ''}>
                              Expires: {formatShortDate(t.subscriptionState?.expiresAt || t.saasSubscription?.expiresAt)}
                            </div>
                          </td>

                          <td className="px-6 py-4 text-right space-x-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => openTenantDetail(t._id)}
                              className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 text-xs font-bold transition"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Details</span>
                            </button>
                            {t.isDeleted ? (
                              <button
                                type="button"
                                onClick={() => updateTenant(t._id, { restoreArchived: true })}
                                className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-700 hover:bg-indigo-100 text-xs font-bold transition"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>Restore</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => updateTenant(t._id, { isActive: !t.isActive })}
                                className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                                  t.isActive
                                    ? 'bg-emerald-50 text-emerald-700 hover:bg-rose-50 hover:text-rose-700'
                                    : 'bg-rose-100 text-rose-800 hover:bg-emerald-50 hover:text-emerald-700'
                                }`}
                              >
                                <Power className="w-3.5 h-3.5" />
                                <span>{t.isActive ? 'Active (Suspend)' : 'Suspended (Activate)'}</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 2: Dedicated B2B SaaS Payment Ledger */}
        {activeTab === 'payments' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-200 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">B2B SaaS Payment Ledger</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Verified platform subscription transactions scoped per tenant (B2C member receipts excluded).
                  </p>
                </div>

                {b2bSummary && (
                  <div className="flex flex-wrap gap-2 text-xs">
                    <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 font-bold">
                      Collected: ${b2bSummary.totalCollectedUsd} ({b2bSummary.paidCount})
                    </span>
                    <span className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 font-semibold">
                      Monthly: ${b2bSummary.monthlyCollectedUsd} • Yearly: ${b2bSummary.yearlyCollectedUsd}
                    </span>
                    <span className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-700 font-semibold">
                      Failed: {b2bSummary.failedCount} (${b2bSummary.failedAmountUsd})
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                <div className="relative lg:col-span-2">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    placeholder="Search receipt #, txn ref, gateway ID..."
                    value={paySearch}
                    onChange={(e) => setPaySearch(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-xs bg-slate-50"
                  />
                </div>

                <select
                  value={payTenantFilter}
                  onChange={(e) => setPayTenantFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Agencies</option>
                  {tenants.map((t) => (
                    <option key={t._id} value={t._id}>
                      {t.name} ({t.subdomain})
                    </option>
                  ))}
                </select>

                <select
                  value={payStatusFilter}
                  onChange={(e) => setPayStatusFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Statuses</option>
                  <option value="paid">Paid</option>
                  <option value="created">Pending / Created</option>
                  <option value="failed">Failed</option>
                  <option value="refunded">Refunded</option>
                </select>

                <select
                  value={payCycleFilter}
                  onChange={(e) => setPayCycleFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Billing Cycles</option>
                  <option value="monthly">Monthly</option>
                  <option value="yearly">Yearly</option>
                </select>

                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={payStartDate}
                    onChange={(e) => setPayStartDate(e.target.value)}
                    aria-label="Ledger start date"
                    className="w-1/2 px-2 py-2 rounded-xl border border-slate-300 text-[11px] bg-white"
                  />
                  <input
                    type="date"
                    value={payEndDate}
                    onChange={(e) => setPayEndDate(e.target.value)}
                    aria-label="Ledger end date"
                    className="w-1/2 px-2 py-2 rounded-xl border border-slate-300 text-[11px] bg-white"
                  />
                </div>
              </div>
            </div>

            {payError && (
              <div className="px-6 py-3 bg-rose-50 border-b border-rose-200 text-rose-700 text-xs font-semibold">
                {payError}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-400 uppercase font-bold tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-6 py-3.5">Date</th>
                    <th className="px-6 py-3.5">Agency</th>
                    <th className="px-6 py-3.5">Reference &amp; Receipt</th>
                    <th className="px-6 py-3.5">Gateway</th>
                    <th className="px-6 py-3.5">Plan &amp; Cycle</th>
                    <th className="px-6 py-3.5">Amount</th>
                    <th className="px-6 py-3.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payLoading ? (
                    <tr>
                      <td colSpan={7} className="px-6 py-10 text-center text-slate-400">
                        Loading B2B payment ledger...
                      </td>
                    </tr>
                  ) : b2bPayments.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-6 py-10 text-center text-slate-400">
                        No B2B SaaS payment records match these filters.
                      </td>
                    </tr>
                  ) : (
                    b2bPayments.map((p) => (
                      <tr key={p._id} className="hover:bg-slate-50">
                        <td className="px-6 py-3 font-mono whitespace-nowrap">
                          {formatDateTime(p.paidAt || p.createdAt)}
                        </td>
                        <td className="px-6 py-3">
                          <div className="font-bold text-slate-800">{p.tenant?.name || 'Unknown Tenant'}</div>
                          <div className="font-mono text-slate-400">{p.tenant?.subdomain || '—'}</div>
                        </td>
                        <td className="px-6 py-3 font-mono">
                          <div className="text-slate-800 font-semibold">{p.receiptNumber || '—'}</div>
                          <div className="text-[11px] text-slate-400">{p.gatewayPaymentId || p.transactionRef}</div>
                        </td>
                        <td className="px-6 py-3 uppercase font-semibold">
                          {p.provider} <span className="text-slate-400">({p.gatewayMode})</span>
                        </td>
                        <td className="px-6 py-3 capitalize">
                          <span className="font-semibold text-slate-800">{p.saasPlan || p.planName}</span>
                          <span className="ml-1.5 px-2 py-0.5 rounded bg-slate-100 text-[10px] font-bold">
                            {p.billingCycle || 'monthly'}
                          </span>
                        </td>
                        <td className="px-6 py-3 font-bold text-slate-900">
                          {p.currency || 'USD'} {p.amount}
                        </td>
                        <td className="px-6 py-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              p.status === 'paid'
                                ? 'bg-emerald-100 text-emerald-700'
                                : p.status === 'failed'
                                ? 'bg-rose-100 text-rose-700'
                                : p.status === 'refunded'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {p.status}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>
                Showing page {b2bPagination.page} of {b2bPagination.totalPages} ({b2bPagination.total} total)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={b2bPagination.page <= 1 || payLoading}
                  onClick={() => loadB2bPayments(b2bPagination.page - 1)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={b2bPagination.page >= b2bPagination.totalPages || payLoading}
                  onClick={() => loadB2bPayments(b2bPagination.page + 1)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab 3: Usage Ledger */}
        {activeTab === 'ledger' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-200 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Tenant Usage Ledger</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Deduplicated, tenant-isolated audit trail of onboarding, registrations, unlocks, KYC, and verified payments.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={ledgerTenantFilter}
                  onChange={(e) => setLedgerTenantFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Agencies</option>
                  {tenants.map((t) => (
                    <option key={t._id} value={t._id}>
                      {t.name} ({t.subdomain})
                    </option>
                  ))}
                </select>

                <select
                  value={ledgerEventFilter}
                  onChange={(e) => setLedgerEventFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Event Types</option>
                  {ledgerEventTypes.map((et) => (
                    <option key={et} value={et}>
                      {et}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {ledgerSummary.length > 0 && (
              <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap gap-2">
                {ledgerSummary.map((s) => (
                  <span
                    key={s.eventType}
                    className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-semibold text-slate-700"
                  >
                    {s.eventType}: <strong>{s.eventsCount}</strong> (qty {s.totalQuantity})
                  </span>
                ))}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-400 uppercase font-bold tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-6 py-3.5">Timestamp</th>
                    <th className="px-6 py-3.5">Agency</th>
                    <th className="px-6 py-3.5">Event Type</th>
                    <th className="px-6 py-3.5">Quantity</th>
                    <th className="px-6 py-3.5">Reference ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ledgerLoading ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-10 text-center text-slate-400">
                        Loading usage ledger...
                      </td>
                    </tr>
                  ) : ledgerEntries.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-10 text-center text-slate-400">
                        No usage ledger events recorded for this filter.
                      </td>
                    </tr>
                  ) : (
                    ledgerEntries.map((entry) => (
                      <tr key={entry._id} className="hover:bg-slate-50">
                        <td className="px-6 py-3 font-mono whitespace-nowrap">{formatDateTime(entry.occurredAt)}</td>
                        <td className="px-6 py-3">
                          <span className="font-bold text-slate-800">{entry.tenantId?.name || 'Agency'}</span>
                          <span className="ml-1.5 font-mono text-slate-400">{entry.tenantId?.subdomain}</span>
                        </td>
                        <td className="px-6 py-3">
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 font-mono font-semibold text-slate-700">
                            {entry.eventType}
                          </span>
                        </td>
                        <td className="px-6 py-3 font-bold text-slate-900">
                          {entry.quantity} {entry.unit}
                        </td>
                        <td className="px-6 py-3 font-mono text-slate-500">{entry.referenceId}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 4: Super Admin Audit Logs */}
        {activeTab === 'audit' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Super Admin Governance Audit Logs</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Tamper-evident record of suspensions, reactivations, archives, plan updates, and password reset events.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={auditTenantFilter}
                  onChange={(e) => setAuditTenantFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Agencies</option>
                  {tenants.map((t) => (
                    <option key={t._id} value={t._id}>
                      {t.name} ({t.subdomain})
                    </option>
                  ))}
                </select>

                <select
                  value={auditActionFilter}
                  onChange={(e) => setAuditActionFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">All Actions</option>
                  {auditActions.map((act) => (
                    <option key={act} value={act}>
                      {act}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {auditError && (
              <div className="px-6 py-3 bg-rose-50 border-b border-rose-200 text-rose-700 text-xs font-semibold">
                {auditError}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-400 uppercase font-bold tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-6 py-3.5">Timestamp</th>
                    <th className="px-6 py-3.5">Actor</th>
                    <th className="px-6 py-3.5">Action</th>
                    <th className="px-6 py-3.5">Agency</th>
                    <th className="px-6 py-3.5">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLoading ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-10 text-center text-slate-400">
                        Loading audit logs...
                      </td>
                    </tr>
                  ) : auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-10 text-center text-slate-400">
                        No audit log events recorded for this filter.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log._id} className="hover:bg-slate-50">
                        <td className="px-6 py-3 font-mono whitespace-nowrap">{formatDateTime(log.createdAt)}</td>
                        <td className="px-6 py-3 font-mono text-slate-700">{log.actorEmail}</td>
                        <td className="px-6 py-3">
                          <span className="px-2 py-0.5 rounded bg-slate-100 font-mono font-semibold text-slate-800">
                            {log.action}
                          </span>
                        </td>
                        <td className="px-6 py-3">
                          <span className="font-bold text-slate-800">{log.tenantId?.name || 'Agency'}</span>
                          <span className="ml-1.5 font-mono text-slate-400">{log.tenantId?.subdomain}</span>
                        </td>
                        <td className="px-6 py-3 text-slate-700">{log.summary}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>
                Page {auditPagination.page} of {auditPagination.totalPages} ({auditPagination.total} total)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={auditPagination.page <= 1 || auditLoading}
                  onClick={() => loadAuditLogs(auditPagination.page - 1)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={auditPagination.page >= auditPagination.totalPages || auditLoading}
                  onClick={() => loadAuditLogs(auditPagination.page + 1)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Individual Agency Detail Modal */}
      {(detailLoading || tenantDetail) && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200">
            {detailLoading ? (
              <div className="p-16 text-center text-sm text-slate-500">Loading agency details...</div>
            ) : (
              tenantDetail && (
                <div className="p-6 sm:p-8 space-y-6">
                  <div className="flex items-start justify-between border-b border-slate-200 pb-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-xl font-black text-slate-900">{tenantDetail.tenant.name}</h3>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase ${
                            tenantDetail.tenant.isDeleted
                              ? 'bg-slate-200 text-slate-800'
                              : tenantDetail.tenant.isActive
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {tenantDetail.tenant.isDeleted
                            ? 'Archived'
                            : tenantDetail.tenant.isActive
                            ? 'Portal Active'
                            : 'Portal Suspended'}
                        </span>
                      </div>
                      <p className="text-xs font-mono text-slate-500 mt-1">
                        {tenantDetail.tenant.subdomain} • {tenantDetail.tenant.contact?.email} • Created{' '}
                        {formatShortDate(tenantDetail.tenant.createdAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTenantDetail(null)}
                      className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Subscription & Quota Breakdown */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                      <div className="text-xs font-bold uppercase text-slate-400 flex items-center space-x-1">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>Subscription</span>
                      </div>
                      <div className="text-base font-bold text-slate-900 capitalize">
                        {tenantDetail.tenant.subscriptionState.plan} ({tenantDetail.tenant.subscriptionState.effectiveStatus})
                      </div>
                      <div className="text-xs text-slate-500">
                        Cycle: {tenantDetail.tenant.saasSubscription?.billingCycle || 'monthly'}
                      </div>
                      <div className="text-xs text-slate-500">
                        Start: {formatShortDate(tenantDetail.tenant.subscriptionState.startedAt)}
                      </div>
                      <div className="text-xs text-slate-500">
                        Expiry: {formatShortDate(tenantDetail.tenant.subscriptionState.expiresAt)}
                      </div>
                    </div>

                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                      <div className="text-xs font-bold uppercase text-slate-400 flex items-center justify-between">
                        <span className="flex items-center space-x-1">
                          <Users className="w-3.5 h-3.5" />
                          <span>Members &amp; Quota</span>
                        </span>
                        {(tenantDetail.tenant.subscriptionState?.isOverQuota ||
                          tenantDetail.tenant.subscriptionState?.isQuotaReached) && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold">
                            {tenantDetail.tenant.subscriptionState?.isOverQuota ? 'OVER LIMIT' : 'QUOTA FULL'}
                          </span>
                        )}
                      </div>
                      <div className="text-base font-bold text-slate-900">
                        {tenantDetail.memberBreakdown.totalMembers} / {tenantDetail.tenant.subscriptionState.maxMembers} (
                        {tenantDetail.tenant.subscriptionState.quotaUsagePct}%)
                      </div>
                      <div className="text-xs text-slate-500">
                        Active: {tenantDetail.memberBreakdown.activeMembers} • Suspended:{' '}
                        {tenantDetail.memberBreakdown.suspendedMembers}
                      </div>
                      <div className="text-xs text-slate-500">
                        Verified KYC: {tenantDetail.memberBreakdown.verifiedMembers} • Pending:{' '}
                        {tenantDetail.memberBreakdown.pendingKycMembers}
                      </div>
                      {!tenantDetail.tenant.isDeleted && (
                        <div className="flex items-center gap-2 pt-1">
                          <input
                            type="number"
                            min="1"
                            value={quotaInput}
                            onChange={(e) => setQuotaInput(e.target.value)}
                            className="w-24 px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-semibold bg-white"
                            aria-label="Member limit override"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const parsed = Math.floor(Number(quotaInput));
                              if (Number.isFinite(parsed) && parsed > 0) {
                                updateTenant(tenantDetail.tenant._id, { maxMembers: parsed });
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-bold hover:bg-slate-800"
                          >
                            Save Limit
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="p-4 rounded-2xl bg-slate-900 text-white space-y-1">
                      <div className="text-xs font-bold uppercase text-slate-300 flex items-center space-x-1">
                        <Receipt className="w-3.5 h-3.5" />
                        <span>Verified B2B SaaS Revenue</span>
                      </div>
                      <div className="text-2xl font-black">${tenantDetail.revenue.verifiedSaasRevenueUsd}</div>
                      <div className="text-xs text-slate-300">
                        {tenantDetail.revenue.verifiedSaasInvoicesCount} paid invoices (Mo: $
                        {tenantDetail.revenue.monthlyCollectedUsd || 0} / Yr: $
                        {tenantDetail.revenue.yearlyCollectedUsd || 0})
                      </div>
                      <div className="text-xs text-slate-400">
                        Failed B2B: {tenantDetail.revenue.failedSaasCount || 0} •{' '}
                        {tenantDetail.memberBreakdown.interestCount} interests
                      </div>
                    </div>
                  </div>

                  {/* Agency Admins & Secure Password Reset Initiation */}
                  <div className="border border-slate-200 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold uppercase text-slate-500 flex items-center space-x-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-indigo-600" />
                        <span>Agency Administrators &amp; Password Recovery</span>
                      </h4>
                    </div>
                    {(tenantDetail.admins || []).length === 0 ? (
                      <p className="text-xs text-slate-400">No tenant administrators found for this agency.</p>
                    ) : (
                      <div className="space-y-2">
                        {tenantDetail.admins.map((adm) => (
                          <div
                            key={adm._id}
                            className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs"
                          >
                            <div>
                              <span className="font-bold text-slate-900">
                                {adm.personal?.firstName} {adm.personal?.lastName}
                              </span>
                              <span className="ml-2 font-mono text-slate-600">{adm.email}</span>
                              <span className="ml-2 uppercase text-[10px] px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 font-bold">
                                {adm.status}
                              </span>
                            </div>
                            <button
                              type="button"
                              disabled={
                                tenantDetail.tenant.isDeleted ||
                                adm.status !== 'active' ||
                                resetBusyAdminId === adm._id
                              }
                              onClick={() => handleInitiateAdminReset(tenantDetail.tenant._id, adm._id)}
                              className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-[11px] font-bold hover:bg-indigo-700 disabled:opacity-40 transition"
                            >
                              {resetBusyAdminId === adm._id ? 'Sending Reset...' : 'Initiate Password Reset'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Usage Summary, Recent Payments & Audit Logs */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="border border-slate-200 rounded-2xl p-4">
                      <h4 className="text-xs font-bold uppercase text-slate-500 mb-3">Recent Payment Records</h4>
                      {(tenantDetail.payments || []).length === 0 ? (
                        <p className="text-xs text-slate-400">No payment records for this agency.</p>
                      ) : (
                        <div className="space-y-2 max-h-48 overflow-y-auto">
                          {tenantDetail.payments.map((p) => (
                            <div key={p._id} className="flex items-center justify-between text-xs border-b border-slate-100 pb-1.5">
                              <div>
                                <div className="font-semibold text-slate-800">{p.planName}</div>
                                <div className="text-[11px] font-mono text-slate-400">
                                  {p.billingScope} • {p.billingCycle || 'monthly'} •{' '}
                                  {formatShortDate(p.paidAt || p.createdAt)}
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="font-bold text-slate-900">
                                  {p.currency} {p.amount}
                                </div>
                                <span
                                  className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                                    p.status === 'paid'
                                      ? 'bg-emerald-100 text-emerald-700'
                                      : p.status === 'failed'
                                      ? 'bg-rose-100 text-rose-700'
                                      : 'bg-slate-100 text-slate-500'
                                  }`}
                                >
                                  {p.status}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="border border-slate-200 rounded-2xl p-4">
                      <h4 className="text-xs font-bold uppercase text-slate-500 mb-3">Recent Admin Audit Events</h4>
                      {(tenantDetail.auditLogs || []).length === 0 ? (
                        <p className="text-xs text-slate-400">No administrative actions audited yet.</p>
                      ) : (
                        <div className="space-y-2 max-h-48 overflow-y-auto">
                          {tenantDetail.auditLogs.map((log) => (
                            <div key={log._id} className="text-xs border-b border-slate-100 pb-1.5">
                              <div className="flex justify-between items-center">
                                <span className="font-mono font-semibold text-slate-800">{log.action}</span>
                                <span className="text-[10px] text-slate-400">{formatDateTime(log.createdAt)}</span>
                              </div>
                              <div className="text-[11px] text-slate-600 mt-0.5">{log.summary}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Safe Soft-Archive / Restore Controls */}
                  <div className="border border-rose-200 bg-rose-50/60 rounded-2xl p-4 space-y-3">
                    {tenantDetail.tenant.isDeleted ? (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-xs font-bold uppercase text-slate-700 flex items-center space-x-1.5">
                            <Archive className="w-4 h-4 text-slate-600" />
                            <span>Tenant Soft-Archived ({formatShortDate(tenantDetail.tenant.deletedAt)})</span>
                          </div>
                          <p className="text-xs text-slate-600 mt-0.5">
                            Reason: {tenantDetail.tenant.archiveReason || 'Archived'} • Historical member &amp; payment data preserved.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => updateTenant(tenantDetail.tenant._id, { restoreArchived: true })}
                          className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 inline-flex items-center space-x-1.5"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Restore Archived Agency</span>
                        </button>
                      </div>
                    ) : (
                      <>
                        <div>
                          <h4 className="text-xs font-bold uppercase text-rose-800 flex items-center space-x-1.5">
                            <Archive className="w-4 h-4" />
                            <span>Safe Soft-Delete / Archive Portal</span>
                          </h4>
                          <p className="text-[11px] text-rose-700 mt-0.5">
                            Disables portal login &amp; cancels active subscription while preserving all member and payment history for compliance.
                          </p>
                        </div>
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            placeholder={`Type '${tenantDetail.tenant.subdomain}' to confirm`}
                            value={archiveConfirmInput}
                            onChange={(e) => setArchiveConfirmInput(e.target.value)}
                            className="sm:w-56 px-3 py-2 rounded-xl border border-rose-300 text-xs bg-white"
                          />
                          <input
                            type="text"
                            placeholder="Archive reason (optional)"
                            value={archiveReasonInput}
                            onChange={(e) => setArchiveReasonInput(e.target.value)}
                            className="flex-1 px-3 py-2 rounded-xl border border-rose-300 text-xs bg-white"
                          />
                          <button
                            type="button"
                            disabled={
                              archivingBusy ||
                              archiveConfirmInput.trim().toLowerCase() !==
                                String(tenantDetail.tenant.subdomain || '').toLowerCase()
                            }
                            onClick={handleArchiveTenant}
                            className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-40 transition shrink-0"
                          >
                            {archivingBusy ? 'Archiving...' : 'Archive Tenant'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
