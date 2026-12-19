/**
 * Escapes user-controlled or tenant-supplied text before interpolating into HTML email templates.
 */
const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\//g, '&#x2F;');

const sanitizeHexColor = (color, fallback = '#E11D48') => {
  const raw = String(color || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : fallback;
};

const sanitizeHttpUrl = (rawUrl) => {
  const str = String(rawUrl || '').trim();
  if (!str) return '';
  try {
    const parsed = new URL(str);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Ignore non-URL relative links in email buttons
  }
  return '';
};

const renderEmailLayout = ({
  brandName = 'MatrimonyCloud SaaS',
  primaryColor = '#E11D48',
  preheader = '',
  heading = '',
  greeting = '',
  paragraphs = [],
  highlightCode = '',
  highlightLabel = '',
  detailRows = [],
  ctaLabel = '',
  ctaUrl = '',
  footerNote = ''
}) => {
  const safeBrand = escapeHtml(brandName);
  const safeColor = sanitizeHexColor(primaryColor);
  const safePreheader = escapeHtml(preheader);
  const safeHeading = escapeHtml(heading);
  const safeGreeting = greeting ? `<p style="margin:0 0 14px;font-size:15px;line-height:1.5;color:#1e293b;">${escapeHtml(greeting)}</p>` : '';

  const bodyHtml = paragraphs
    .filter(Boolean)
    .map(
      (p) =>
        `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#334155;">${escapeHtml(p)}</p>`
    )
    .join('');

  const highlightHtml = highlightCode
    ? `<div style="margin:20px 0;padding:18px 16px;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;text-align:center;">
        ${highlightLabel ? `<div style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:#64748b;margin-bottom:8px;">${escapeHtml(highlightLabel)}</div>` : ''}
        <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:30px;font-weight:700;letter-spacing:6px;color:#0f172a;">${escapeHtml(highlightCode)}</div>
      </div>`
    : '';

  const detailsHtml =
    Array.isArray(detailRows) && detailRows.length > 0
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:18px 0;border-collapse:collapse;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
          ${detailRows
            .filter((row) => row && row.label)
            .map(
              (row) => `<tr>
                <td style="padding:10px 14px;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;width:42%;">${escapeHtml(row.label)}</td>
                <td style="padding:10px 14px;font-size:13px;font-weight:600;color:#0f172a;border-bottom:1px solid #e2e8f0;">${escapeHtml(row.value ?? '')}</td>
              </tr>`
            )
            .join('')}
        </table>`
      : '';

  const safeCtaUrl = sanitizeHttpUrl(ctaUrl);
  const ctaHtml =
    ctaLabel && safeCtaUrl
      ? `<div style="margin:22px 0 12px;">
          <a href="${escapeHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;background-color:${safeColor};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;border-radius:8px;">${escapeHtml(ctaLabel)}</a>
        </div>`
      : '';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>${safeHeading || safeBrand}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <span style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;">${safePreheader}</span>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:20px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
          <tr>
            <td style="background-color:${safeColor};padding:20px 24px;">
              <div style="font-size:18px;font-weight:700;color:#ffffff;letter-spacing:0.01em;">${safeBrand}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              ${safeHeading ? `<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#0f172a;">${safeHeading}</h1>` : ''}
              ${safeGreeting}
              ${bodyHtml}
              ${highlightHtml}
              ${detailsHtml}
              ${ctaHtml}
              <p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#64748b;">
                ${escapeHtml(footerNote || `Sent securely on behalf of ${brandName}.`)}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textParts = [
    brandName,
    heading ? `\n${heading}\n` : '',
    greeting,
    ...paragraphs,
    highlightCode ? `${highlightLabel ? `${highlightLabel}: ` : ''}${highlightCode}` : '',
    ...(detailRows || [])
      .filter((r) => r && r.label)
      .map((r) => `${r.label}: ${r.value ?? ''}`),
    ctaLabel && safeCtaUrl ? `${ctaLabel}: ${safeCtaUrl}` : '',
    footerNote || `Sent securely by ${brandName}.`
  ].filter(Boolean);

  return {
    html,
    text: textParts.join('\n\n')
  };
};

const buildOtpEmail = ({
  portalName = 'Matrimony Portal',
  primaryColor = '#E11D48',
  firstName = 'Member',
  otp,
  purpose = 'email_verification',
  expiryMinutes = 10
}) => {
  const isReset = purpose === 'password_reset';
  const subject = isReset
    ? `Password Reset Code — ${portalName}`
    : `Verify Your Email — ${portalName}`;
  const heading = isReset ? 'Password Reset Verification Code' : 'Verify Your Email Address';
  const intro = isReset
    ? `We received a request to reset your ${portalName} password. Enter the verification code below within ${expiryMinutes} minutes:`
    : `Use the verification code below to confirm your email address on ${portalName}. This code expires in ${expiryMinutes} minutes:`;

  const rendered = renderEmailLayout({
    brandName: portalName,
    primaryColor,
    preheader: `${heading} for ${portalName}`,
    heading,
    greeting: `Hi ${firstName},`,
    paragraphs: [intro],
    highlightLabel: 'One-Time Verification Code',
    highlightCode: otp,
    footerNote: isReset
      ? 'If you did not request a password reset, you can safely ignore this message.'
      : `Do not share this verification code with anyone. Valid only for your ${portalName} account.`
  });

  return { subject, ...rendered };
};

const buildWelcomeEmail = ({
  portalName = 'Matrimony Portal',
  primaryColor = '#E11D48',
  firstName = 'Member',
  portalUrl = ''
}) => {
  const subject = `Welcome to ${portalName}!`;
  const rendered = renderEmailLayout({
    brandName: portalName,
    primaryColor,
    preheader: `Your profile is live on ${portalName}`,
    heading: `Welcome to ${portalName}`,
    greeting: `Hi ${firstName},`,
    paragraphs: [
      `Your matrimony profile is now registered on ${portalName}.`,
      'Verify your email address, complete partner preferences, and upload your Government ID from your Profile Editor to earn a Verified badge.'
    ],
    ctaLabel: portalUrl ? 'Open Portal' : '',
    ctaUrl: portalUrl,
    footerNote: `Warm regards, ${portalName}`
  });

  return { subject, ...rendered };
};

const buildAgencyWelcomeEmail = ({
  companyName = 'Your Agency',
  subdomain = '',
  portalUrl = '',
  planName = 'Trial',
  maxMembers = 500
}) => {
  const subject = `Welcome to MatrimonyCloud SaaS — ${companyName} Portal Ready`;
  const rendered = renderEmailLayout({
    brandName: 'MatrimonyCloud SaaS',
    primaryColor: '#E11D48',
    preheader: `${companyName} white-label portal is ready`,
    heading: 'Your Agency Portal Is Live',
    greeting: `Hello ${companyName} Team,`,
    paragraphs: [
      'Your white-label matrimony portal has been provisioned with strict tenant isolation, member KYC moderation tools, and integrated membership billing.'
    ],
    detailRows: [
      { label: 'Agency Name', value: companyName },
      { label: 'Portal Subdomain', value: subdomain },
      { label: 'Subscription Plan', value: planName },
      { label: 'Member Quota', value: String(maxMembers) }
    ],
    ctaLabel: portalUrl ? 'Open Agency Portal' : '',
    ctaUrl: portalUrl,
    footerNote: 'Thank you for choosing MatrimonyCloud SaaS.'
  });

  return { subject, ...rendered };
};

const buildSubscriptionAlertEmail = ({
  portalName = 'Your Agency',
  primaryColor = '#E11D48',
  subdomain = '',
  alertKind = 'subscription_expiring',
  subject = '',
  title = 'Subscription Update',
  planName = '',
  message = '',
  expiresAt = null,
  graceEndsAt = null,
  adminUrl = ''
}) => {
  const rows = [
    { label: 'Agency', value: portalName },
    { label: 'Subdomain', value: subdomain },
    { label: 'Plan', value: planName || 'Current Plan' }
  ];
  if (expiresAt) {
    rows.push({ label: 'Expiry Date', value: new Date(expiresAt).toISOString().slice(0, 10) });
  }
  if (graceEndsAt && alertKind === 'subscription_grace_period') {
    rows.push({ label: 'Grace Ends', value: new Date(graceEndsAt).toISOString().slice(0, 10) });
  }

  const rendered = renderEmailLayout({
    brandName: portalName,
    primaryColor,
    preheader: title,
    heading: title,
    greeting: `Hello ${portalName} Team,`,
    paragraphs: [
      message,
      'Sign in to your Agency Admin Backoffice to review and renew your platform subscription.'
    ],
    detailRows: rows,
    ctaLabel: adminUrl ? 'Manage Subscription' : '',
    ctaUrl: adminUrl,
    footerNote: `Sent exclusively to authorized administrators of ${portalName}.`
  });

  return { subject: subject || `${title} — ${portalName}`, ...rendered };
};

const buildPaymentReceiptEmail = ({
  portalName = 'MatrimonyCloud SaaS',
  primaryColor = '#E11D48',
  recipientName = 'Valued Customer',
  subject = '',
  heading = 'Payment Receipt',
  intro = 'Thank you for your verified payment.',
  detailRows = [],
  footerNote = ''
}) => {
  const rendered = renderEmailLayout({
    brandName: portalName,
    primaryColor,
    preheader: subject || heading,
    heading,
    greeting: `Hi ${recipientName},`,
    paragraphs: [intro],
    detailRows,
    footerNote: footerNote || `Keep this receipt for your billing records on ${portalName}.`
  });

  return { subject: subject || `${heading} — ${portalName}`, ...rendered };
};

const buildKycStatusEmail = ({
  portalName = 'Matrimony Portal',
  primaryColor = '#E11D48',
  firstName = 'Member',
  approved = false,
  notes = ''
}) => {
  const subject = approved
    ? `Government ID Verified — ${portalName}`
    : `KYC Document Review Update — ${portalName}`;
  const paragraphs = approved
    ? [
        `Congratulations! Your Government ID has been approved by the ${portalName} moderation team.`,
        'Your Verified badge is now active on your profile.'
      ]
    : [
        `Your recent KYC submission on ${portalName} requires attention before approval.`,
        notes ? `Moderator Notes: ${notes}` : 'Please upload a clearer photo or PDF copy of your valid Government ID.'
      ];

  const rendered = renderEmailLayout({
    brandName: portalName,
    primaryColor,
    preheader: subject,
    heading: approved ? 'KYC Verification Approved' : 'KYC Verification Update',
    greeting: `Hi ${firstName},`,
    paragraphs,
    footerNote: `Warm regards, ${portalName} Moderation Team`
  });

  return { subject, ...rendered };
};

const buildInterestNotificationEmail = ({
  portalName = 'Matrimony Portal',
  primaryColor = '#E11D48',
  recipientFirstName = 'Member',
  senderName = 'A member'
}) => {
  const subject = `New Match Interest from ${senderName} — ${portalName}`;
  const rendered = renderEmailLayout({
    brandName: portalName,
    primaryColor,
    preheader: `${senderName} sent you a match interest on ${portalName}`,
    heading: 'You Have a New Match Interest',
    greeting: `Hi ${recipientFirstName},`,
    paragraphs: [
      `${senderName} has expressed interest in your profile on ${portalName}.`,
      'Sign in to your Dashboard to view profile details and respond.'
    ],
    footerNote: `Warm regards, ${portalName}`
  });

  return { subject, ...rendered };
};

const buildAdminPasswordResetEmail = ({
  portalName = 'Matrimony Portal',
  primaryColor = '#E11D48',
  adminFirstName = 'Administrator',
  initiatedBy = 'Platform Support',
  resetUrl = '',
  expiryMinutes = 30
}) => {
  const subject = `Administrator Password Reset — ${portalName}`;
  const rendered = renderEmailLayout({
    brandName: portalName,
    primaryColor,
    preheader: `Password reset initiated for ${portalName} administrator account`,
    heading: 'Agency Administrator Password Reset',
    greeting: `Hi ${adminFirstName},`,
    paragraphs: [
      `A platform administrator (${initiatedBy}) initiated a password reset for your ${portalName} administrator account.`,
      `Use the secure reset link below within ${expiryMinutes} minutes. This link is single-use and expires automatically.`
    ],
    ctaLabel: resetUrl ? 'Set New Admin Password' : '',
    ctaUrl: resetUrl,
    footerNote: `If you did not expect this administrator reset, contact ${portalName} / platform support immediately.`
  });

  return { subject, ...rendered };
};

module.exports = {
  escapeHtml,
  sanitizeHexColor,
  sanitizeHttpUrl,
  renderEmailLayout,
  buildOtpEmail,
  buildWelcomeEmail,
  buildAgencyWelcomeEmail,
  buildSubscriptionAlertEmail,
  buildPaymentReceiptEmail,
  buildKycStatusEmail,
  buildInterestNotificationEmail,
  buildAdminPasswordResetEmail
};
