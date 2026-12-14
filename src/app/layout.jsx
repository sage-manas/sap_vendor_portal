import localFont from "next/font/local";
import Script from "next/script";
import { headers } from "next/headers";
import "./globals.css";
import { ShellProvider } from "@/lib/shell-context";
import { PortalProvider } from "@/lib/portal-context";
import { ThemeProvider } from "@/lib/theme-context";
import PortalLayout from "@/components/portal/PortalLayout";

// Runs before first paint to resolve the theme and avoid a light→dark flash.
// Dark is the default (redesign v2); light only when the user picked it.
const themeScript = `(function(){try{var t=localStorage.getItem('vc-theme');if(t!=='light'){t='dark';}var r=document.documentElement;if(t==='dark'){r.classList.add('dark');}r.style.colorScheme=t;}catch(e){}})();`;

// The font is self-hosted (src/app/fonts) rather than loaded through
// next/font/google, which downloads it from fonts.gstatic.com during every
// build — a network hiccup there failed CI's frontend build with nothing wrong
// in the code.
//
// Inter, one variable file for the whole interface: it carries Latin Extended
// and the rupee sign (U+20B9), so no second face is needed for amounts.
// Identifiers and amounts use its tabular figures (.mono / .num in
// globals.css). adjustFontFallback is off: its size-adjusted Arial face would
// otherwise be the one the browser shows while Inter loads, at a different
// width from the system fallback.
const inter = localFont({
  src: "./fonts/InterVariable.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
  adjustFontFallback: false,
});

export const metadata = {
  title: "Supplier Portal",
  description: "Register as a supplier, quote for requests, manage purchase orders and shipments, submit invoices, and track payments — all in one place.",
};

export default async function RootLayout({ children }) {
  // Minted per request in src/proxy.js. The theme script is inline, so it only
  // runs under the Content-Security-Policy if it carries this.
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html
      lang="en"
      className={`${inter.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <Script
          id="theme-script"
          strategy="beforeInteractive"
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: themeScript }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-base text-text-primary" suppressHydrationWarning>
        <a href="#main-content" className="skip-link">Skip to main content</a>
        <ThemeProvider>
          <ShellProvider>
            <PortalProvider>
              <PortalLayout>
                {children}
              </PortalLayout>
            </PortalProvider>
          </ShellProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
