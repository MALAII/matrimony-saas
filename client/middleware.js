import { NextResponse } from 'next/server';

const ROOT_DOMAINS = new Set([
  'localhost',
  '127.0.0.1',
  'matrimonysaas.com',
  'www.matrimonysaas.com'
]);

export function middleware(req) {
  const url = req.nextUrl;
  const hostname = req.headers.get('host') || '';
  const currentHost = hostname.split(':')[0].toLowerCase();

  if (ROOT_DOMAINS.has(currentHost)) {
    return NextResponse.next();
  }

  let tenantKey = null;

  // Localhost subdomain: e.g. "kalyan.localhost"
  if (currentHost.endsWith('.localhost')) {
    tenantKey = currentHost.replace('.localhost', '');
  }
  // Platform subdomain: e.g. "kalyan.matrimonysaas.com"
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
