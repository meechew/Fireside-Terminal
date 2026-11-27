// Visit counting — Cloudflare Web Analytics, cookieless and aggregate-only.
//
// What it reports: one page view per launch, with the country, browser, OS,
// device class, referrer and page-load timings Cloudflare derives from the
// request. It sets no cookies, keeps no localStorage, builds no fingerprint
// and stores no IP address; there is no per-visitor identity anywhere in it.
// PRIVACY.md describes exactly this, so the two change together.
//
// It never runs:
//   - while CF_BEACON_TOKEN is empty (the token is the site's public ID from
//     the Cloudflare Web Analytics dashboard; it is not a secret);
//   - off the production host, so a localhost / LAN preview is not counted;
//   - when the browser sends Global Privacy Control or Do Not Track.
//
// The beacon is a third-party script, so the service worker (same-origin
// only) never caches it: an offline launch simply reports nothing, and a
// blocked or failed load is ignored — the fire never waits on it.

const CF_BEACON_TOKEN = "d3763c9630c6463bb4daba2b590eafff";
const PRODUCTION_HOST = "firesideterminal.online";
const BEACON_SRC      = "https://static.cloudflareinsights.com/beacon.min.js";

function optedOut()
{
  return navigator.globalPrivacyControl === true
      || navigator.doNotTrack === "1"
      || window.doNotTrack === "1";
}

export function startAnalytics()
{
  if (!CF_BEACON_TOKEN || location.hostname !== PRODUCTION_HOST || optedOut()) return;

  const s = document.createElement("script");
  s.defer = true;
  s.src   = BEACON_SRC;
  s.setAttribute("data-cf-beacon", JSON.stringify({ token: CF_BEACON_TOKEN, spa: false }));
  s.onerror = () => { /* blocked or offline — counting is optional */ };
  document.head.appendChild(s);
}
