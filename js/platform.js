// Platform layer — web (browser / PWA) edition. Keeps the same exported
// surface as the TV builds' platform.js so the shared modules port verbatim,
// but everything resolves to standard web APIs.

export const PLATFORM = "web";

// Keep the screen awake with the W3C Screen Wake Lock API where available
// (Chromium, Safari 16.4+, Firefox 126+; secure context required). The lock
// is silently released when the tab is hidden, so re-acquire on return.
let wakeLock = null;

export function keepScreenAlive(onStatus) {
  if (!("wakeLock" in navigator)) {
    if (onStatus) onStatus("web: no Wake Lock API");
    return false;
  }
  const acquire = async () => {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      if (onStatus) onStatus("web wake lock held");
      wakeLock.addEventListener("release", () => {
        if (onStatus) onStatus("web wake lock released");
      });
    } catch (err) {
      // Denied (battery saver, permissions policy) — the fire burns on.
      if (onStatus) onStatus(`web wake lock refused: ${err.name}`);
    }
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") acquire();
  });
  acquire();
  return true;
}

// TV-remote color keys need registration only on Tizen; browsers just work.
export function registerRemoteKeys() {}

// A browser tab can't script-close itself unless it opened itself; the
// browser chrome is the exit. No-op keeps main.js portable.
export function exitApp() {}

// Overscan is a TV-panel problem; browsers render edge to edge.
export function applySafeArea() {}

// No back/exit key on the web — Escape belongs to the browser (it already
// exits fullscreen), and Backspace belongs to the page.
export function isBackKey() {
  return false;
}

// --- Dancing flames --------------------------------------------------------
// The two answers the page's cue wiring asks of a platform (main.js; the TV
// builds' platform.js has the same two calls, with a table of TVs behind the
// first).
//
// Output latency the audio engine cannot report. A dance cue is shown when
// its sound is heard, which is later than when it was rendered by the
// engine's output buffer and everything after it. Where the browser has
// AudioContext.outputLatency the page reads that and this figure is not
// used. Where it does not, the page uses the context's baseLatency plus the
// figure here (dance.js outputLatencySec), which stands for the device's
// output buffer and whatever comes after it.
//
// PROVISIONAL (1.2.0, user to decide): 40 ms, unmeasured. It is the TV app's
// figure for a desktop browser old enough to need one, the nearest thing
// that app has to this edition. Which browsers take this path here, by the
// compatibility tables (MDN and web.dev, read 2026-12-01; no such browser
// was run): Safari before 18.4 (so an iPhone or iPad not yet on iOS 18.4,
// March 2025, whatever browser it runs), Chrome and Edge before 102,
// Firefox before 70. So on this edition the figure is mostly an older
// iPhone's, and an iPhone's speaker is the first place to measure it. Set
// on the low side on purpose, as the app's are: a burst that comes a little
// before its beat still reads as on the beat, one that trails it reads as
// late. RAISE it if the dance leads the beat, LOWER it if it trails. A
// constant cannot see Bluetooth earbuds or a soundbar.
const DANCE_LATENCY_FALLBACK_MS = 40;

export function danceLatencyFallbackMs() {
  return DANCE_LATENCY_FALLBACK_MS;
}

// The OS reduce-motion setting is the dance's off switch (user decision
// 2026-11-29; there is no ninth button): while it is on, no cue moves the
// fire. Stoke is the user's own doing and still works with it on; only the
// dance asks. A browser too old to know the query, or with no matchMedia at
// all, never matches and always dances.
//
// Call it at cue time, not once: the list object is kept but its `matches`
// is read live, so a visitor who flips the setting while the page is open is
// obeyed on the next cue.
let motionQuery = null;

export function reduceMotion() {
  if (motionQuery === null) {
    motionQuery = false;
    if (typeof window.matchMedia === "function") {
      try {
        motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)") || false;
      } catch (err) { /* no such query on this engine: always dance */ }
    }
  }
  return !!(motionQuery && motionQuery.matches);
}
