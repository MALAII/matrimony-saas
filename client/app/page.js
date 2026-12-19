'use client';

import React, { useState } from 'react';
import { Heart, ShieldCheck, Sparkles, Building2, Globe, Users, ArrowRight, CheckCircle2 } from 'lucide-react';
import { apiRequest, setAuthSession } from '../lib/api';

export default function SaaSPlatformLanding() {
  const [formData, setFormData] = useState({
    companyName: '',
    subdomain: '',
    adminEmail: '',
    adminPhone: '',
    adminPassword: '',
    tagline: ''
  });
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const data = await apiRequest('/api/tenants/onboard', {
        method: 'POST',
        body: formData
      });

      if (data.adminToken && data.tenant?.subdomain) {
        setAuthSession(data.tenant.subdomain, data.adminToken, {
          role: 'tenant_admin',
          email: formData.adminEmail,
          personal: { firstName: 'Admin', lastName: data.tenant.name }
        });
      }

      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      {/* Navigation Header */}
      <header className="border-b bg-white sticky top-0 z-50 shadow-sm">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-rose-500 to-indigo-600 flex items-center justify-center text-white shadow-md">
              <Heart className="w-6 h-6 fill-white" />
            </div>
            <span className="text-xl font-bold bg-gradient-to-r from-rose-600 to-indigo-600 bg-clip-text text-transparent">
              MatrimonyCloud SaaS
            </span>
          </div>

          <div className="flex items-center space-x-3">
            <a href="/super-admin" className="px-4 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition shadow">
              Super Admin
            </a>
            <a href="#onboard" className="px-5 py-2.5 rounded-lg bg-rose-600 text-white font-medium hover:bg-rose-700 transition shadow">
              Launch Your Portal
            </a>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="py-20 px-6 max-w-7xl mx-auto text-center">
        <div className="inline-flex items-center space-x-2 px-4 py-1.5 rounded-full bg-rose-100 text-rose-700 text-sm font-semibold mb-6">
          <Sparkles className="w-4 h-4" />
          <span>The "Shopify for Matrimony & Matchmaking"</span>
        </div>

        <h1 className="text-5xl md:text-6xl font-extrabold tracking-tight text-slate-900 max-w-4xl mx-auto leading-tight">
          Launch Your Own Branded <span className="text-rose-600">Matrimony Business</span> in 60 Seconds
        </h1>

        <p className="mt-6 text-xl text-slate-600 max-w-2xl mx-auto">
          Complete white-label SaaS engine with custom subdomains, multi-step profile builder, intelligent matchmaking, real-time chat, and automated B2C subscription billing.
        </p>

        {/* Features Grid */}
        <div className="mt-16 grid grid-cols-1 md:grid-cols-3 gap-8 text-left">
          <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-200">
            <div className="w-12 h-12 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center mb-4">
              <Globe className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Dedicated Subdomains</h3>
            <p className="mt-2 text-sm text-slate-600">
              Your clients get their own instant URL like <code className="text-rose-600 font-mono">royal.matrimonycloud.com</code> with custom colors, logos, and taglines.
            </p>
          </div>

          <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-200">
            <div className="w-12 h-12 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center mb-4">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Privacy & KYC Verification</h3>
            <p className="mt-2 text-sm text-slate-600">
              Automated contact phone masking, photo blurring, ID document verification, and strict tenant-level data isolation.
            </p>
          </div>

          <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-200">
            <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center mb-4">
              <Users className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Dual Monetization Engine</h3>
            <p className="mt-2 text-sm text-slate-600">
              Collect SaaS monthly fees from companies while they sell Gold & Platinum memberships directly to brides and grooms.
            </p>
          </div>
        </div>
      </section>

      {/* Agency Registration / Onboarding Form */}
      <section id="onboard" className="py-16 bg-white border-t border-slate-200">
        <div className="max-w-3xl mx-auto px-6">
          <div className="text-center mb-10">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-rose-100 text-rose-600 mb-3">
              <Building2 className="w-6 h-6" />
            </div>
            <h2 className="text-3xl font-bold text-slate-900">Onboard a Matrimony Company / Agency</h2>
            <p className="text-slate-600 mt-2">Test the multi-tenant onboarding workflow right here:</p>
          </div>

          {result ? (
            <div className="bg-emerald-50 border border-emerald-300 rounded-2xl p-8 text-center">
              <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto mb-3" />
              <h3 className="text-2xl font-bold text-emerald-900">Agency Successfully Registered!</h3>
              <p className="text-emerald-700 mt-2">
                Your branded portal is live on subdomain: <span className="font-bold">{result.tenant.subdomain}</span>
              </p>

              <div className="mt-6 p-4 bg-white rounded-xl border border-emerald-200 text-left text-sm space-y-2">
                <p><strong>Portal URL:</strong> <a href={`/tenant/${result.tenant.subdomain}`} className="text-rose-600 underline font-mono">/tenant/{result.tenant.subdomain}</a></p>
                <p><strong>Subdomain:</strong> {result.tenant.subdomain}</p>
                <p><strong>SaaS Plan:</strong> 14-Day Free Trial (Active)</p>
              </div>

              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <a
                  href={`/tenant/${result.tenant.subdomain}`}
                  className="px-6 py-3 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 transition"
                >
                  Visit Branded Matrimony Site →
                </a>
                <a
                  href={`/tenant/${result.tenant.subdomain}/admin`}
                  className="px-6 py-3 rounded-xl bg-slate-900 text-white font-semibold hover:bg-slate-800 transition"
                >
                  Open Agency Admin →
                </a>
                <button
                  onClick={() => setResult(null)}
                  className="px-6 py-3 rounded-xl bg-slate-200 text-slate-800 font-semibold hover:bg-slate-300 transition"
                >
                  Register Another Agency
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="bg-slate-50 p-8 rounded-2xl border border-slate-200 space-y-5">
              {error && (
                <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm">
                  {error}
                </div>
              )}

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">Company / Agency Name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Royal Matchmakers"
                  value={formData.companyName}
                  onChange={(e) => setFormData({ ...formData, companyName: e.target.value })}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">Desired Subdomain</label>
                <div className="flex items-center">
                  <input
                    type="text"
                    required
                    placeholder="royal"
                    value={formData.subdomain}
                    onChange={(e) => setFormData({ ...formData, subdomain: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
                    className="w-full px-4 py-2.5 rounded-l-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white font-mono"
                  />
                  <span className="px-4 py-2.5 bg-slate-200 border border-l-0 border-slate-300 rounded-r-xl text-slate-600 text-sm font-mono">
                    .matrimonysaas.com
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1">Admin Email</label>
                  <input
                    type="email"
                    required
                    placeholder="admin@royalmatch.com"
                    value={formData.adminEmail}
                    onChange={(e) => setFormData({ ...formData, adminEmail: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1">Admin Phone</label>
                  <input
                    type="tel"
                    placeholder="+91 9876543210"
                    value={formData.adminPhone}
                    onChange={(e) => setFormData({ ...formData, adminPhone: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">Admin Password</label>
                <input
                  type="password"
                  required
                  placeholder="••••••••"
                  value={formData.adminPassword}
                  onChange={(e) => setFormData({ ...formData, adminPassword: e.target.value })}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">Portal Tagline (Optional)</label>
                <input
                  type="text"
                  placeholder="e.g. Connecting Hearts with Royalty"
                  value={formData.tagline}
                  onChange={(e) => setFormData({ ...formData, tagline: e.target.value })}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-700 transition flex items-center justify-center space-x-2 shadow-lg disabled:opacity-50"
              >
                {loading ? <span>Provisioning Portal...</span> : (
                  <>
                    <span>Create Branded Matrimony Portal</span>
                    <ArrowRight className="w-5 h-5" />
                  </>
                )}
              </button>
            </form>
          )}
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t py-8 bg-slate-100 text-center text-sm text-slate-500">
        © 2026 MatrimonyCloud SaaS Platform. Built with Modern MERN (Next.js + Node + MongoDB).
      </footer>
    </div>
  );
}
