// intro.js — the Colorful River company splash, ahead of the POST (1.2.0).
//
// The splash is the company's: ../Colorful River/splash.html is the design
// and BRAND.md its spec. Every platform plays the same rendered video of it
// (user decision 2026-12-06, "video everywhere"), so it looks and sounds the
// same on a 2020 webOS set as in the design file, and nothing here redraws
// it. scripts/encode-company-splash.mjs makes media/colorful-river.mp4 from
// the brand folder's assets/splash.mp4; never edit the video here.
//
// THIS FILE IS SHARED WITH THE PWA: web-ver/js/intro.js is a byte-identical
// copy. Copy it, never edit it there. It imports nothing for that reason
// (main.js hands it what differs: the Back test and the click swallow).
//
// The video starts and ends on pure black. #intro (index.html) is markup, so
// the first frame of the page is already black and the POST backdrop under
// it never shows until the hand-off; when the video ends the element goes
// and the POST begins from its own backdrop-alone hold.
//
// Keys and presses, as splash.html does them:
//   - any key or press during the build jumps to the glow-out: the video
//     seeks to SKIP_TO_S, the finished lockup 0.35 s before the glow starts
//     (splash.html finishes the build and calls out() 0.35 s later), and it
//     plays out from there with its own sound. Once past that point, keys
//     do nothing more; the glow-out always runs to black.
//   - Back is never taken. It goes on to main.js's onKeyDown as at any other
//     time (the exit placard sits above this layer, z-index 10000 vs 20),
//     because a Back that does nothing is what failed Vega cert in 1.0.2 and
//     what Samsung's Return Key Policy rejects. Vega and Fire TV deliver it
//     through window.onPlatformBack, which never comes here at all.
//   - every other key is held back from the app while the splash plays, so a
//     color key cannot start the carols over the company jingle or move the
//     panel focus behind the video. A DOS window that is open (the exit
//     placard) owns its keys: this listener lets them all through.
//   - a press's `click` is swallowed (boot.js swallowClickOfPress), so the
//     tap that skips cannot land on whatever is under the finger later.
//
// IT CAN NEVER HOLD THE APP. Every way the video can fail ends the intro:
// an error event, no picture moving within STALL_MS of the start, or the
// whole thing past CAP_MS. index.html's ES5 watchdog removes #intro too, for
// the case where this module never runs.
//
// Sound: the video's own track. Where the engine refuses to start sound
// without a gesture (a desktop or phone browser, i.e. the PWA; the TV
// shells allow it, and the Android and Vega shells are told to), it plays
// muted rather than not at all; the first press then both skips and unmutes.
//
// Reduced motion (prefers-reduced-motion): BRAND.md's rule — the finished
// lockup at once, held, then a plain fade to black, with no white flash.
// Here: the frame at SKIP_TO_S, paused and silent, for REDUCED_HOLD_MS, then
// #intro fades out over REDUCED_FADE_MS.

const SKIP_TO_S       = 7.15;   // the finished lockup; the glow-out starts at 7.49 s
const STALL_MS        = 3000;   // no frame advanced by now: give up
const CAP_MS          = 14000;  // the video is 10.1 s; never longer than this
const REDUCED_HOLD_MS = 1800;   // splash.html's own figure
const REDUCED_FADE_MS = 600;    // also the fade a skip falls back to
const LOAD_WAIT_MS    = 1500;   // the blob fetch's head start before the file plays as is

// The frame is 1920x1080 and the lit lockup in it spans 698x638 px, centered
// (glow included, measured on the finished frame at 7.2 s). LOCKUP_W/H are
// that plus a margin. On a 16:9 screen the video simply fills it. On any
// screen narrower than that, letterboxing alone would leave the lockup a
// thumbnail (80 px across on an upright phone), so fit() scales the frame up
// until the lockup fills the width or height, whichever binds first, and lets
// the empty Blacklight at the sides crop off. It never crops past "cover".
const FRAME_W  = 1920;
const FRAME_H  = 1080;
const LOCKUP_W = 820;
const LOCKUP_H = 760;

