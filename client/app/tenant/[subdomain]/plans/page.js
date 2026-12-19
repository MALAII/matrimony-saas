'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Crown,
  CheckCircle2,
  CreditCard,
  ShieldCheck,
  Receipt,
  Printer,
  Lock,
  Sparkles,
  ArrowRight,
  X
} from 'lucide-react';
import TenantHeader from '../../../../components/TenantHeader';
import PortalUnavailable from '../../../../components/PortalUnavailable';
import { apiRequest, getAuthSession, setAuthSession } from '../../../../lib/api';
import { openRazorpayCheckout } from '../../../../lib/payments';

const GATEWAY_OPTIONS = [
  { id: 'razorpay', label: 'Razorpay (UPI / Cards / NetBanking)' },
  { id: 'stripe', label: 'Stripe Global Checkout' },
  { id: 'demo_checkout', label: 'Instant Sandbox Card' }
];

export default function TenantPlansBillingPage({ params }) {
  const { subdomain } = params;
  const [tenant, setTenant] = useState(null);
  const [user, setUser] = useState(null);
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedProvider, setSelectedProvider] = useState('razorpay');
  const [creatingPlan, setCreatingPlan] = useState(null);
  const [pendingOrder, setPendingOrder] = useState(null);
  const [confirmingOrder, setConfirmingOrder] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState(null);
  const [statusMsg, setStatusMsg] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [portalError, setPortalError] = useState(null);
  const [authTrigger, setAuthTrigger] = useState({ open: false, mode: 'login', seq: 0 });

  const loadBillingData = useCallback(async () => {
    try {
      const tenantData = await apiRequest(`/api/tenants/config/${subdomain}`);
      setTenant(tenantData.tenant);
      setPortalError(null);

      const configuredProvider = tenantData.tenant?.config?.paymentGateway?.provider;
      if (configuredProvider && configuredProvider !== 'none') {
        setSelectedProvider(configuredProvider);
      }

      const { token } = getAuthSession(subdomain);
      if (token) {
        const [meData, paymentsData] = await Promise.all([
          apiRequest('/api/auth/me', { subdomain, token }),
          apiRequest('/api/users/membership/payments', { subdomain, token })
        ]);
        setUser(meData.user);
        setPayments(paymentsData.payments || []);
      } else {
        setUser(null);
        setPayments([]);
      }
    } catch (err) {
      if (
        err.status === 404 ||
        ['SUBSCRIPTION_EXPIRED', 'TENANT_SUSPENDED', 'SUBSCRIPTION_CANCELED'].includes(err.code)
      ) {
        setPortalError(err);
      } else if (err.status === 401) {
        setUser(null);
        setPayments([]);
      } else {
        setErrorMsg(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [subdomain]);

  useEffect(() => {
    loadBillingData();
  }, [loadBillingData]);

  // Handle Stripe return callback query params if redirected from Stripe Hosted Checkout
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const urlParams = new URLSearchParams(window.location.search);
    const payStatus = urlParams.get('payment_status');
    const sessionId = urlParams.get('session_id');
    const { token } = getAuthSession(subdomain);

    if (payStatus === 'success' && sessionId && token) {
      (async () => {
        try {
          const data = await apiRequest('/api/users/membership/verify-payment', {
            subdomain,
            token,
            method: 'POST',
            body: { orderId: sessionId }
          });
          if (data.user) setAuthSession(subdomain, token, data.user);
          setStatusMsg(data.message);
          setSelectedReceipt(data.payment || null);
          window.history.replaceState({}, '', window.location.pathname);
          await loadBillingData();
        } catch (err) {
          setErrorMsg(err.message);
        }
      })();
    } else if (payStatus === 'canceled') {
      setErrorMsg('Payment checkout was canceled before completion.');
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [subdomain, loadBillingData]);

  const handleStartOrder = async (planType) => {
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }

    setCreatingPlan(planType);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const data = await apiRequest('/api/users/membership/create-order', {
        subdomain,
        method: 'POST',
        body: { planType, provider: selectedProvider }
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
          user,
          themeColor: tenant?.branding?.colors?.primary || '#E11D48'
        });
        const verifyRes = await apiRequest('/api/users/membership/verify-payment', {
          subdomain,
          method: 'POST',
          body: {
            orderId: rzpRes.razorpay_order_id,
            paymentId: rzpRes.razorpay_payment_id,
            signature: rzpRes.razorpay_signature
          }
        });
        if (verifyRes.user) {
          setAuthSession(subdomain, token, verifyRes.user);
        }
        setStatusMsg(`${verifyRes.message} Receipt: ${verifyRes.payment?.receiptNumber || verifyRes.payment?.transactionRef}`);
        setSelectedReceipt(verifyRes.payment || null);
        await loadBillingData();
        return;
      }

      setPendingOrder(order);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setCreatingPlan(null);
    }
  };

  const handleConfirmSandboxPayment = async () => {
    if (!pendingOrder) return;
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setPendingOrder(null);
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }

    setConfirmingOrder(true);
    setErrorMsg(null);
    try {
      const paymentId = `pay_${pendingOrder.provider}_${Date.now().toString(36)}`;
      const data = await apiRequest('/api/users/membership/verify-payment', {
        subdomain,
        method: 'POST',
        body: {
          orderId: pendingOrder.orderId,
          paymentId,
          sandboxConfirmToken: pendingOrder.sandboxConfirmToken
        }
      });

      if (data.user) {
        setAuthSession(subdomain, token, data.user);
      }
      setPendingOrder(null);
      setStatusMsg(`${data.message} Receipt: ${data.payment?.receiptNumber || data.payment?.transactionRef}`);
      setSelectedReceipt(data.payment || null);
      await loadBillingData();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setConfirmingOrder(false);
    }
  };

  const primaryColor = tenant?.branding?.colors?.primary || '#E11D48';
  const currency = tenant?.config?.currency || 'INR';
  const currencySymbol = currency === 'INR' ? '₹' : currency === 'USD' ? '$' : `${currency} `;
  const plans = tenant?.membershipPlans || [];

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
        onAuthChange={() => loadBillingData()}
      />

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-10">
        {/* Hero / Current Subscription Banner */}
        <section className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div>
            <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-bold uppercase tracking-wide mb-3">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Verified Contact Credits &amp; Priority Matchmaking</span>
            </div>
            <h1 className="text-3xl font-extrabold text-slate-900">
              Membership Plans &amp; Billing
            </h1>
            <p className="text-sm text-slate-600 mt-1.5 max-w-2xl">
              Upgrade your {tenant?.name || subdomain} account to unlock verified family phone numbers, highlight your profile, and receive downloadable payment receipts.
            </p>
          </div>

          {user ? (
            <div className="bg-slate-900 text-white rounded-2xl p-5 min-w-[260px] shrink-0 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400 uppercase font-bold">Active Tier</span>
                <span className="px-2.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-xs font-black uppercase">
                  {user.membership?.planType || 'free'}
                </span>
              </div>
              <div className="text-2xl font-black">
                {user.membership?.contactsRemaining || 0} Credits Left
              </div>
              <p className="text-xs text-slate-300">
                {user.membership?.expiresAt
                  ? `Valid until ${new Date(user.membership.expiresAt).toLocaleDateString()}`
                  : 'Free starter account'}
              </p>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAuthTrigger({ open: true, mode: 'login', seq: Date.now() })}
              className="px-6 py-3 rounded-2xl text-white font-bold text-sm shadow flex items-center space-x-2 shrink-0"
              style={{ backgroundColor: primaryColor }}
            >
              <Lock className="w-4 h-4" />
              <span>Sign In to Upgrade</span>
            </button>
          )}
        </section>

        {statusMsg && (
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center space-x-2">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span className="font-semibold">{statusMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-semibold">
            {errorMsg}
          </div>
        )}

        {/* Gateway Selector */}
        <section className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <h2 className="text-xl font-bold text-slate-900">Choose a Membership Plan</h2>
            <div className="flex items-center space-x-2 bg-white border border-slate-200 rounded-xl px-3 py-2 shadow-sm">
              <CreditCard className="w-4 h-4 text-slate-500 shrink-0" />
              <label className="text-xs font-bold text-slate-600 shrink-0">Gateway:</label>
              <select
                value={selectedProvider}
                onChange={(e) => setSelectedProvider(e.target.value)}
                className="text-xs font-semibold text-slate-900 bg-transparent focus:outline-none"
              >
                {GATEWAY_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {plans.map((plan) => (
              <div
                key={plan.planType}
                className={`bg-white rounded-3xl p-7 border flex flex-col justify-between transition ${
                  plan.isPopular
                    ? 'border-2 shadow-xl ring-1 ring-black/5'
                    : 'border-slate-200 shadow-sm'
                }`}
                style={plan.isPopular ? { borderColor: primaryColor } : undefined}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xl font-extrabold text-slate-900 flex items-center space-x-2">
                      <Crown className="w-5 h-5" style={{ color: primaryColor }} />
                      <span>{plan.name}</span>
                    </h3>
                    {plan.isPopular && (
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase text-white"
                        style={{ backgroundColor: primaryColor }}
                      >
                        Most Popular
                      </span>
                    )}
                  </div>

                  <div className="mt-4 flex items-baseline space-x-1">
                    <span className="text-3xl font-black text-slate-900">
                      {currencySymbol}
                      {Number(plan.price || 0).toLocaleString()}
                    </span>
                    <span className="text-xs text-slate-500 font-semibold">
                      / {plan.durationDays} days
                    </span>
                  </div>

                  <p className="mt-2 text-xs font-bold text-slate-600">
                    Includes {plan.contactLimit} verified contact unlock credits
                  </p>

                  <ul className="mt-5 space-y-2.5 text-sm text-slate-600">
                    {(plan.features || []).map((feat, idx) => (
                      <li key={idx} className="flex items-start space-x-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  disabled={creatingPlan === plan.planType}
                  onClick={() => handleStartOrder(plan.planType)}
                  className={`mt-7 w-full py-3 rounded-xl font-bold text-sm text-white shadow hover:opacity-90 transition flex items-center justify-center space-x-2 disabled:opacity-50 ${
                    plan.isPopular ? '' : 'bg-slate-900'
                  }`}
                  style={plan.isPopular ? { backgroundColor: primaryColor } : undefined}
                >
                  <span>
                    {creatingPlan === plan.planType
                      ? 'Creating Order...'
                      : `Upgrade to ${plan.name}`}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* Payment History & Receipts */}
        {user && (
          <section className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center space-x-2">
                <Receipt className="w-5 h-5" style={{ color: primaryColor }} />
                <div>
                  <h2 className="text-lg font-bold text-slate-900">Payment History &amp; Receipts</h2>
                  <p className="text-xs text-slate-500">
                    Verified transactions and downloadable GST/tax-ready order receipts.
                  </p>
                </div>
              </div>
              <Link
                href={`/tenant/${subdomain}/dashboard`}
                className="text-xs font-bold hover:underline"
                style={{ color: primaryColor }}
              >
                Back to Dashboard &rarr;
              </Link>
            </div>

            {payments.length === 0 ? (
              <div className="p-10 text-center text-slate-500 text-sm">
                No membership transactions recorded yet. Choose any plan above to upgrade your account.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 text-slate-500 uppercase font-bold border-b border-slate-200">
                    <tr>
                      <th className="px-6 py-3.5">Date</th>
                      <th className="px-6 py-3.5">Receipt</th>
                      <th className="px-6 py-3.5">Plan &amp; Credits</th>
                      <th className="px-6 py-3.5">Gateway</th>
                      <th className="px-6 py-3.5">Amount</th>
                      <th className="px-6 py-3.5">Status</th>
                      <th className="px-6 py-3.5 text-right">Invoice</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {payments.map((pay) => (
                      <tr key={pay._id} className="hover:bg-slate-50 transition">
                        <td className="px-6 py-3.5">
                          {new Date(pay.paidAt || pay.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-6 py-3.5 font-mono font-semibold text-slate-800">
                          {pay.receiptNumber || pay.transactionRef}
                        </td>
                        <td className="px-6 py-3.5">
                          <span className="font-bold text-slate-900">{pay.planName}</span>{' '}
                          <span className="text-slate-500">(+{pay.contactCreditsAdded} credits)</span>
                        </td>
                        <td className="px-6 py-3.5 uppercase">
                          {pay.provider}
                          {pay.gatewayMode ? ` • ${pay.gatewayMode}` : ''}
                        </td>
                        <td className="px-6 py-3.5 font-bold text-slate-900">
                          {pay.currency} {Number(pay.amount || 0).toLocaleString()}
                        </td>
                        <td className="px-6 py-3.5">
                          <span
                            className={`px-2.5 py-0.5 rounded-full font-bold uppercase text-[10px] ${
                              pay.status === 'paid'
                                ? 'bg-emerald-100 text-emerald-700'
                                : pay.status === 'created'
                                  ? 'bg-amber-100 text-amber-700'
                                  : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {pay.status}
                          </span>
                        </td>
                        <td className="px-6 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedReceipt(pay)}
                            className="px-3 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 font-bold text-slate-700"
                          >
                            View Receipt
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>

      {/* Gateway Sandbox Order Confirmation Modal */}
      {pendingOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-7 shadow-2xl space-y-5">
            <div className="flex items-start justify-between">
              <div>
                <span className="inline-block px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[10px] font-black uppercase tracking-wide">
                  {pendingOrder.provider} &bull; {pendingOrder.mode} checkout
                </span>
                <h3 className="text-xl font-extrabold text-slate-900 mt-1.5">
                  Authorize Payment Order
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPendingOrder(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Order ID</span>
                <span className="font-mono font-bold text-slate-800">{pendingOrder.orderId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Membership Plan</span>
                <span className="font-bold text-slate-900">{pendingOrder.plan?.name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Contact Credits</span>
                <span className="font-bold text-emerald-700">+{pendingOrder.plan?.contactLimit} Unlocks</span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-200 text-sm">
                <span className="font-bold text-slate-700">Total Payable</span>
                <span className="font-black text-slate-900">
                  {pendingOrder.currency} {Number(pendingOrder.amount || 0).toLocaleString()}
                </span>
              </div>
            </div>

            <p className="text-xs text-slate-500 leading-relaxed">
              Verified locally with HMAC order token authorization. Set <code className="font-mono">RAZORPAY_KEY_ID</code> / <code className="font-mono">STRIPE_SECRET_KEY</code> in server environment variables to process live gateway charges.
            </p>

            <div className="flex space-x-3">
              <button
                type="button"
                onClick={() => setPendingOrder(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmingOrder}
                onClick={handleConfirmSandboxPayment}
                className="flex-1 py-2.5 rounded-xl text-white font-bold text-sm shadow hover:opacity-90 disabled:opacity-50"
                style={{ backgroundColor: primaryColor }}
              >
                {confirmingOrder ? 'Verifying...' : 'Confirm Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable Invoice Receipt Modal */}
      {selectedReceipt && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-7 shadow-2xl space-y-5">
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div>
                <div className="flex items-center space-x-2 text-emerald-700 font-bold text-xs uppercase">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Official Payment Receipt</span>
                </div>
                <h3 className="text-lg font-extrabold text-slate-900 mt-1">
                  {tenant?.name || subdomain}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                className="text-slate-400 hover:text-slate-700 print:hidden"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Receipt Number</span>
                <span className="font-mono font-bold text-slate-900">
                  {selectedReceipt.receiptNumber || selectedReceipt.transactionRef}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Transaction Ref</span>
                <span className="font-mono text-slate-700">{selectedReceipt.transactionRef}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Member</span>
                <span className="font-semibold text-slate-900">
                  {user?.personal?.firstName} {user?.personal?.lastName} ({user?.email})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Plan Purchased</span>
                <span className="font-bold text-slate-900">
                  {selectedReceipt.planName} ({selectedReceipt.durationDays} Days)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Contact Credits Added</span>
                <span className="font-bold text-emerald-700">+{selectedReceipt.contactCreditsAdded}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Payment Gateway</span>
                <span className="uppercase font-semibold text-slate-800">
                  {selectedReceipt.provider} ({selectedReceipt.gatewayMode || 'sandbox'})
                </span>
              </div>
              <div className="flex justify-between pt-3 border-t border-slate-200 text-sm">
                <span className="font-bold text-slate-700">Amount Paid</span>
                <span className="font-black text-slate-900">
                  {selectedReceipt.currency} {Number(selectedReceipt.amount || 0).toLocaleString()}
                </span>
              </div>
            </div>

            <div className="flex space-x-3 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs flex items-center justify-center space-x-1.5 hover:bg-slate-50"
              >
                <Printer className="w-4 h-4" />
                <span>Print Receipt</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                className="flex-1 py-2.5 rounded-xl text-white font-bold text-xs"
                style={{ backgroundColor: primaryColor }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
