import type { Metadata, Viewport } from "next";
import { Inter, Lora, Oswald } from "next/font/google";
import "./globals.css";
import { APP_NAME } from "@/shared/app";
import { DESCRIPTION, SITE_TITLE, siteUrl } from "@/shared/site";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const oswald = Oswald({ subsets: ["latin"], weight: ["500", "700"], variable: "--font-oswald" });
const lora = Lora({ subsets: ["latin"], weight: ["700"], variable: "--font-lora" });

// Defaults for every page; pages add their own title, description and canonical address.
// The share image comes from app/opengraph-image.tsx.
export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: { default: SITE_TITLE, template: `%s · ${APP_NAME}` },
  description: DESCRIPTION,
  applicationName: APP_NAME,
  keywords: ["trivia game", "quiz show game", "trivia night", "game night", "phone buzzer", "buzzer app", "classroom quiz", "self-hosted", "open source"],
  icons: { icon: "/favicon.svg" },
  openGraph: { type: "website", siteName: APP_NAME, title: SITE_TITLE, description: DESCRIPTION, locale: "en_US" },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: DESCRIPTION },
  robots: { index: true, follow: true },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0f24",
};

/**
 * A page whose stylesheet failed to load stays unstyled for good: the browser never retries it.
 * That happens on a weak phone connection, and when a page from before a deploy asks for a
 * stylesheet file the new version no longer has. This fetches the stylesheet once more, and if
 * that fails too, reloads the page once (at most once a minute) to pick up the current files.
 * It runs inline, before React, so it works even when the scripts are the next thing to fail.
 */
const STYLE_SELF_HEAL = `(function(){
var K="tp:css-reload";
function reloadOnce(){try{var t=+sessionStorage.getItem(K)||0;if(Date.now()-t<60000)return;sessionStorage.setItem(K,String(Date.now()))}catch(e){return}location.reload()}
function retry(l){if(l.dataset.tpRetry)return reloadOnce();l.dataset.tpRetry="1";var n=document.createElement("link");n.rel="stylesheet";n.dataset.tpRetry="1";n.href=l.href+(l.href.indexOf("?")<0?"?":"&")+"r="+Date.now();n.onerror=reloadOnce;document.head.appendChild(n)}
addEventListener("error",function(e){var t=e.target;if(t&&t.tagName==="LINK"&&t.rel==="stylesheet"&&!t.dataset.tpRetry)retry(t)},true);
var ls=document.querySelectorAll('link[rel="stylesheet"]');for(var i=0;i<ls.length;i++)if(!ls[i].sheet&&!ls[i].dataset.tpRetry)retry(ls[i]);
})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${oswald.variable} ${lora.variable}`}>
      <body className="min-h-dvh antialiased" suppressHydrationWarning>
        <script dangerouslySetInnerHTML={{ __html: STYLE_SELF_HEAL }} />
        {children}
      </body>
    </html>
  );
}
