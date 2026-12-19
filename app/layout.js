import '@fontsource-variable/instrument-sans';
import './globals.css';

export const metadata = {
  title: 'Interior review',
  description: 'Walk through the latest version of your interior design.',
  robots: { index: false }, // client pages are shared by link, not found by search
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
