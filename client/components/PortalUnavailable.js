'use client';

import React from 'react';
import Link from 'next/link';
import { AlertTriangle, Clock, Heart, ShieldAlert } from 'lucide-react';

export default function PortalUnavailable({ subdomain, error }) {
  const code = error?.code || error?.data?.code;
  const subState = error?.data?.subscriptionState;
  const portalName = error?.data?.portalName || subdomain;

  const isExpired = code === 'SUBSCRIPTION_EXPIRED';
  const isSuspended = code === 'TENANT_SUSPENDED' || code === 'SUBSCRIPTION_CANCELED';

  const formatDate = (val) => {
    if (!val) return null;
    try {
      return new Date(val).toLocaleDateString();
    } catch {
      return null;
    }
  };

  const expiredDateText = formatDate(subState?.expiresAt);

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <div className="max-w-md w-full bg-white p-8 rounded-3xl shadow-sm border border-slate-200 text-center space-y-4">
        {isExpired ? (
          <Clock className="w-12 h-12 text-amber-500 mx-auto" />
        ) : isSuspended ? (
          <ShieldAlert className="w-12 h-12 text-rose-500 mx-auto" />
        ) : (
          <Heart className="w-12 h-12 text-slate-400 mx-auto" />
        )}

        <h2 className="text-2xl font-bold text-slate-900">
          {isExpired
            ? 'Agency Subscription Expired'
            : isSuspended
            ? 'Portal Temporarily Unavailable'
            : 'Portal Not Found'}
        </h2>

        {isExpired ? (
          <div className="space-y-2 text-sm text-slate-600">
            <p>
              The SaaS subscription for <strong className="text-slate-900">{portalName}</strong>{' '}
              {expiredDateText ? `expired on ${expiredDateText}.` : 'has expired.'}
            </p>
            <p className="text-xs text-slate-500">
              All member profiles and records are safely preserved. An agency administrator can sign in to renew the subscription and restore instant access.
            </p>
          </div>
        ) : isSuspended ? (
          <p className="text-sm text-slate-600">
            {error?.message || 'This matrimony portal is currently suspended or unavailable.'}
          </p>
        ) : (
          <p className="text-sm text-slate-600">
            The matrimony portal for subdomain <code className="text-rose-600 font-mono">&quot;{subdomain}&quot;</code> does not exist or is unavailable.
          </p>
        )}

        <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
          {isExpired && (
            <Link
              href={`/tenant/${subdomain}/admin`}
              className="px-5 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition inline-flex items-center justify-center space-x-1.5"
            >
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              <span>Agency Admin Renewal</span>
            </Link>
          )}
          <Link
            href="/"
            className={`px-5 py-2.5 rounded-xl text-sm font-semibold transition inline-flex items-center justify-center ${
              isExpired
                ? 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                : 'bg-slate-900 text-white hover:bg-slate-800'
            }`}
          >
            Back to Platform Home
          </Link>
        </div>
      </div>
    </div>
  );
}