export function runIntro(opts) {
  const intro = document.getElementById("intro");
  const video = document.getElementById("intro-video");
  const onDone = opts.onDone;
  const isBackKey = opts.isBackKey || function () { return false; };
  const swallowClick = opts.swallowClickOfPress || function () {};
  if (!intro || !video) {
    if (intro) intro.remove();
    onDone();
    return;
  }

  const reduced = typeof window.matchMedia === "function" &&
    !!window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let finished = false;
  const timers = [];
  const later = function (fn, ms) { timers.push(setTimeout(fn, ms)); };

  function fit() {
    const vw = intro.clientWidth || window.innerWidth;
    const vh = intro.clientHeight || window.innerHeight;
    const contain = Math.min(vw / FRAME_W, vh / FRAME_H);
    const cover   = Math.max(vw / FRAME_W, vh / FRAME_H);
    const s = Math.max(contain, Math.min(cover, vw / LOCKUP_W, vh / LOCKUP_H));
    const w = FRAME_W * s, h = FRAME_H * s;
    video.style.width  = w + "px";
    video.style.height = h + "px";
    video.style.left   = (vw - w) / 2 + "px";
    video.style.top    = (vh - h) / 2 + "px";
  }
  fit();
  window.addEventListener("resize", fit);

  function finish(why) {
    if (finished) return;
    finished = true;
    if (why) console.warn("[Intro] " + why);
    timers.forEach(clearTimeout);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("pointerdown", onPress, true);
    window.removeEventListener("resize", fit);
    try { video.pause(); } catch (e) { /* already gone */ }
    // Dropping the source releases the decoder at once on the TVs, which
    // otherwise hold it until the element is collected.
    video.removeAttribute("src");
    try { video.load(); } catch (e) { /* nothing to release */ }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    intro.remove();
    onDone();
  }

  // The skip seeks, and a video can only seek where its source allows it. A
  // blob always does, so load() fetches the file into one first. Where fetch
  // is refused (file:// on older engines) the element loads the file itself,
  // and the TVs seek in a local file. Android's asset loader and Python's
  // http.server send no byte ranges and could not seek; the blob covers both.
  // If a seek is refused anyway, the skip fades out to black instead of the
  // glow-out: shorter, never stuck.
  //
  // A blob the engine will not PLAY falls back to the file itself, once
  // (sourceFailed, below). webOS 23+ (Chromium 132 under WebAppManager, seen
  // 2026-12-07 on the C3) lets fetch() read the packaged file, so the blob
  // was made, and then its media pipeline refused the blob: URL with error 4
  // "Format error" while the same file by path played. Without the fallback
  // the intro ended on its first frame and LG never showed the splash.
  let blobUrl = null;
  let fellBack = false;
  let playGen = 0;
  function load(then) {
    const src = video.getAttribute("data-src");
    let settled = false;
    const direct = function () {
      if (settled) return;
      settled = true;
      video.src = src;
      then();
    };
    if (typeof fetch !== "function" || typeof URL === "undefined" || !URL.createObjectURL) {
      direct();
      return;
    }
    later(direct, LOAD_WAIT_MS);
    fetch(src).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.blob();
    }).then(function (blob) {
      if (settled || finished) return;
      settled = true;
      blobUrl = URL.createObjectURL(blob);
      video.src = blobUrl;
      then();
    }).catch(direct);
  }

  function canSeekTo(t) {
    const r = video.seekable;
    for (let i = 0; r && i < r.length; i++) {
      if (r.start(i) <= t && t <= r.end(i)) return true;
    }
    return false;
  }

  let fading = false;
  function skip() {
    if (finished || fading || !(video.currentTime < SKIP_TO_S)) return;
    if (canSeekTo(SKIP_TO_S)) {
      try { video.currentTime = SKIP_TO_S; return; } catch (e) { /* fade below */ }
    }
    fading = true;
    intro.style.transition = "opacity " + REDUCED_FADE_MS + "ms ease-in-out";
    intro.style.opacity = "0";
    later(function () { finish("could not seek; faded out"); }, REDUCED_FADE_MS);
  }

  function onKey(e) {
    if (document.querySelector("[data-dos-window]")) return;   // the placard's keys
    if (isBackKey(e)) return;                                  // Back is never taken
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e.repeat) return;
    skip();
  }
  function onPress(e) {
    if (document.querySelector("[data-dos-window]")) return;
    swallowClick();
    if (video.muted && !reduced) video.muted = false;
    skip();
  }

  // The source failed: a blob gets one more try as the file itself; the file
  // failing ends the intro. Both the error event and a play() refused with
  // NotSupportedError come here, in whichever order the engine sends them.
  function sourceFailed(why) {
    if (finished) return;
    if (!blobUrl || fellBack) { finish(why); return; }
    fellBack = true;
    console.warn("[Intro] " + why + " on the blob; playing the file itself");
    URL.revokeObjectURL(blobUrl);
    blobUrl = null;
    video.src = video.getAttribute("data-src");
    if (!reduced) start();   // the reduced still waits on its canplay instead
  }

  // A new src clears video.error, so an error event still in flight from the
  // source just replaced finds none and is ignored.
  video.addEventListener("error", function () {
    if (video.error) sourceFailed("video error " + video.error.code);
  });
  later(function () { finish("over " + CAP_MS + " ms"); }, CAP_MS);

  if (reduced) {
    // Keys are still held back from the app, but none skips: the still is
    // already the shortest thing on offer.
    fading = true;
    video.muted = true;
    load(function () {
      video.addEventListener("canplay", function still() {
        video.removeEventListener("canplay", still);
        if (!canSeekTo(SKIP_TO_S)) { finish("could not seek to the still"); return; }
        try { video.currentTime = SKIP_TO_S; } catch (e) { finish("seek failed"); return; }
        later(function () {
          intro.style.transition = "opacity " + REDUCED_FADE_MS + "ms ease-in-out";
          intro.style.opacity = "0";
          later(function () { finish(); }, REDUCED_FADE_MS);
        }, REDUCED_HOLD_MS);
      });
    });
    window.addEventListener("keydown", onKey, true);
    return;
  }

  video.addEventListener("ended", function () { finish(); });
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("pointerdown", onPress, true);

  video.muted = false;
  load(function () {
    later(function () {
      if (!(video.currentTime > 0)) finish("no picture after " + STALL_MS + " ms");
    }, STALL_MS);
    start();
  });

  // Each start() is a generation (playGen, declared with fellBack above, since
  // load() can call start() synchronously): a play() promise from a source
  // that has since been replaced (the blob, after sourceFailed) rejects with
  // an AbortError that is not this attempt's business.
  function start() {
    const mine = ++playGen;
    let p;
    try { p = video.play(); } catch (e) { p = null; }
    if (p && typeof p.then === "function") {
      p.catch(function (err) {
        if (finished || mine !== playGen) return;
        if (err && err.name === "NotSupportedError") {
          sourceFailed("play refused: NotSupportedError");
        } else if (!video.muted) {   // sound refused without a gesture
          video.muted = true;
          start();
        } else {
          finish("play refused: " + (err && err.name));
        }
      });
    }
  }
}
