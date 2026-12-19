import { NextResponse } from 'next/server';

const ROOT_DOMAINS = new Set([
  'localhost',
  '127.0.0.1',
  'matrimonysaas.com',
  'www.matrimonysaas.com'
]);

const CONFIGURED_ROOT_DOMAIN = (process.env.NEXT_PUBLIC_ROOT_DOMAIN || '')
  .trim()
  .toLowerCase()
  .replace(/^www\./, '');

if (CONFIGURED_ROOT_DOMAIN) {
  ROOT_DOMAINS.add(CONFIGURED_ROOT_DOMAIN);
  ROOT_DOMAINS.add(`www.${CONFIGURED_ROOT_DOMAIN}`);
}

export function middleware(req) {
  const url = req.nextUrl;
  const hostname = req.headers.get('host') || '';
  const currentHost = hostname.split(':')[0].toLowerCase();

  if (
    ROOT_DOMAINS.has(currentHost) ||
    currentHost.endsWith('.vercel.app')
  ) {
    return NextResponse.next();
  }

  let tenantKey = null;

  // Localhost subdomain: e.g. "kalyan.localhost"
  if (currentHost.endsWith('.localhost')) {
    tenantKey = currentHost.replace('.localhost', '');
  }
  // Configured platform root subdomain: e.g. "kalyan.yourdomain.com"
  else if (CONFIGURED_ROOT_DOMAIN && currentHost.endsWith(`.${CONFIGURED_ROOT_DOMAIN}`)) {
    const sub = currentHost.replace(`.${CONFIGURED_ROOT_DOMAIN}`, '');
    if (sub && sub !== 'www') {
      tenantKey = sub;
    }
  }
  // Default platform subdomain: e.g. "kalyan.matrimonysaas.com"
  else if (currentHost.endsWith('.matrimonysaas.com')) {
    const sub = currentHost.replace('.matrimonysaas.com', '');
    if (sub && sub !== 'www') {
      tenantKey = sub;
    }
  }
  // Custom domain mapped directly by an agency: e.g. "royalmatrimony.com"
  else if (currentHost.includes('.')) {
    tenantKey = currentHost.replace(/^www\./, '');
  }

  if (tenantKey && !url.pathname.startsWith('/api') && !url.pathname.startsWith('/_next') && !url.pathname.startsWith('/tenant/')) {
    return NextResponse.rewrite(new URL(`/tenant/${tenantKey}${url.pathname}`, req.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - api (API routes)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     */
    '/((?!api|_next/static|_next/image|favicon.ico).*)',
  ],
};
