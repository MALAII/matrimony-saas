'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Heart,
  Search,
  CheckCircle2,
  MapPin,
  Briefcase,
  GraduationCap,
  ShieldCheck,
  Eye,
  Send,
  SlidersHorizontal,
  Bookmark,
  Lock
} from 'lucide-react';
import TenantHeader from '../../../../components/TenantHeader';
import PortalUnavailable from '../../../../components/PortalUnavailable';
import MediaImage from '../../../../components/MediaImage';
import { apiRequest, calculateAge, getAuthSession } from '../../../../lib/api';

export default function TenantSearchPage({ params, searchParams }) {
  const { subdomain } = params;
  const [tenant, setTenant] = useState(null);
  const [profiles, setProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [searchError, setSearchError] = useState(null);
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

  const [filters, setFilters] = useState({
    gender: searchParams?.gender || 'female',
    minAge: searchParams?.minAge || '21',
    maxAge: searchParams?.maxAge || '35',
    religion: searchParams?.religion || '',
    caste: searchParams?.caste || '',
    city: searchParams?.city || '',
    diet: searchParams?.diet || '',
    sortBy: 'best_match'
  });

  // Interest Modal State
  const [interestTarget, setInterestTarget] = useState(null);
  const [interestMsg, setInterestMsg] = useState('I am interested in your matrimony profile. Looking forward to connecting!');
  const [interestSending, setInterestSending] = useState(false);
  const [interestError, setInterestError] = useState(null);
  const [interestSuccess, setInterestSuccess] = useState(false);

  useEffect(() => {
    apiRequest(`/api/tenants/config/${subdomain}`)
      .then((data) => {
        setTenant(data.tenant);
        setPortalError(null);
      })
      .catch((err) => {
        if (
          err.status === 404 ||
          ['SUBSCRIPTION_EXPIRED', 'TENANT_SUSPENDED', 'SUBSCRIPTION_CANCELED'].includes(err.code)
        ) {
          setPortalError(err);
        } else {
          console.error('Failed to load tenant', err);
        }
      });
  }, [subdomain]);

  const fetchProfiles = useCallback(async (activeFilters = filters, targetPage = 1) => {
    setLoading(true);
    setSearchError(null);
    try {
      const queryParams = new URLSearchParams();
      if (activeFilters.gender) queryParams.append('gender', activeFilters.gender);
      if (activeFilters.minAge) queryParams.append('minAge', activeFilters.minAge);
      if (activeFilters.maxAge) queryParams.append('maxAge', activeFilters.maxAge);
      if (activeFilters.religion) queryParams.append('religion', activeFilters.religion);
      if (activeFilters.caste) queryParams.append('caste', activeFilters.caste);
      if (activeFilters.city) queryParams.append('city', activeFilters.city);
      if (activeFilters.diet) queryParams.append('diet', activeFilters.diet);
      if (activeFilters.sortBy) queryParams.append('sortBy', activeFilters.sortBy);
      queryParams.append('page', String(targetPage));
      queryParams.append('limit', '12');

      const data = await apiRequest(`/api/users/search?${queryParams.toString()}`, { subdomain });
      setProfiles(data.profiles || []);
      setTotalCount(data.total || 0);
      setPage(data.page || targetPage);
      setTotalPages(data.totalPages || 0);
    } catch (err) {
      setSearchError(err.message || 'Unable to load search results.');
      setProfiles([]);
      setTotalCount(0);
      setTotalPages(0);
    } finally {
      setLoading(false);
    }
  }, [subdomain, filters]);

  useEffect(() => {
    fetchProfiles(filters, 1);
  }, [subdomain, filters.gender, filters.sortBy]);

  const handleFilterSubmit = (e) => {
    e.preventDefault();
    fetchProfiles(filters, 1);
  };

  const handleResetFilters = () => {
    const defaults = {
      gender: 'female',
      minAge: '21',
      maxAge: '35',
      religion: '',
      caste: '',
      city: '',
      diet: '',
      sortBy: 'best_match'
    };
    setFilters(defaults);
    fetchProfiles(defaults, 1);
  };

  const handleSendInterest = (profile) => {
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }
    setInterestTarget(profile);
    setInterestError(null);
    setInterestSuccess(false);
  };

  const confirmSendInterest = async () => {
    if (!interestTarget) return;
    setInterestSending(true);
    setInterestError(null);

    try {
      await apiRequest('/api/interests', {
        subdomain,
        method: 'POST',
        body: {
          receiverId: interestTarget._id,
          message: interestMsg
        }
      });
      setInterestSuccess(true);
      await fetchProfiles(filters);
      setTimeout(() => {
        setInterestTarget(null);
        setInterestSuccess(false);
      }, 1400);
    } catch (err) {
      if (err.status === 401) {
        setInterestTarget(null);
        setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      } else {
        setInterestError(err.message);
      }
    } finally {
      setInterestSending(false);
    }
  };

  const handleToggleShortlist = async (profileId) => {
    const { token } = getAuthSession(subdomain);
    if (!token) {
      setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      return;
    }

    try {
      const data = await apiRequest(`/api/users/${profileId}/shortlist`, {
        subdomain,
        method: 'POST'
      });
      setProfiles((prev) =>
        prev.map((p) => (p._id === profileId ? { ...p, isShortlisted: data.shortlisted } : p))
      );
    } catch (err) {
      if (err.status === 401) {
        setAuthTrigger({ open: true, mode: 'login', seq: Date.now() });
      }
    }
  };

  const primaryColor = tenant?.branding?.colors?.primary || '#E11D48';

  if (portalError) {
    return <PortalUnavailable subdomain={subdomain} error={portalError} />;
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      <TenantHeader
        subdomain={subdomain}
        tenant={tenant}
        openAuthRequest={authTrigger}
        onAuthChange={() => fetchProfiles(filters)}
      />

      {/* Main Content Layout */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
          {/* Left Sidebar: Filter Panel */}
          <div className="lg:col-span-1">
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm sticky top-24">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-6">
                <div className="flex items-center space-x-2">
                  <SlidersHorizontal className="w-5 h-5" style={{ color: primaryColor }} />
                  <h3 className="font-bold text-slate-900 text-lg">Filters</h3>
                </div>
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="text-xs text-slate-400 hover:text-slate-600 font-medium"
                >
                  Reset
                </button>
              </div>

              <form onSubmit={handleFilterSubmit} className="space-y-5">
                {/* Gender Toggle */}
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">
                    Looking For
                  </label>
                  <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setFilters({ ...filters, gender: 'female' })}
                      className={`py-2 text-xs font-bold rounded-lg transition ${
                        filters.gender === 'female'
                          ? 'bg-white shadow text-slate-900'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Brides (Female)
                    </button>
                    <button
                      type="button"
                      onClick={() => setFilters({ ...filters, gender: 'male' })}
                      className={`py-2 text-xs font-bold rounded-lg transition ${
                        filters.gender === 'male'
                          ? 'bg-white shadow text-slate-900'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Grooms (Male)
                    </button>
                  </div>
                </div>

                {/* Age Range */}
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">
                    Age Range
                  </label>
                  <div className="flex items-center space-x-2">
                    <input
                      type="number"
                      min="18"
                      max="60"
                      value={filters.minAge}
                      onChange={(e) => setFilters({ ...filters, minAge: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                      placeholder="Min"
                    />
                    <span className="text-slate-400 text-xs">to</span>
                    <input
                      type="number"
                      min="18"
                      max="60"
                      value={filters.maxAge}
                      onChange={(e) => setFilters({ ...filters, maxAge: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                      placeholder="Max"
                    />
                  </div>
                </div>

                {/* Religion */}
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">
                    Religion
                  </label>
                  <select
                    value={filters.religion}
                    onChange={(e) => setFilters({ ...filters, religion: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none"
                  >
                    <option value="">All Religions</option>
                    <option value="Hindu">Hindu</option>
                    <option value="Muslim">Muslim</option>
                    <option value="Christian">Christian</option>
                    <option value="Sikh">Sikh</option>
                    <option value="Jain">Jain</option>
                  </select>
                </div>

                {/* Caste */}
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">
                    Caste / Community
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Brahmin, Patel, Nair"
                    value={filters.caste}
                    onChange={(e) => setFilters({ ...filters, caste: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  />
                </div>

                {/* City */}
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">
                    City / Location
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Mumbai, Bangalore"
                    value={filters.city}
                    onChange={(e) => setFilters({ ...filters, city: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  />
                </div>

                {/* Diet */}
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5 uppercase tracking-wider">
                    Diet Preference
                  </label>
                  <select
                    value={filters.diet}
                    onChange={(e) => setFilters({ ...filters, diet: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none"
                  >
                    <option value="">Any Diet</option>
                    <option value="veg">Pure Vegetarian</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="non_veg">Non-Vegetarian</option>
                    <option value="jain">Jain</option>
                  </select>
                </div>

                <button
                  type="submit"
                  className="w-full py-2.5 rounded-xl text-white font-bold text-sm shadow hover:opacity-90 transition flex items-center justify-center space-x-2"
                  style={{ backgroundColor: primaryColor }}
                >
                  <Search className="w-4 h-4" />
                  <span>Apply Filters</span>
                </button>
              </form>
            </div>
          </div>

          {/* Right Area: Profile Grid */}
          <div className="lg:col-span-3">
            {/* Results Header Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 mb-6 bg-white p-4 rounded-xl border border-slate-200">
              <p className="text-sm text-slate-600">
                Found <strong className="text-slate-900">{totalCount}</strong> matching profiles on{' '}
                <span className="font-semibold">{tenant?.name || subdomain}</span>
              </p>
              <div className="flex items-center space-x-3">
                <select
                  value={filters.sortBy}
                  onChange={(e) => setFilters({ ...filters, sortBy: e.target.value })}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 bg-slate-50 focus:outline-none"
                >
                  <option value="best_match">Sort: Best Compatibility</option>
                  <option value="newest">Sort: Newest Joined</option>
                </select>
                <div className="hidden sm:flex items-center space-x-1.5 text-xs text-slate-500">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>Verified</span>
                </div>
              </div>
            </div>

            {searchError && (
              <div className="mb-4 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm">
                {searchError}
              </div>
            )}

            {loading ? (
              <div className="py-20 text-center">
                <div
                  className="w-10 h-10 border-4 border-t-transparent rounded-full animate-spin mx-auto mb-3"
                  style={{ borderColor: `${primaryColor} transparent transparent transparent` }}
                ></div>
                <p className="text-slate-500 text-sm">Searching matches...</p>
              </div>
            ) : profiles.length === 0 ? (
              <div className="bg-white rounded-2xl p-12 text-center border border-slate-200">
                <Heart className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                <h4 className="text-lg font-bold text-slate-800">No Profiles Match These Filters</h4>
                <p className="text-slate-500 text-sm mt-1 max-w-sm mx-auto">
                  Try adjusting the age range, caste, or city filters to broaden your search results.
                </p>
                <button
                  onClick={handleResetFilters}
                  className="mt-4 px-5 py-2 rounded-lg text-white font-medium text-sm"
                  style={{ backgroundColor: primaryColor }}
                >
                  Clear Filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                {profiles.map((profile) => {
                  const age = calculateAge(profile.personal?.dob);
                  const conn = profile.connection;

                  return (
                    <div
                      key={profile._id}
                      className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden hover:shadow-md transition flex flex-col group"
                    >
                      {/* Photo Container */}
                      <div className="relative aspect-[4/3] bg-slate-100 overflow-hidden">
                        {profile.isPhotoLocked && profile.photoPrivacyMode === 'request_only' ? (
                          <div className="w-full h-full bg-slate-900 text-white flex flex-col items-center justify-center p-4 text-center">
                            <Lock className="w-8 h-8 text-amber-400 mb-2" />
                            <span className="text-xs font-bold uppercase tracking-wider">Photos Protected</span>
                            <span className="text-[11px] text-slate-300 mt-1">
                              Visible after connecting
                            </span>
                          </div>
                        ) : (
                          <MediaImage
                            subdomain={subdomain}
                            src={profile.photos?.[0]?.url}
                            alt={profile.personal?.firstName}
                            className={`w-full h-full object-cover transition duration-500 ${
                              profile.isPhotoLocked && profile.photoPrivacyMode === 'blurred'
                                ? 'blur-xl scale-110 opacity-80'
                                : 'group-hover:scale-105'
                            }`}
                          />
                        )}
                        {profile.isPhotoLocked && profile.photoPrivacyMode === 'blurred' && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/25 text-white pointer-events-none">
                            <Lock className="w-6 h-6 text-amber-300 mb-1" />
                            <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-black/50">
                              Blurred Until Connected
                            </span>
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent"></div>

                        {/* Top Badges */}
                        <div className="absolute top-3 left-3 right-3 flex items-center justify-between">
                          {profile.verification?.verificationBadge && (
                            <span className="px-2.5 py-1 rounded-full bg-black/40 backdrop-blur-md text-white text-xs font-semibold flex items-center space-x-1">
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                              <span>ID Verified</span>
                            </span>
                          )}

                          {profile.membership?.planType !== 'free' && (
                            <span
                              className="px-2.5 py-1 rounded-full text-white text-xs font-bold uppercase shadow-sm ml-auto"
                              style={{ backgroundColor: primaryColor }}
                            >
                              {profile.membership?.planType}
                            </span>
                          )}
                        </div>

                        {/* Name & Age Overlay */}
                        <div className="absolute bottom-3 left-3 right-3 text-white flex items-end justify-between gap-2">
                          <div>
                            <h4 className="text-lg font-bold">
                              {profile.personal?.firstName} {profile.personal?.lastName?.[0]}.
                            </h4>
                            <p className="text-xs text-white/90">
                              {[
                                age ? `${age} yrs` : null,
                                profile.personal?.heightCm ? `${profile.personal.heightCm} cm` : null,
                                profile.religious?.caste || profile.religious?.religion || null
                              ]
                                .filter(Boolean)
                                .join(' • ')}
                            </p>
                          </div>

                          {!isTenantAdmin && profile.compatibility && (
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[11px] font-extrabold shrink-0 shadow ${
                                profile.compatibility.score >= 75
                                  ? 'bg-emerald-500 text-white'
                                  : 'bg-white/90 text-slate-900'
                              }`}
                            >
                              {profile.compatibility.score}% Match
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Profile Quick Details */}
                      <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                        <div className="space-y-2 text-xs text-slate-600">
                          <div className="flex items-center space-x-2">
                            <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{profile.professional?.occupation || 'Not Specified'}</span>
                          </div>

                          <div className="flex items-center space-x-2">
                            <GraduationCap className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{profile.professional?.highestEducation || 'Not Specified'}</span>
                          </div>

                          <div className="flex items-center space-x-2">
                            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">
                              {[profile.location?.city, profile.location?.state || profile.location?.country]
                                .filter(Boolean)
                                .join(', ') || 'Not Specified'}
                            </span>
                          </div>
                        </div>

                        {/* Action Buttons */}
                        <div className="pt-3 border-t border-slate-100 flex items-center space-x-2">
                          {isTenantAdmin ? (
                            <Link
                              href={`/tenant/${subdomain}/profile/${profile._id}`}
                              className="flex-1 py-2 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 font-semibold text-xs flex items-center justify-center space-x-1 hover:bg-slate-100 transition"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>View Member Profile</span>
                            </Link>
                          ) : conn?.status === 'accepted' ? (
                            <Link
                              href={`/tenant/${subdomain}/dashboard`}
                              className="flex-1 py-2 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold text-xs flex items-center justify-center space-x-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Connected</span>
                            </Link>
                          ) : conn?.direction === 'sent' ? (
                            <span className="flex-1 py-2 rounded-xl bg-slate-100 text-slate-500 font-semibold text-xs text-center capitalize">
                              Interest {conn.status}
                            </span>
                          ) : conn?.direction === 'received' && conn?.status === 'pending' ? (
                            <Link
                              href={`/tenant/${subdomain}/dashboard`}
                              className="flex-1 py-2 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 font-semibold text-xs text-center"
                            >
                              Respond Request
                            </Link>
                          ) : (
                            <button
                              onClick={() => handleSendInterest(profile)}
                              className="flex-1 py-2 rounded-xl text-white font-semibold text-xs flex items-center justify-center space-x-1 shadow transition hover:opacity-90"
                              style={{ backgroundColor: primaryColor }}
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>Send Interest</span>
                            </button>
                          )}

                          {!isTenantAdmin && (
                            <button
                              type="button"
                              onClick={() => handleToggleShortlist(profile._id)}
                              title={profile.isShortlisted ? 'Remove from Shortlist' : 'Shortlist Profile'}
                              className={`p-2 rounded-xl border transition ${
                                profile.isShortlisted
                                  ? 'bg-amber-50 border-amber-300 text-amber-600'
                                  : 'border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <Bookmark className={`w-4 h-4 ${profile.isShortlisted ? 'fill-amber-500' : ''}`} />
                            </button>
                          )}

                          <Link
                            href={`/tenant/${subdomain}/profile/${profile._id}`}
                            className="px-3 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold text-xs flex items-center space-x-1 transition"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View</span>
                          </Link>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {totalPages > 1 && (
              <div className="mt-8 flex items-center justify-between bg-white px-5 py-3.5 rounded-xl border border-slate-200 text-sm">
                <span className="text-slate-600">
                  Page <strong className="text-slate-900">{page}</strong> of <strong className="text-slate-900">{totalPages}</strong>
                </span>
                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    disabled={page <= 1 || loading}
                    onClick={() => fetchProfiles(filters, page - 1)}
                    className="px-3.5 py-1.5 rounded-lg border border-slate-300 text-slate-700 font-semibold text-xs hover:bg-slate-50 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages || loading}
                    onClick={() => fetchProfiles(filters, page + 1)}
                    className="px-3.5 py-1.5 rounded-lg border border-slate-300 text-slate-700 font-semibold text-xs hover:bg-slate-50 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Express Interest Modal */}
      {interestTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl">
            {interestSuccess ? (
              <div className="text-center py-6">
                <CheckCircle2 className="w-14 h-14 text-emerald-600 mx-auto mb-3 animate-bounce" />
                <h4 className="text-xl font-bold text-slate-900">Interest Sent!</h4>
                <p className="text-sm text-slate-500 mt-1">
                  {interestTarget.personal?.firstName} will see your request in their Dashboard.
                </p>
              </div>
            ) : (
              <div>
                <h3 className="text-lg font-bold text-slate-900 mb-1">
                  Express Interest in {interestTarget.personal?.firstName}
                </h3>
                <p className="text-xs text-slate-500 mb-4">
                  Send a personalized connection request. If accepted, verified contact details unlock automatically.
                </p>

                {interestError && (
                  <div className="mb-3 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                    {interestError}
                  </div>
                )}

                <textarea
                  rows={3}
                  value={interestMsg}
                  onChange={(e) => setInterestMsg(e.target.value)}
                  className="w-full p-3 rounded-xl border border-slate-300 text-sm focus:outline-none bg-slate-50 mb-4"
                />

                <div className="flex space-x-3">
                  <button
                    onClick={() => setInterestTarget(null)}
                    className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold text-sm hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={confirmSendInterest}
                    disabled={interestSending}
                    className="flex-1 py-2.5 rounded-xl text-white font-semibold text-sm shadow hover:opacity-90 transition disabled:opacity-50"
                    style={{ backgroundColor: primaryColor }}
                  >
                    {interestSending ? 'Sending...' : 'Confirm & Send'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
