import type { Metadata, Viewport } from "next";
import { Inter, Lora, Oswald } from "next/font/google";
import "./globals.css";
import { APP_NAME } from "@/shared/app";
import { DESCRIPTION, SITE_TITLE, siteUrl } from "@/shared/site";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const oswald = Oswald({ subsets: ["latin"], weight: ["500", "700"], variable: "--font-oswald" });
// The clue lettering is not preloaded: the screens that show clues fetch it as they start
// (useClueFont), and a phone only after its page is working. See src/client/warmFont.ts.
const lora = Lora({ subsets: ["latin"], weight: ["700"], variable: "--font-lora", preload: false });

// Defaults for every page; pages add their own title, description and canonical address.
// The share image comes from app/opengraph-image.tsx.
export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: { default: SITE_TITLE, template: `%s · ${APP_NAME}` },
  description: DESCRIPTION,
  applicationName: APP_NAME,
  keywords: ["trivia game", "quiz show game", "trivia night", "game night", "phone buzzer", "buzzer app", "classroom quiz", "self-hosted", "open source"],
  // apple: the PNG from app/apple-icon.tsx (iOS ignores SVG icons on the Home Screen).
  icons: { icon: "/favicon.svg", apple: "/apple-icon" },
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
 * A page whose stylesheet or scripts failed to load stays broken for good: the browser never
 * retries them. Phones hit this when they come back to the browser from another app (the tab
 * reloads over a connection the phone has already dropped, so the page arrives but its files do
 * not), on a weak connection, and when a page from before a deploy asks for files the new
 * version no longer has.
 *
 * A failed stylesheet is fetched once more. If that fails too, or one of the app's scripts fails,
 * or the app has not started three seconds after the page finished loading, the page reloads
 * itself, at most three times in two minutes. After that it shows a plain
 * "tap to reload" bar. With no connection it waits for one first: a reload then would swap a page
 * that still shows the game for a blank one. This runs inline, so it still works when nothing else has loaded.
 *
 * It also tells the server's event log (/api/client-log) what it did, and about script errors
 * on the page, so a player's "it broke" can be looked up afterwards.
 */
const PAGE_SELF_HEAL = `(function(){
var K="tp:heal",busy=false,said=0;
function say(k,d){if(said++>8)return;try{navigator.sendBeacon&&navigator.sendBeacon("/api/client-log",new Blob([JSON.stringify({kind:k,path:location.pathname,data:d||{}})],{type:"application/json"}))}catch(e){}}
function past(){var now=Date.now();try{return JSON.parse(sessionStorage.getItem(K)||"[]").filter(function(t){return now-t<120000})}catch(e){return[]}}
function bar(w){if(document.getElementById("tp-heal"))return;say("heal.gaveup",{why:w});var b=document.createElement("button");b.id="tp-heal";b.textContent="This page did not load fully. Tap to reload.";b.setAttribute("style","position:fixed;left:0;right:0;top:0;z-index:99999;padding:14px;border:0;background:#facc15;color:#000;font:600 16px system-ui,sans-serif");b.onclick=function(){location.reload()};(document.body||document.documentElement).appendChild(b)}
function reload(w){if(busy)return;busy=true;if(navigator.onLine===false){addEventListener("online",function(){busy=false;reload(w)},{once:true});return}var a=past();
if(a.length>=3)return bar(w);a.push(Date.now());try{sessionStorage.setItem(K,JSON.stringify(a));sessionStorage.setItem(K+":why",w)}catch(e){return bar(w)}
say("heal.reload",{why:w,n:a.length});setTimeout(function(){location.reload()},a.length*700)}
function retry(l){if(l.dataset.tpRetry)return reload("stylesheet");l.dataset.tpRetry="1";var n=document.createElement("link");n.rel="stylesheet";n.dataset.tpRetry="1";n.href=l.href+(l.href.indexOf("?")<0?"?":"&")+"r="+Date.now();n.onerror=function(){reload("stylesheet")};document.head.appendChild(n)}
addEventListener("error",function(e){var t=e.target;if(!t||!t.tagName){if(e.message)say("error",{msg:String(e.message).slice(0,200),src:String(e.filename||"").slice(-80),line:e.lineno||0});return}
if(t.tagName==="LINK"&&t.rel==="stylesheet"){if(!t.dataset.tpRetry)retry(t)}
else if(t.tagName==="SCRIPT"&&t.src&&t.src.indexOf("/_next/static/")>=0)reload("script")},true);
addEventListener("unhandledrejection",function(e){var r=e.reason;say("error",{msg:String(r&&r.message||r).slice(0,200),promise:true})});
addEventListener("load",function(){setTimeout(function(){if(!window.next)return reload("app did not start");
var a=past();try{if(a.length&&sessionStorage.getItem(K+":told")!==String(a[a.length-1])){sessionStorage.setItem(K+":told",String(a[a.length-1]));say("heal.recovered",{reloads:a.length,why:sessionStorage.getItem(K+":why")||""})}}catch(e){}},3000)});
var ls=document.querySelectorAll('link[rel="stylesheet"]');for(var i=0;i<ls.length;i++)if(!ls[i].sheet&&!ls[i].dataset.tpRetry)retry(ls[i]);
})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${oswald.variable} ${lora.variable}`}>
      <body className="min-h-dvh antialiased" suppressHydrationWarning>
        <script dangerouslySetInnerHTML={{ __html: PAGE_SELF_HEAL }} />
        {children}
      </body>
    </html>
  );
}
