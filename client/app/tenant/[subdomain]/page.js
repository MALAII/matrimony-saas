'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Heart, Search, Users, Shield, Sparkles, Lock } from 'lucide-react';
import TenantHeader from '../../../components/TenantHeader';
import PortalUnavailable from '../../../components/PortalUnavailable';
import { apiRequest } from '../../../lib/api';

export default function TenantMatrimonyHomePage({ params }) {
  const { subdomain } = params;
  const router = useRouter();
  const [tenant, setTenant] = useState(null);
  const [loading, setLoading] = useState(true);
  const [portalError, setPortalError] = useState(null);

  const [quickSearch, setQuickSearch] = useState({
    gender: 'female',
    minAge: '22',
    maxAge: '30',
    religion: ''
  });

  useEffect(() => {
    async function fetchTenantData() {
      try {
        const data = await apiRequest(`/api/tenants/config/${subdomain}`);
        setTenant(data.tenant);
        setPortalError(null);
      } catch (err) {
        setPortalError(err);
      } finally {
        setLoading(false);
      }
    }
    fetchTenantData();
  }, [subdomain]);

  const handleQuickSearch = (e) => {
    e.preventDefault();
    const qs = new URLSearchParams();
    if (quickSearch.gender) qs.set('gender', quickSearch.gender);
    if (quickSearch.minAge) qs.set('minAge', quickSearch.minAge);
    if (quickSearch.maxAge) qs.set('maxAge', quickSearch.maxAge);
    if (quickSearch.religion) qs.set('religion', quickSearch.religion);
    router.push(`/tenant/${subdomain}/search?${qs.toString()}`);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-rose-600 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-slate-600 font-medium">Loading {subdomain} Matrimony Portal...</p>
        </div>
      </div>
    );
  }

  if (portalError || !tenant) {
    return <PortalUnavailable subdomain={subdomain} error={portalError} />;
  }

  const primaryColor = tenant.branding?.colors?.primary || '#E11D48';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      <TenantHeader subdomain={subdomain} tenant={tenant} />

      {/* Hero Banner with Custom Tagline */}
      <section className="relative py-20 px-6 bg-gradient-to-b from-white to-slate-50 border-b border-slate-200">
        <div className="max-w-5xl mx-auto text-center">
          <div className="inline-flex items-center space-x-2 px-4 py-1.5 rounded-full bg-slate-100 text-slate-700 text-xs font-semibold mb-4 uppercase tracking-wider">
            <Sparkles className="w-3.5 h-3.5" style={{ color: primaryColor }} />
            <span>Official Matrimonial Service</span>
          </div>

          <h1 className="text-4xl md:text-5xl font-black text-slate-900 tracking-tight">
            {tenant.branding?.tagline || 'Find Your Perfect Life Partner'}
          </h1>
          <p className="mt-4 text-lg text-slate-600 max-w-2xl mx-auto">
            Welcome to <strong className="text-slate-900">{tenant.name}</strong>. Connect with genuine, verified profiles from our exclusive matrimonial community.
          </p>

          {/* Quick Match Search Card */}
          <form
            onSubmit={handleQuickSearch}
            className="mt-10 bg-white p-6 rounded-2xl shadow-xl border border-slate-200 max-w-4xl mx-auto"
          >
            <h3 className="text-sm font-bold text-slate-700 uppercase tracking-wider mb-4 flex items-center justify-center space-x-2">
              <Search className="w-4 h-4" />
              <span>Quick Match Search</span>
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-left">
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Looking for</label>
                <select
                  value={quickSearch.gender}
                  onChange={(e) => setQuickSearch({ ...quickSearch, gender: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none"
                >
                  <option value="female">Bride (Female)</option>
                  <option value="male">Groom (Male)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Age Range</label>
                <div className="flex items-center space-x-2">
                  <input
                    type="number"
                    min="18"
                    max="60"
                    value={quickSearch.minAge}
                    onChange={(e) => setQuickSearch({ ...quickSearch, minAge: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-lg border border-slate-300 text-sm"
                  />
                  <span className="text-slate-400">to</span>
                  <input
                    type="number"
                    min="18"
                    max="60"
                    value={quickSearch.maxAge}
                    onChange={(e) => setQuickSearch({ ...quickSearch, maxAge: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Religion</label>
                <select
                  value={quickSearch.religion}
                  onChange={(e) => setQuickSearch({ ...quickSearch, religion: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none"
                >
                  <option value="">Any Religion</option>
                  <option value="Hindu">Hindu</option>
                  <option value="Muslim">Muslim</option>
                  <option value="Christian">Christian</option>
                  <option value="Sikh">Sikh</option>
                  <option value="Jain">Jain</option>
                </select>
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full py-2.5 rounded-lg text-white font-bold flex items-center justify-center space-x-2 shadow hover:opacity-90 transition text-sm"
                  style={{ backgroundColor: primaryColor }}
                >
                  <Search className="w-4 h-4" />
                  <span>Search Matches</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      </section>

      {/* Trust & Safety Highlights */}
      <section className="py-16 max-w-7xl mx-auto px-6 grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="bg-white p-6 rounded-2xl border border-slate-200 flex items-start space-x-4">
          <div className="p-3 rounded-xl bg-slate-100 text-slate-700">
            <Shield className="w-6 h-6" style={{ color: primaryColor }} />
          </div>
          <div>
            <h4 className="font-bold text-slate-900">100% ID Verified</h4>
            <p className="text-sm text-slate-600 mt-1">Every profile is screened with government ID verification and phone OTP.</p>
          </div>
        </div>

        <div className="bg-white p-6 rounded-2xl border border-slate-200 flex items-start space-x-4">
          <div className="p-3 rounded-xl bg-slate-100 text-slate-700">
            <Lock className="w-6 h-6" style={{ color: primaryColor }} />
          </div>
          <div>
            <h4 className="font-bold text-slate-900">Strict Privacy Control</h4>
            <p className="text-sm text-slate-600 mt-1">Control who sees your photo, phone number, and personal contact details.</p>
          </div>
        </div>

        <div className="bg-white p-6 rounded-2xl border border-slate-200 flex items-start space-x-4">
          <div className="p-3 rounded-xl bg-slate-100 text-slate-700">
            <Users className="w-6 h-6" style={{ color: primaryColor }} />
          </div>
          <div>
            <h4 className="font-bold text-slate-900">Community Focused</h4>
            <p className="text-sm text-slate-600 mt-1">Specialized matching tailored specifically for the {tenant.name} family.</p>
          </div>
        </div>
      </section>

      {/* Tenant Footer */}
      <footer className="border-t py-8 bg-white text-center text-sm text-slate-500 mt-20">
        <p>© 2026 {tenant.name}. All rights reserved.</p>
        <p className="text-xs text-slate-400 mt-1">Powered by MatrimonyCloud Multi-Tenant SaaS Engine</p>
      </footer>
    </div>
  );
}
