'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Save, CheckCircle2, Lock, ArrowLeft, Camera, Upload, ShieldCheck, FileText, ExternalLink, Mail } from 'lucide-react';
import TenantHeader from '../../../../../components/TenantHeader';
import PortalUnavailable from '../../../../../components/PortalUnavailable';
import MediaImage from '../../../../../components/MediaImage';
import { apiRequest, apiUpload, getAuthSession, openProtectedMedia, setAuthSession } from '../../../../../lib/api';

export default function EditProfilePage({ params }) {
  const { subdomain } = params;
  const [tenant, setTenant] = useState(null);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadingKyc, setUploadingKyc] = useState(false);
  const [kycIdType, setKycIdType] = useState('Aadhaar Card');
  const [kycFile, setKycFile] = useState(null);
  const [pwdForm, setPwdForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [savingPwd, setSavingPwd] = useState(false);
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [emailOtpCode, setEmailOtpCode] = useState('');
  const [devEmailOtp, setDevEmailOtp] = useState(null);
  const [verifyingEmailOtp, setVerifyingEmailOtp] = useState(false);
  const [savedMsg, setSavedMsg] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [portalError, setPortalError] = useState(null);
  const [authTrigger, setAuthTrigger] = useState({ open: false, mode: 'login', seq: 0 });

  const [form, setForm] = useState(null);

  const loadData = useCallback(async () => {
    try {
      const tenantData = await apiRequest(`/api/tenants/config/${subdomain}`);
      setTenant(tenantData.tenant);
      setPortalError(null);

      const { token } = getAuthSession(subdomain);
      if (!token) {
        setUser(null);
        setForm(null);
        return;
      }

      const meData = await apiRequest('/api/auth/me', { subdomain, token });
      const u = meData.user;
      setUser(u);
      setForm({
        profileFor: u.profileFor || 'self',
        photoUrl: u.photos?.[0]?.url || '',
        personal: {
          firstName: u.personal?.firstName || '',
          lastName: u.personal?.lastName || '',
          maritalStatus: u.personal?.maritalStatus || '',
          heightCm: u.personal?.heightCm ?? '',
          weightKg: u.personal?.weightKg ?? '',
          motherTongue: u.personal?.motherTongue || '',
          aboutMe: u.personal?.aboutMe || ''
        },
        religious: {
          religion: u.religious?.religion || '',
          caste: u.religious?.caste || '',
          subCaste: u.religious?.subCaste || '',
          gotra: u.religious?.gotra || '',
          rashi: u.religious?.rashi || '',
          nakshatra: u.religious?.nakshatra || '',
          manglik: u.religious?.manglik || ''
        },
        professional: {
          highestEducation: u.professional?.highestEducation || '',
          educationField: u.professional?.educationField || '',
          employedIn: u.professional?.employedIn || '',
          occupation: u.professional?.occupation || '',
          annualIncome: u.professional?.annualIncome || 0
        },
        location: {
          city: u.location?.city || '',
          state: u.location?.state || '',
          country: u.location?.country || ''
        },
        family: {
          familyType: u.family?.familyType || '',
          familyValues: u.family?.familyValues || '',
          brothersCount: u.family?.brothersCount ?? '',
          sistersCount: u.family?.sistersCount ?? ''
        },
        lifestyle: {
          diet: u.lifestyle?.diet || '',
          smoking: u.lifestyle?.smoking || '',
          drinking: u.lifestyle?.drinking || ''
        },
        privacy: {
          photoVisibility: u.privacy?.photoVisibility || 'public',
          phoneVisibility: u.privacy?.phoneVisibility || 'premium_only'
        },
        preferences: {
          minAge: u.preferences?.minAge || 21,
          maxAge: u.preferences?.maxAge || 35,
          minHeightCm: u.preferences?.minHeightCm || 150,
          maxHeightCm: u.preferences?.maxHeightCm || 190,
          minAnnualIncome: u.preferences?.minAnnualIncome || 0,
          religionsText: (u.preferences?.religions || []).join(', '),
          castesText: (u.preferences?.castes || []).join(', '),
          dietText: (u.preferences?.diet || []).join(', '),
          locationsText: (u.preferences?.locations || []).join(', ')
        }
      });
    } catch (err) {
      if (
        err.status === 404 ||
        ['SUBSCRIPTION_EXPIRED', 'TENANT_SUSPENDED', 'SUBSCRIPTION_CANCELED'].includes(err.code)
      ) {
        setPortalError(err);
      } else if (err.status === 401) {
        setUser(null);
      } else {
        setErrorMsg(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [subdomain]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const updateSection = (section, field, value) => {
    setForm((prev) => ({
      ...prev,
      [section]: { ...prev[section], [field]: value }
    }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    setErrorMsg(null);

    try {
      const { token } = getAuthSession(subdomain);
      const payload = {
        profileFor: form.profileFor,
        personal: {
          ...form.personal,
          heightCm: form.personal.heightCm === '' ? null : Number(form.personal.heightCm),
          weightKg: form.personal.weightKg === '' ? null : Number(form.personal.weightKg)
        },
        religious: form.religious,
        professional: {
          ...form.professional,
          annualIncome: Number(form.professional.annualIncome) || 0
        },
        location: form.location,
        family: {
          ...form.family,
          brothersCount: form.family.brothersCount === '' ? null : Number(form.family.brothersCount),
          sistersCount: form.family.sistersCount === '' ? null : Number(form.family.sistersCount)
        },
        lifestyle: form.lifestyle,
        privacy: form.privacy,
        preferences: {
          minAge: Number(form.preferences.minAge) || 21,
          maxAge: Number(form.preferences.maxAge) || 35,
          minHeightCm: Number(form.preferences.minHeightCm) || 150,
          maxHeightCm: Number(form.preferences.maxHeightCm) || 190,
          minAnnualIncome: Number(form.preferences.minAnnualIncome) || 0,
          religions: String(form.preferences.religionsText || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          castes: String(form.preferences.castesText || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          diet: String(form.preferences.dietText || '')
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
          locations: String(form.preferences.locationsText || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        }
      };

      if (form.photoUrl.trim()) {
        payload.photos = [{ url: form.photoUrl.trim(), isProfilePicture: true, isApproved: true }];
      }

      const data = await apiRequest('/api/users/profile', {
        subdomain,
        method: 'PUT',
        token,
        body: payload
      });

      setAuthSession(subdomain, token, data.user);
      setUser(data.user);
      setSavedMsg('Your matrimony profile and partner preferences have been saved!');
      setTimeout(() => setSavedMsg(null), 4000);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handlePhotoFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingPhoto(true);
    setErrorMsg(null);
    setSavedMsg(null);
    try {
      const { token } = getAuthSession(subdomain);
      const fd = new FormData();
      fd.append('photo', file);
      const data = await apiUpload('/api/users/upload-photo', { subdomain, formData: fd, token });
      setAuthSession(subdomain, token, data.user);
      setUser(data.user);
      setForm((prev) => ({ ...prev, photoUrl: data.photoUrl }));
      setSavedMsg('Profile photo uploaded successfully!');
      setTimeout(() => setSavedMsg(null), 3500);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleKycSubmit = async (e) => {
    e.preventDefault();
    if (!kycFile) return;

    setUploadingKyc(true);
    setErrorMsg(null);
    setSavedMsg(null);
    try {
      const { token } = getAuthSession(subdomain);
      const fd = new FormData();
      fd.append('idType', kycIdType);
      fd.append('document', kycFile);
      const data = await apiUpload('/api/users/upload-kyc', { subdomain, formData: fd, token });
      setAuthSession(subdomain, token, data.user);
      setUser(data.user);
      setKycFile(null);
      setSavedMsg(data.message);
      setTimeout(() => setSavedMsg(null), 4000);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setUploadingKyc(false);
    }
  };

  const handlePasswordChange = async (e) => {
    e.preventDefault();
    setErrorMsg(null);
    setSavedMsg(null);

    if (pwdForm.newPassword !== pwdForm.confirmPassword) {
      setErrorMsg('New passwords do not match.');
      return;
    }

    setSavingPwd(true);
    try {
      const { token } = getAuthSession(subdomain);
      const data = await apiRequest('/api/auth/password', {
        subdomain,
        method: 'PUT',
        token,
        body: {
          currentPassword: pwdForm.currentPassword,
          newPassword: pwdForm.newPassword
        }
      });
      setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setSavedMsg(data.message);
      setTimeout(() => setSavedMsg(null), 3500);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSavingPwd(false);
    }
  };

  const handleSendEmailOtp = async () => {
    setErrorMsg(null);
    setSavedMsg(null);
    setVerifyingEmailOtp(true);
    try {
      const { token } = getAuthSession(subdomain);
      const data = await apiRequest('/api/auth/send-email-otp', {
        subdomain,
        method: 'POST',
        token
      });
      setEmailOtpSent(true);
      if (data.devPreviewOtp) {
        setDevEmailOtp(data.devPreviewOtp);
      }
      setSavedMsg(data.message);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setVerifyingEmailOtp(false);
    }
  };

  const handleVerifyEmailOtp = async (e) => {
    e.preventDefault();
    setErrorMsg(null);
    setVerifyingEmailOtp(true);
    try {
      const { token } = getAuthSession(subdomain);
      const data = await apiRequest('/api/auth/verify-email-otp', {
        subdomain,
        method: 'POST',
        token,
        body: { otp: emailOtpCode }
      });
      if (data.user) {
        setAuthSession(subdomain, token, data.user);
      }
      setUser(data.user || { ...user, verification: { ...user.verification, isEmailVerified: true } });
      setEmailOtpSent(false);
      setEmailOtpCode('');
      setDevEmailOtp(null);
      setSavedMsg(data.message);
      setTimeout(() => setSavedMsg(null), 4000);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setVerifyingEmailOtp(false);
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
    <div className="min-h-screen bg-slate-50 text-slate-800 pb-20">
      <TenantHeader
        subdomain={subdomain}
        tenant={tenant}
        openAuthRequest={authTrigger}
        onAuthChange={() => loadData()}
      />

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
        <div className="mb-6 flex items-center justify-between">
          <Link
            href={`/tenant/${subdomain}/dashboard`}
            className="text-sm font-semibold text-slate-500 hover:text-slate-900 flex items-center space-x-1.5"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Dashboard</span>
          </Link>
          {user && (
            <Link
              href={`/tenant/${subdomain}/profile/${user._id}`}
              className="text-xs font-semibold underline"
              style={{ color: primaryColor }}
            >
              Preview My Public Biodata →
            </Link>
          )}
        </div>

        {!user || !form ? (
          <div className="max-w-md mx-auto bg-white p-8 rounded-3xl border border-slate-200 shadow-sm text-center mt-10">
            <Lock className="w-10 h-10 text-slate-400 mx-auto mb-3" />
            <h2 className="text-xl font-bold text-slate-900">Sign In to Edit Your Profile</h2>
            <p className="text-sm text-slate-500 mt-2">
              Access your biodata, horoscope, partner expectations, and privacy controls.
            </p>
            <button
              type="button"
              onClick={() => setAuthTrigger({ open: true, mode: 'login', seq: Date.now() })}
              className="mt-5 px-6 py-2.5 rounded-xl text-white font-bold text-sm"
              style={{ backgroundColor: primaryColor }}
            >
              Sign In
            </button>
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-6">
            {savedMsg && (
              <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center space-x-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span className="font-medium">{savedMsg}</span>
              </div>
            )}
            {errorMsg && (
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-medium">
                {errorMsg}
              </div>
            )}

            {/* Profile Photo & Bio */}
            <section className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm space-y-5">
              <h2 className="text-lg font-bold text-slate-900 border-b pb-3">Photo & Personal Summary</h2>
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                <MediaImage
                  subdomain={subdomain}
                  src={form.photoUrl}
                  alt="Preview"
                  className="w-24 h-24 rounded-2xl object-cover border border-slate-200 shrink-0"
                />
                <div className="flex-1 w-full space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1 flex items-center space-x-1">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload Photo from Device (JPG, PNG, WEBP)</span>
                    </label>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={uploadingPhoto}
                      onChange={handlePhotoFileChange}
                      className="block w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-slate-900 file:text-white hover:file:bg-slate-800 cursor-pointer"
                    />
                    {uploadingPhoto && <span className="text-xs text-slate-500 mt-1 block">Uploading photo...</span>}
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1 flex items-center space-x-1">
                      <Camera className="w-3.5 h-3.5" />
                      <span>Or Paste Photo URL</span>
                    </label>
                    <input
                      type="text"
                      placeholder="https://... or /uploads/..."
                      value={form.photoUrl}
                      onChange={(e) => setForm({ ...form, photoUrl: e.target.value })}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">First Name</label>
                  <input
                    type="text"
                    required
                    value={form.personal.firstName}
                    onChange={(e) => updateSection('personal', 'firstName', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Last Name</label>
                  <input
                    type="text"
                    required
                    value={form.personal.lastName}
                    onChange={(e) => updateSection('personal', 'lastName', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Marital Status</label>
                  <select
                    value={form.personal.maritalStatus}
                    onChange={(e) => updateSection('personal', 'maritalStatus', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm bg-white"
                  >
                    <option value="">Not Specified</option>
                    <option value="never_married">Never Married</option>
                    <option value="divorced">Divorced</option>
                    <option value="widowed">Widowed</option>
                    <option value="separated">Separated</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Height (cm)</label>
                  <input
                    type="number"
                    value={form.personal.heightCm}
                    onChange={(e) => updateSection('personal', 'heightCm', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Weight (kg)</label>
                  <input
                    type="number"
                    value={form.personal.weightKg}
                    onChange={(e) => updateSection('personal', 'weightKg', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Mother Tongue</label>
                  <input
                    type="text"
                    value={form.personal.motherTongue}
                    onChange={(e) => updateSection('personal', 'motherTongue', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">About Me</label>
                <textarea
                  rows={3}
                  value={form.personal.aboutMe}
                  onChange={(e) => updateSection('personal', 'aboutMe', e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                />
              </div>
            </section>

            {/* Religious & Horoscope */}
            <section className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <h2 className="text-lg font-bold text-slate-900 border-b pb-3">Religious & Horoscope</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Religion</label>
                  <input
                    type="text"
                    value={form.religious.religion}
                    onChange={(e) => updateSection('religious', 'religion', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Caste</label>
                  <input
                    type="text"
                    value={form.religious.caste}
                    onChange={(e) => updateSection('religious', 'caste', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Gotra</label>
                  <input
                    type="text"
                    value={form.religious.gotra}
                    onChange={(e) => updateSection('religious', 'gotra', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Rashi</label>
                  <input
                    type="text"
                    value={form.religious.rashi}
                    onChange={(e) => updateSection('religious', 'rashi', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Nakshatra</label>
                  <input
                    type="text"
                    value={form.religious.nakshatra}
                    onChange={(e) => updateSection('religious', 'nakshatra', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Manglik</label>
                  <select
                    value={form.religious.manglik}
                    onChange={(e) => updateSection('religious', 'manglik', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm bg-white"
                  >
                    <option value="">Not Specified</option>
                    <option value="no">No</option>
                    <option value="yes">Yes</option>
                    <option value="anshik">Anshik</option>
                    <option value="dont_know">Don't Know</option>
                  </select>
                </div>
              </div>
            </section>

            {/* Career, Location & Family */}
            <section className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <h2 className="text-lg font-bold text-slate-900 border-b pb-3">Education, Career & Location</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Highest Education</label>
                  <input
                    type="text"
                    value={form.professional.highestEducation}
                    onChange={(e) => updateSection('professional', 'highestEducation', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Occupation</label>
                  <input
                    type="text"
                    value={form.professional.occupation}
                    onChange={(e) => updateSection('professional', 'occupation', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Annual Income (INR)</label>
                  <input
                    type="number"
                    value={form.professional.annualIncome}
                    onChange={(e) => updateSection('professional', 'annualIncome', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">City</label>
                  <input
                    type="text"
                    value={form.location.city}
                    onChange={(e) => updateSection('location', 'city', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">State</label>
                  <input
                    type="text"
                    value={form.location.state}
                    onChange={(e) => updateSection('location', 'state', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Diet</label>
                  <select
                    value={form.lifestyle.diet}
                    onChange={(e) => updateSection('lifestyle', 'diet', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm bg-white"
                  >
                    <option value="">Not Specified</option>
                    <option value="veg">Pure Vegetarian</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="non_veg">Non-Vegetarian</option>
                    <option value="jain">Jain</option>
                  </select>
                </div>
              </div>
            </section>

            {/* Privacy & Partner Preferences */}
            <section className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
              <h2 className="text-lg font-bold text-slate-900 border-b pb-3">Privacy & Partner Expectations</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Photo Privacy</label>
                  <select
                    value={form.privacy.photoVisibility}
                    onChange={(e) => updateSection('privacy', 'photoVisibility', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm bg-white"
                  >
                    <option value="public">Visible to All Members</option>
                    <option value="blurred">Blur Until Connected</option>
                    <option value="request_only">Request Only</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Partner Min Age</label>
                  <input
                    type="number"
                    value={form.preferences.minAge}
                    onChange={(e) => updateSection('preferences', 'minAge', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Partner Max Age</label>
                  <input
                    type="number"
                    value={form.preferences.maxAge}
                    onChange={(e) => updateSection('preferences', 'maxAge', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Partner Min Height (cm)</label>
                  <input
                    type="number"
                    value={form.preferences.minHeightCm}
                    onChange={(e) => updateSection('preferences', 'minHeightCm', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Partner Max Height (cm)</label>
                  <input
                    type="number"
                    value={form.preferences.maxHeightCm}
                    onChange={(e) => updateSection('preferences', 'maxHeightCm', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Min Partner Income (INR)</label>
                  <input
                    type="number"
                    value={form.preferences.minAnnualIncome}
                    onChange={(e) => updateSection('preferences', 'minAnnualIncome', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Preferred Religions (comma separated)</label>
                  <input
                    type="text"
                    placeholder="Hindu, Jain"
                    value={form.preferences.religionsText}
                    onChange={(e) => updateSection('preferences', 'religionsText', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Preferred Castes (comma separated)</label>
                  <input
                    type="text"
                    placeholder="Brahmin, Patel"
                    value={form.preferences.castesText}
                    onChange={(e) => updateSection('preferences', 'castesText', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Preferred Cities (comma separated)</label>
                  <input
                    type="text"
                    placeholder="Mumbai, Bangalore, Pune"
                    value={form.preferences.locationsText}
                    onChange={(e) => updateSection('preferences', 'locationsText', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Preferred Diet (veg, jain, eggetarian)</label>
                  <input
                    type="text"
                    placeholder="veg, jain"
                    value={form.preferences.dietText}
                    onChange={(e) => updateSection('preferences', 'dietText', e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              </div>
            </section>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="px-8 py-3.5 rounded-2xl text-white font-bold text-sm shadow-lg hover:opacity-90 transition flex items-center space-x-2 disabled:opacity-50"
                style={{ backgroundColor: primaryColor }}
              >
                <Save className="w-4 h-4" />
                <span>{saving ? 'Saving Changes...' : 'Save Profile & Preferences'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Independent KYC Verification Submission Card */}
        {user && (
          <section className="mt-8 bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div className="flex items-center space-x-2">
                <ShieldCheck className="w-5 h-5" style={{ color: primaryColor }} />
                <h2 className="text-lg font-bold text-slate-900">Identity Verification (KYC Badge)</h2>
              </div>
              <span
                className={`px-3 py-1 rounded-full text-xs font-bold uppercase ${
                  user.verification?.kycStatus === 'approved'
                    ? 'bg-emerald-100 text-emerald-800'
                    : user.verification?.kycStatus === 'pending'
                    ? 'bg-amber-100 text-amber-800'
                    : user.verification?.kycStatus === 'rejected'
                    ? 'bg-rose-100 text-rose-800'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                Status: {(user.verification?.kycStatus || 'not_submitted').replace('_', ' ')}
              </span>
            </div>

            {user.verification?.kycNotes && (
              <p className="text-xs p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-700">
                <strong>Admin Note:</strong> {user.verification.kycNotes}
              </p>
            )}

            {user.verification?.idDocumentUrl && (
              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                <span className="flex items-center space-x-2 text-slate-700 font-semibold">
                  <FileText className="w-4 h-4 text-slate-500" />
                  <span>Submitted Document ({user.verification?.idType || 'ID Proof'})</span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    openProtectedMedia(user.verification.idDocumentUrl, { subdomain }).catch((err) =>
                      setErrorMsg(err.message)
                    )
                  }
                  className="text-rose-600 font-bold hover:underline inline-flex items-center space-x-1"
                >
                  <span>View Document</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <form onSubmit={handleKycSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">ID Document Type</label>
                <select
                  value={kycIdType}
                  onChange={(e) => setKycIdType(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white"
                >
                  <option value="Aadhaar Card">Aadhaar Card</option>
                  <option value="Passport">Passport</option>
                  <option value="PAN Card">PAN Card</option>
                  <option value="Driving License">Driving License</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Attach File (JPG, PNG, PDF)</label>
                <input
                  type="file"
                  required
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => setKycFile(e.target.files?.[0] || null)}
                  className="block w-full text-xs text-slate-600 file:mr-2 file:py-2 file:px-3 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-slate-100 file:text-slate-800 hover:file:bg-slate-200 cursor-pointer"
                />
              </div>

              <button
                type="submit"
                disabled={uploadingKyc || !kycFile}
                className="py-2.5 px-4 rounded-xl bg-slate-900 text-white font-bold text-xs shadow hover:bg-slate-800 transition disabled:opacity-50"
              >
                {uploadingKyc ? 'Submitting...' : 'Submit ID for Verification'}
              </button>
            </form>
          </section>
        )}

        {/* Security & Change Password Card */}
        {user && (
          <section className="mt-8 bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-sm space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div className="flex items-center space-x-2">
                <Lock className="w-5 h-5" style={{ color: primaryColor }} />
                <h2 className="text-lg font-bold text-slate-900">Account Security &amp; Email Verification</h2>
              </div>
              {user.verification?.isEmailVerified ? (
                <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold flex items-center space-x-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Email Verified</span>
                </span>
              ) : (
                <span className="px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold">
                  Email Unverified
                </span>
              )}
            </div>

            {!user.verification?.isEmailVerified && (
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-600 flex items-center space-x-2">
                    <Mail className="w-4 h-4 text-slate-500 shrink-0" />
                    <span>
                      Verify <strong className="text-slate-900">{user.email}</strong> via 6-digit OTP code.
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={verifyingEmailOtp}
                    onClick={handleSendEmailOtp}
                    className="px-4 py-2 rounded-xl text-white font-bold text-xs shadow hover:opacity-90 disabled:opacity-50"
                    style={{ backgroundColor: primaryColor }}
                  >
                    {emailOtpSent ? 'Resend OTP' : 'Send Verification OTP'}
                  </button>
                </div>

                {devEmailOtp && (
                  <div className="text-xs p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
                    Local Dev Preview (SMTP not configured): Your verification code is{' '}
                    <strong className="font-mono">{devEmailOtp}</strong>
                  </div>
                )}

                {emailOtpSent && (
                  <form onSubmit={handleVerifyEmailOtp} className="flex flex-wrap items-center gap-3">
                    <input
                      type="text"
                      required
                      placeholder="Enter 6-digit OTP"
                      value={emailOtpCode}
                      onChange={(e) => setEmailOtpCode(e.target.value)}
                      className="px-3.5 py-2 rounded-xl border border-slate-300 text-sm bg-white"
                    />
                    <button
                      type="submit"
                      disabled={verifyingEmailOtp}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
                    >
                      Verify Email
                    </button>
                  </form>
                )}
              </div>
            )}

            <form onSubmit={handlePasswordChange} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Current Password</label>
                <input
                  type="password"
                  required
                  value={pwdForm.currentPassword}
                  onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">New Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={pwdForm.newPassword}
                  onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Confirm New Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={pwdForm.confirmPassword}
                  onChange={(e) => setPwdForm({ ...pwdForm, confirmPassword: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={savingPwd}
                className="py-2.5 px-4 rounded-xl bg-slate-900 text-white font-bold text-xs shadow hover:bg-slate-800 transition disabled:opacity-50"
              >
                {savingPwd ? 'Updating...' : 'Change Password'}
              </button>
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
