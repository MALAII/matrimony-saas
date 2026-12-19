import './globals.css';

export const metadata = {
  title: 'Matrimony SaaS Platform | Launch Your Branded Matrimony Service',
  description: 'Enterprise multi-tenant white-label matrimony software for matchmaking companies, community organizations, and entrepreneurs.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      </head>
      <body className="min-h-screen flex flex-col">{children}</body>
    </html>
  );
}
