// Service worker — precache the app shell for offline use, then serve
// network-first with cache fallback so deploys show up on the next load
// while the fire still burns with no connection at all.
//
// Bump CACHE on any deploy that changes cached files — but NOT per change on
// a feature branch. It is held at v8 for all of 1.1.0 and advances once, on
// the merge to master: nothing here reaches a visitor until that deploy, so
// intermediate numbers would only burn cache generations for builds nobody
// ever fetched.
//
// 1.2.0 the same way: v14 was set once on its branch, as v8 was set once on
// 1.1.0's (6a14bba), and is held there however many commits follow. If
// master has moved past v13 by the time the branch is merged, the two edits
// to the line below collide, and the merge takes the next free number.
// PROVISIONAL (1.2.0, user to decide): the other reading of the rule leaves
// v13 on the branch and makes the bump by hand in the merge.
const CACHE = "fireside-v14"; // v14 = the 1.2.0 shell (the Colorful River company splash: js/intro.js and media/colorful-river.mp4 join the list; dancing flames: js/dance.js and js/deck.js join the list; the eight-row POST, its tall stage and the v1.2.0 splash art; the shuffled deck; the compact donate card's six qr/logo-*.png join the list); v13 = js/analytics.js (cookieless visit counting) joins the shell; v12 = button spacing as margins, not flex gap (Chromium <84); v11 = boot POST deadline back to 30 s (v10 was 28 s); v9 = small-window layout fixes (phone landscape height fit, two-row theme strip, 15 px rail labels); v8 = the 1.1.0 shell

const SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/style.css",
  "js/main.js",
  "js/boot.js",
  "js/intro.js",
  "js/constants.js",
  "js/palettes.js",
  "js/fire.js",
  // 1.2.0. main.js imports dance.js: without it here an installed copy has no
  // module graph offline, so no fire. deck.js is the worklet's deck kept as a
  // module (a twin of the TV app's, where the file-audio engine imports it);
  // nothing in this edition imports it yet, and it is listed so that the day
  // something does, the offline copy already has it.
  "js/dance.js",
  "js/deck.js",
  "js/crt.js",
  "js/hud.js",
  "js/audio.js",
  "js/songs.js",
  "js/platform.js",
  "js/donate.js",
  "js/analytics.js",
  "js/audio/fireside-processor.js",
  "fonts/LessPerfectDOSVGA.ttf",
  "qr/btc.png",
  "qr/eth.png",
  "qr/xrp.png",
  "qr/paypal.png",
  "qr/venmo.png",
  "qr/square.png",
  // The six symbols the compact card (a phone, a short window) draws in
  // place of the QR codes: donate.js `logo:`. Not listed until 1.2.0. The
  // fetch handler below cached each the first time the card was opened
  // online, so they were missing only from a card first opened offline.
  "qr/logo-btc.png",
  "qr/logo-eth.png",
  "qr/logo-xrp.png",
  "qr/logo-paypal.png",
  "qr/logo-venmo.png",
  "qr/logo-square.png",
  "splash.png",
  // 1.2.0: the Colorful River company splash, ahead of the POST (js/intro.js).
  "media/colorful-river.mp4",
  "favicon.ico",
  "icons/favicon-48.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/maskable-512.png",
  "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(request, copy));
        }
        return res;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }))
  );
});
