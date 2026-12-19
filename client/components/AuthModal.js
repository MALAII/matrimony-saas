'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, LogIn, UserPlus, KeyRound } from 'lucide-react';
import { apiRequest, setAuthSession } from '../lib/api';

const INITIAL_REG = {
  firstName: '',
  lastName: '',
  gender: 'female',
  email: '',
  phone: '',
  password: '',
  dob: '',
  religion: '',
  caste: '',
  city: '',
  highestEducation: '',
  occupation: ''
};

export default function AuthModal({
  isOpen,
  initialMode = 'login',
  onClose,
  subdomain,
  tenantName,
  primaryColor = '#E11D48',
  quotaReached = false,
  onSuccess
}) {
  const [mode, setMode] = useState(initialMode);
  const [loginForm, setLoginForm] = useState({ loginIdentifier: '', password: '' });
  const [regForm, setRegForm] = useState(INITIAL_REG);
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [resetForm, setResetForm] = useState({ otp: '', newPassword: '', confirmPassword: '' });
  const [devOtpBanner, setDevOtpBanner] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError(null);
      setSuccessMsg(null);
      setDevOtpBanner(null);
    }
  }, [isOpen, initialMode]);

  if (!isOpen) return null;

  const handleLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const data = await apiRequest('/api/auth/login', {
        subdomain,
        method: 'POST',
        body: loginForm
      });
      setAuthSession(subdomain, data.token, data.user);
      setSuccessMsg(`Welcome back, ${data.user?.personal?.firstName || 'Member'}!`);
      onSuccess?.(data);
      setTimeout(() => onClose(), 800);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const data = await apiRequest('/api/auth/register', {
        subdomain,
        method: 'POST',
        body: regForm
      });
      setAuthSession(subdomain, data.token, data.user);
      setSuccessMsg('Profile created & logged in! You can now browse and send interests.');
      onSuccess?.(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setDevOtpBanner(null);

    try {
      const data = await apiRequest('/api/auth/forgot-password', {
        subdomain,
        method: 'POST',
        body: { loginIdentifier: forgotIdentifier }
      });
      if (data.devPreviewOtp) {
        setDevOtpBanner(data.devPreviewOtp);
      }
      setMode('reset');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (resetForm.newPassword !== resetForm.confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest('/api/auth/reset-password', {
        subdomain,
        method: 'POST',
        body: {
          loginIdentifier: forgotIdentifier,
          otp: resetForm.otp,
          newPassword: resetForm.newPassword
        }
      });
      setDevOtpBanner(null);
      setResetForm({ otp: '', newPassword: '', confirmPassword: '' });
      setSuccessMsg(data.message || 'Password reset successful. Please sign in.');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-lg w-full p-7 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-start mb-5">
          <div>
            <h3 className="text-2xl font-bold text-slate-900">
              {mode === 'login'
                ? 'Member Sign In'
                : mode === 'register'
                  ? 'Create Matrimony Profile'
                  : mode === 'forgot'
                    ? 'Forgot Password'
                    : 'Enter Reset Code'}
            </h3>
            <p className="text-xs text-slate-500 font-mono mt-0.5">
              Portal: {tenantName || subdomain}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 text-2xl font-bold leading-none"
          >
            ×
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        {(mode === 'login' || mode === 'register') && (
          <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl mb-5">
            <button
              type="button"
              onClick={() => { setMode('login'); setError(null); setSuccessMsg(null); }}
              className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition ${
                mode === 'login' ? 'bg-white shadow text-slate-900' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
            <button
              type="button"
              onClick={() => { setMode('register'); setError(null); setSuccessMsg(null); }}
              className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition ${
                mode === 'register' ? 'bg-white shadow text-slate-900' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Register Free</span>
            </button>
          </div>
        )}

        {successMsg ? (
          <div className="text-center py-8">
            <CheckCircle2 className="w-16 h-16 text-emerald-600 mx-auto mb-3" />
            <h4 className="text-xl font-bold text-slate-900">Success!</h4>
            <p className="text-slate-600 mt-2 text-sm">{successMsg}</p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 px-6 py-2.5 rounded-xl text-white font-semibold text-sm"
              style={{ backgroundColor: primaryColor }}
            >
              Continue
            </button>
          </div>
        ) : (
          <>
            {error && (
              <div className="mb-4 p-3 bg-rose-50 text-rose-700 text-sm rounded-xl border border-rose-200">
                {error}
              </div>
            )}

            {mode === 'login' ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email or Phone Number
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="you@example.com or phone"
                    value={loginForm.loginIdentifier}
                    onChange={(e) => setLoginForm({ ...loginForm, loginIdentifier: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-slate-700">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setForgotIdentifier(loginForm.loginIdentifier);
                        setError(null);
                        setDevOtpBanner(null);
                        setMode('forgot');
                      }}
                      className="text-[11px] font-bold hover:underline"
                      style={{ color: primaryColor }}
                    >
                      Forgot Password?
                    </button>
                  </div>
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
                  disabled={loading}
                  className="w-full py-3 rounded-xl text-white font-bold shadow hover:opacity-95 transition disabled:opacity-50"
                  style={{ backgroundColor: primaryColor }}
                >
                  {loading ? 'Signing In...' : 'Sign In'}
                </button>
              </form>
            ) : mode === 'forgot' ? (
              <form onSubmit={handleForgotPassword} className="space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed">
                  Enter your registered email address or phone number on <strong>{tenantName || subdomain}</strong> and we will send a 6-digit verification code to reset your password.
                </p>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email or Phone Number
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="member@example.com"
                    value={forgotIdentifier}
                    onChange={(e) => setForgotIdentifier(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 rounded-xl text-white font-bold shadow hover:opacity-95 transition disabled:opacity-50 flex items-center justify-center space-x-2"
                  style={{ backgroundColor: primaryColor }}
                >
                  <KeyRound className="w-4 h-4" />
                  <span>{loading ? 'Sending Reset Code...' : 'Send Reset Code'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('login'); setError(null); }}
                  className="w-full py-2 text-xs font-bold text-slate-500 hover:text-slate-900"
                >
                  &larr; Back to Sign In
                </button>
              </form>
            ) : mode === 'reset' ? (
              <form onSubmit={handleResetPassword} className="space-y-4">
                {devOtpBanner && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                    Local Dev Preview (SMTP not configured): Your reset code is{' '}
                    <strong className="font-mono">{devOtpBanner}</strong>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">6-Digit Reset Code</label>
                  <input
                    type="text"
                    required
                    placeholder="123456"
                    value={resetForm.otp}
                    onChange={(e) => setResetForm({ ...resetForm, otp: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-mono tracking-widest"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">New Password</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    placeholder="••••••••"
                    value={resetForm.newPassword}
                    onChange={(e) => setResetForm({ ...resetForm, newPassword: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm New Password</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    placeholder="••••••••"
                    value={resetForm.confirmPassword}
                    onChange={(e) => setResetForm({ ...resetForm, confirmPassword: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 rounded-xl text-white font-bold shadow hover:opacity-95 transition disabled:opacity-50"
                  style={{ backgroundColor: primaryColor }}
                >
                  {loading ? 'Resetting Password...' : 'Reset Password'}
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('login'); setError(null); }}
                  className="w-full py-2 text-xs font-bold text-slate-500 hover:text-slate-900"
                >
                  &larr; Back to Sign In
                </button>
              </form>
            ) : (
              <form onSubmit={handleRegister} className="space-y-4">
                {quotaReached && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                    <strong>Registration Capacity Reached:</strong> This agency has reached its member capacity limit. New registrations are temporarily closed until the agency upgrades its plan.
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">First Name</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Priya"
                      value={regForm.firstName}
                      onChange={(e) => setRegForm({ ...regForm, firstName: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Last Name</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Sharma"
                      value={regForm.lastName}
                      onChange={(e) => setRegForm({ ...regForm, lastName: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Gender</label>
                    <select
                      value={regForm.gender}
                      onChange={(e) => setRegForm({ ...regForm, gender: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                    >
                      <option value="female">Bride (Female)</option>
                      <option value="male">Groom (Male)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Date of Birth</label>
                    <input
                      type="date"
                      required
                      value={regForm.dob}
                      onChange={(e) => setRegForm({ ...regForm, dob: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Email</label>
                    <input
                      type="email"
                      required
                      placeholder="name@gmail.com"
                      value={regForm.email}
                      onChange={(e) => setRegForm({ ...regForm, email: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Phone Number</label>
                    <input
                      type="tel"
                      required
                      placeholder="9876543210"
                      value={regForm.phone}
                      onChange={(e) => setRegForm({ ...regForm, phone: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Account Password</label>
                  <input
                    type="password"
                    required
                    placeholder="••••••••"
                    value={regForm.password}
                    onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Religion</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Hindu"
                      value={regForm.religion}
                      onChange={(e) => setRegForm({ ...regForm, religion: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">City (Optional)</label>
                    <input
                      type="text"
                      placeholder="e.g. Chennai"
                      value={regForm.city}
                      onChange={(e) => setRegForm({ ...regForm, city: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || quotaReached}
                  className="w-full py-3 rounded-xl text-white font-bold shadow hover:opacity-95 transition mt-2 disabled:opacity-50"
                  style={{ backgroundColor: primaryColor }}
                >
                  {loading ? 'Creating Profile...' : quotaReached ? 'Member Capacity Reached' : 'Complete Registration'}
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
