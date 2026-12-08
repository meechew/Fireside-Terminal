// Animated boot POST (PLAN-1.1.0.md feature 17) — the BIOS screen the app
// shows before the fire, replacing the flat 5-second hold on a fully baked
// image.
//
// SPLIT OF RESPONSIBILITY, and why it is this way:
//
//   app/splash.png  is the BACKDROP only — the "FIRESIDE BIOS vX.Y.Z (C) ..."
//                   line, the wordmark, the EST. 1986 rule and the ember
//                   strip. It is markup (<img>), so it paints before a single
//                   line of JS runs. Two traps make that non-negotiable: the
//                   DOS font is `font-display: block` and init() awaits
//                   document.fonts.ready, so DOM text drawn early renders in
//                   fallback or not at all; and a purely JS-drawn POST would
//                   leave the screen black until the module graph loads.
//   this module     draws the POST lines and the closing line LIVE, over the
//                   backdrop, on a 1920x1080 stage scaled to fit so its text
//                   lands on the same pixel grid the art was baked on. An
//                   upright phone gets a second, TALL stage instead (1.2.0;
//                   the geometry block below): the same lines from the same
//                   beat list, drawn larger over the same art re-cut.
//
// Because the carol count and the premium verdict are now live, they can no
// longer drift from the code: scripts/render-splash-version.mjs went from
// stamping two lines to stamping one (the BIOS line), and blanks the bands
// this module writes into.
//
// THE WHOLE POST IS 30 s, LAUNCH TO FIRE. The animated part runs ~8.0 s (the
// prompt lights at 7.99 s; it was 7.61 s until 1.2.0's dance row) and the
// rest is the prompt waiting to be struck; TOTAL_MS is measured from
// navigation start, so the wait absorbs whatever the beats above cost.
// Since 1.2.0 the Colorful River company splash plays first (intro.js, ~10 s
// if nobody skips it), and the deadline did not move for it: the splash
// comes out of the prompt's wait, and an unattended TV still reaches the
// fire 30 s after launch. The backdrop-alone hold is the one beat that
// counts from the POST's own start instead (opts.holdFrom), so it is not
// spent behind the splash.
//
// THE POST ITSELF IS THE SAME LENGTH FOR EVERY USER, WHATEVER THEY PAID. The
// dot counts are what make that true: an 80T87 DETECTED on step 3 costs 1 dot
// and buys a dot each on the three premium rows under it (steps 4 to 6), a
// NOT INSTALLED costs 4 dots and all three land without one. 4 + 0 + 0 + 0
// == 1 + 1 + 1 + 1, so a paying customer and a free one wait exactly as long,
// and nobody can time the boot to learn the verdict early. It was 3 + 0 + 0
// == 1 + 1 + 1 until the dance row made a third premium row (1.2.0). Keep
// that identity if you retune the dot counts (the POST_*_DOTS block below);
// it holds whatever DOT_MS is.
//
// It ran in ~4.9 s first, chosen to stay inside the 5 s hold it replaced, and
// read as a progress bar rather than a machine checking itself (user,
// 2026-09-19). The 5 s figure was the plan's own prudence, not a store rule —
// the research behind feature 17 found no documented launch-screen or
// startup-time requirement on any of the six platforms — so it was spent.
// Any-key skip, which IS load-bearing, is untouched.
//
// EIGHT ROWS, AND THE WORDMARK ONE ROW LOWER (1.2.0). The rows sit where
// css/style.css puts #splash-post: text from y = 157 on a 40 px pitch, the
// art's own (its system line is baked one pitch above row 1), so the eighth
// is centered on art y = 457. With the wordmark where 1.1.x had it, letters
// from y = 494, that row's ink ended 23 px above them, in their glow, where
// the seventh had left 63. So the art moved, not the rows: the wordmark, its
// rule and the embers sit one pitch lower in splash.png (letters from
// y = 534, scripts/render-splash-version.mjs WORDMARK_TOP; the 40 px is
// PROVISIONAL, user to decide) and the band that script blanks grew to
// 155..485. The last row's ink, the cursor block being the tallest thing on
// it, spans y 443..470, 63 px clear again; the exemplar draws on the same
// art and measures the same. A ninth row would sit 23 px above the letters,
// as the eighth did before the move. Those figures are the
// WIDE stage's; on the tall one the rows have the room they need (the last
// row's ink ends 44 px or more above the wordmark). Nothing in the beat list
// places a row: it is one list for both geometries, the stylesheet says
// where the rows land, and all this module adds is which of the two stages
// is up and how far it is scaled (fitSplash(), below).
//
// Back must keep working throughout — a Back that does nothing is the exact
// 1.0.2 Vega certification failure and the Samsung Return Key Policy
// rejection. main.js registers onKeyDown and window.onPlatformBack before it
// calls in here, and this module only ADDS listeners, so that stays true.
// The one event it ever takes away is the `click` of a pointer press that
// skipped the POST (onSkip, below); no key is touched.

import { POST_TEX_LABEL, POST_TEX_FOUND, POST_TEX_MISSING, KK_MODULE_NAME } from "./constants.js";
import { SONGS } from "./songs.js";

// Label + space + dot leader + space, padded out to this column, so every
// status word starts in the same place. Same figure the baked art used and
// the same one paywall.js's leader() uses for the DOS windows.
const DOT_COLUMN = 28;

// The memory count's ceiling, in K. 640K because of course it is.
const EMBERS_K = 640;

// Timings, all ms. HOLD_MS is measured from opts.holdFrom (a performance.now()
// value: when the company splash handed off), or from navigation start when
// none is given, not from the moment we are called, so a slow font load eats
// into the hold instead of being added to it.
const HOLD_MS   = 1300;   // backdrop alone: version + copyright, nothing else
const CURSOR_MS = 550;    // cursor blinks on an empty line before line 1
const DOT_MS    = 230;    // one dot ticks in
const SETTLE_MS = 150;    // leader snaps full, status word prints
const RAM_MS    = 1200;   // 0K -> 640K
const FINAL_MS  = 750;    // the closing line holds, then its dots count in
const TOTAL_MS  = 30000;  // the whole POST, launch to fire, if nobody strikes

// The dance row (1.2.0; PLAN-1.2.0.md section 7, user decision 2026-11-29),
// ported from the Qt exemplar's (AppLayout.cpp, 14fcf6f; its words as of
// 3f1781a). These three mirror its kPostDanceLabel, kPostDanceOn and
// kPostDanceOff, and the three change together. Dancing flames went
// behind the purchase, and nothing is pressed to start them, so there is no
// button that walks a free user into TEX.SYS SETUP the way KILLER KARD or
// the CRT key does. The POST is one of the two places the build says the
// feature is there at all (the HUD nag is the other): a row under the
// KillerKard and CRT rows that is about the dancers, and says what they are
// doing rather than whether a driver loaded.
//
// THE TWO STATUSES ARE THE USER'S WORDS (user decision 2026-11-29: "the post
// lines for the dancers should say <WARMING UP> AND <DISABLED>"): WARMING UP
// when TEX is installed, DISABLED when it is not. That is this row only. The
// KillerKard and CRT rows keep OK and SKIP, and the TEX row its own two. The
// POST row and the nag (NAG_DANCE_TEXT in constants.js, "DANCERS DISABLED",
// the same day's decision) name the dancers; the purchase table's row still
// reads DANCING FLAMES, which stays the feature's name everywhere else.
//
// The label is the user's (2026-12-07: "Go with `Flame MIDI Interface`",
// picked from twenty, the exemplar's kPostDanceLabel). A noun, like its
// neighbors "640K embers" and "32-carol system"; a verb label ("Syncing
// dancing flames", as first built) reads wrong in front of <WARMING UP>. At
// most DOT_COLUMN - 2 = 26 characters, or its status word leaves the column
// the other seven share. It is 20, so the row is 42 cells with WARMING UP
// and 40 with DISABLED, inside the 46 of the TEX row that both stages are
// measured for (TALL_W, below).
// PROVISIONAL (1.2.0, user to decide): the two colors, which are the ones
// the rule every status word follows gives them (STATUS_COLOR, below).
// WARMING UP is a thing that happened: the pass green of OK, DETECTED and
// READY. DISABLED is a thing never attempted: the warning yellow of SKIP and
// NOT INSTALLED. So a free boot still shows one yellow block under NOT
// INSTALLED: SKIP, SKIP, DISABLED.
// PROVISIONAL (1.2.0, user to decide): stoke, which joined the purchase the
// same day, gets no row, as in the exemplar. It has something to press (a
// click on the fire opens the placard), so a free user finds it without
// being told here.
const POST_DANCE_LABEL = "Flame MIDI Interface";
const POST_DANCE_ON    = "WARMING UP";   // TEX installed: green
const POST_DANCE_OFF   = "DISABLED";     // not installed: yellow

// Dots, for the four rows whose words depend on the verdict: the TEX line and
// the three premium rows under it (KillerKard, CRT, the dance). A row costs
// one settle whatever it says, so the dots are the only thing the verdict can
// change, and they are chosen so that it changes nothing: found, the TEX line
// spends one dot and each feature row one; missing, the TEX line spends them
// all and the three rows under it land at once, SKIP, SKIP and DISABLED (0
// dots is a step that did no work).
//
//   1 + 1 + 1 + 1  ==  4 + 0 + 0 + 0
//
// It was 1 + 1 + 1 == 3 + 0 + 0 until the dance row made a third feature row;
// the smallest change that restores it is one more dot on the empty socket
// (3 -> 4). The row therefore costs both paths the same 380 ms: its settle,
// plus one dot that the entitled path ticks on the row itself and the free
// path waits out on the TEX line. The exemplar states the 4 and holds the
// identity with a static_assert (kPostTexMissingDots); JavaScript has none,
// and a check that throws at load would strand the splash, so here the empty
// socket's count is COMPUTED from the identity and cannot fall out of it.
// What nothing can check, in either language, is POST_FEATURE_ROWS against
// the rows sequence() really prints: add a premium row and raise it.
const POST_TEX_FOUND_DOTS   = 1;   // 80T87 DETECTED
const POST_FEATURE_DOTS     = 1;   // a premium row with TEX fitted; without, none
const POST_FEATURE_ROWS     = 3;   // KillerKard, CRT, the dance (2 until 1.2.0)
const POST_TEX_MISSING_DOTS =      // NOT INSTALLED: 4 (3 until 1.2.0)
  POST_TEX_FOUND_DOTS + POST_FEATURE_ROWS * POST_FEATURE_DOTS;

// Status words, bracketed and colored by what they say, so the screen tells
// its story at a glance: a free user sees a yellow <NOT INSTALLED> with three
// yellow rows stacked under it, <SKIP>, <SKIP> and the dance row's <DISABLED>
// (two <SKIP>s until 1.2.0's dance row), and the HUD nag they are about to
// meet is saying the same thing. Green is a thing that happened, red a thing
// that failed, yellow a warning — a thing that was never attempted.
//
// THE COLORS ARE THE IBM EGA/VGA TEXT PALETTE, not picks of our own. A 1986
// PC had sixteen colors in text mode and these are four of them by their
// canonical RGB, so the POST is period-correct rather than merely period-
// flavored: bright white (15) for the brackets, light green (10), light red
// (12), and yellow (14) — which is THE warning attribute of the era, the one
// a BIOS or a DOS TUI printed a caution in, where brown (6) is just a dim
// amber. The body gray the labels and leaders use, rgb(160,160,150) sampled
// off the art, is already within a hair of light gray (7) = #AAAAAA, so the
// whole screen reads as one adapter's output.
const WHITE  = "#FFFFFF";   // EGA 15, bright white
const GREEN  = "#55FF55";   // EGA 10, light green
const RED    = "#FF5555";   // EGA 12, light red
const YELLOW = "#FFFF55";   // EGA 14, yellow — the warning attribute

const STATUS_COLOR = {
  OK:      GREEN,
  SUCCESS: GREEN,
  READY:   GREEN,
  [POST_TEX_FOUND]: GREEN,
  // NOT INSTALLED is yellow, not red (2026-09-23), for two reasons that agree:
  // a red line during a 30 s boot reads to store QA as a functional defect to
  // log (the 2026-09-21 review), and an empty co-processor socket is exactly
  // the thing a real BIOS reported as a warning — the part was never fitted,
  // nothing failed. The lines under it (two SKIPs until 1.2.0; since then
  // the dance row's DISABLED as a third) are the same color for the same
  // reason, so the free boot reads as one yellow story and the HUD nag
  // (NAG_TEXT) finishes the sentence.
  [POST_TEX_MISSING]: YELLOW,
  SKIP:    YELLOW,
  FAILURE: RED,
  // The dance row's two (the words are a user decision, 2026-11-29).
  // PROVISIONAL (1.2.0, user to decide): their colors, by the rule above.
  // WARMING UP happened, so it takes the pass attribute; DISABLED was never
  // attempted, so it takes the warning one. The exemplar's statusColor()
  // gives them the same two.
  [POST_DANCE_ON]:  GREEN,
  [POST_DANCE_OFF]: YELLOW,
};

// `<WORD>`: white brackets, colored word. An unknown word still gets its
// brackets and prints in the body color, so a new status can never come out
// looking like part of the leader.
function statusHtml(word) {
  const color = STATUS_COLOR[word];
  const open  = '<span style="color:' + WHITE + '">&lt;</span>';
  const close = '<span style="color:' + WHITE + '">&gt;</span>';
  const body  = color ? '<span style="color:' + color + '">' + word + "</span>" : word;
  return open + body + close;
}

const CURSOR = '<span class="splash-cursor">█</span>';

// The closing line, centered under the wordmark where the art used to bake
// "STOKING THE FIRE ...". It cannot say "stoking": the 1.1.0 marketing
// directive reserves "stoke" for the click-the-grid feature (CLAUDE.md).
// It reads as a BIOS check that passes — the dots count in and the line
// lands on HOT, the way every POST line lands on its status word.
const FINAL_TEXT = "PREHEATING THE COALS";
const FINAL_DOTS = 3;
const FINAL_HOT  = "HOT";

// The line holds bare for FINAL_MS exactly as it always did, and only then do
// its three dots tick in — three, two, one, fire — at the same cadence every
// POST line's dots use, with one more beat after the last one so it is
// actually seen. This is added to the end of the boot, not carved out of it.

// The dots that have not ticked in yet — and HOT before it lands — are still
// drawn, just hidden: the line is centered, so leaving them out would let it
// creep left and back as they arrive. visibility keeps their width, which is
// the whole point.
function finalHtml(shown, hot) {
  return FINAL_TEXT + " " + ".".repeat(shown)
       + '<span style="visibility:hidden">' + ".".repeat(FINAL_DOTS - shown) + "</span>"
       + '<span class="splash-hot"' + (hot ? "" : ' style="visibility:hidden"') + "> "
       + FINAL_HOT + "</span>";
}

// The prompt the boot ends on, one row under the closing line. IBM PC DOS
// 2.x/3.x PAUSE printed "Strike a key when ready . . ." — MS-DOS did not
// switch to "Press any key" until 4.x — so the 1986 wording is the accurate
// one here, and "strike" happens to be what you do to a match. The spaced
// ellipsis is DOS's own, not a typo.
//
// WHY THE BOOT WAITS HERE AT ALL: the POST says live things now (the carol
// count, the premium verdict, which features loaded), and at ~7.6 s (~8.0 s
// since 1.2.0's dance row) it was gone before anyone could read them. So the
// last beat shows this and stops,
// and any key or click ignites. TOTAL_MS is the backstop — a TV left alone
// must still reach the fire, so the wait ends 30 s after launch. Back keeps
// working throughout, exactly as during the POST: these listeners only ADD,
// and main.js's onKeyDown still sees the key.
//
// PROVISIONAL (1.2.0, user to decide): the wording on a phone. The tall POST
// (below) shows this line to a device with no key to strike; a tap ignites,
// as a click always has. The words are left as they are on both stages. The
// alternatives not taken: a second wording where the POST is tall ("TAP TO
// IGNITE . . ."), which forks one of the five copies' strings by geometry;
// or one touch-neutral line everywhere, which gives up the PC DOS PAUSE
// wording the paragraph above chose on purpose.
const PROMPT_TEXT = "STRIKE ANY KEY TO IGNITE . . .";

// --- TWO GEOMETRIES, ONE BEAT LIST (1.2.0; PLAN-1.2.0.md section 2) ---------
// A FIRST CUT, for the user to react to (2026-11-29; the decision to redesign
// the boot screen for phone-like tall screens is theirs, same day). Until
// now the POST was one 1920x1080 stage scaled to fit, which on an upright
// 360 px phone is a scale of 0.19: a band across the middle of the screen
// with 5 px text. An upright phone now gets a second stage, the TALL one.
// Everything above this block (the beats, the dots, the words, the colors,
// the 30 s) is shared and never learns which stage is up. The two differ
// only in where the stylesheet puts things (css/style.css, "#splash.tall")
// and in the numbers fitSplash() writes.
//
// THE WIDE STAGE is WIDE_W x WIDE_H, the baked art's own size, scaled by the
// contain factor. Every TV, a tablet or a phone on its side, the desktop:
// as in 1.1.x, to the pixel.
//
// THE TALL STAGE is TALL_W design px wide and as tall as the screen makes it.
// Its type is the wide stage's own (28 px on a 40 px pitch, a 14 px cell),
// so TALL_W is counted in cells: the longest POST row, "THERMAL EXPANSION
// (TEX) ..... <80T87 DETECTED>", is 46 of them, and two cells of margin
// either side make 50 cells = 700 px. The stage is scaled until those 700 px
// span the screen, which gives a 360 px phone 14.4 px type on a 7.2 px cell
// (390 px: 15.6 on 7.8; 412 px: 16.5 on 8.2) where the wide stage gave it
// 5.3 px. Layout happens at design size and the result is scaled as a
// picture, exactly as the wide stage has always done it, so no engine's text
// rounding can wrap a row or push its status word off the edge. The stage's
// height is the screen's own, in design px: the BIOS lines and the rows hang
// from the top, the closing line, the prompt and the ID string stand on the
// bottom, and the wordmark floats in what is left between them. TALL_MIN_H
// is the least height that stack fits in (the sum is worked through beside
// the rules in style.css); a window squatter than 700:1200, an upright
// tablet or a split screen, is scaled by its height instead and the stage is
// centered with room either side.
//
// PROVISIONAL (1.2.0, user to decide): THE TRIGGER is the layout's own
// portrait rule, upright and under 860 px wide. TALL_MAX_W is main.js's
// PORTRAIT_MAX_W and isTall() is its isPortrait(), copied rather than
// imported: main.js imports this module, and the PWA's main.js is a
// different file from the app's while its boot.js is this one byte for byte.
// Change the two together (and main.js's comment should point back here).
// The inputs are the same as well, window.innerWidth and innerHeight, so
// the POST is tall exactly when the screen under it comes up stacked. What
// that rule does with everything that is not a phone held upright:
//   - a phone on its side (844x390) is not tall. It keeps the wide stage,
//     at 0.36 there: 10 px type, as in 1.1.x.
//   - an upright tablet under 860 px wide (800x1280, 820x1180) IS tall, and
//     is one of the windows scaled by height.
//   - an upright tablet 860 px wide or more keeps the WIDE stage, a band
//     across the middle of the screen (15 px type at 1024 px wide), because
//     its layout is the rails one. The alternative not taken: tall for every
//     upright window whatever its width. It would read better on that
//     tablet, and it would leave the POST and the screen under it
//     disagreeing about what kind of device this is.
//
// A ROTATION MID-POST re-decides on the spot. fitSplash() is the resize
// listener: the class flips, and the lines already on screen are laid out
// on the other stage in the same frame. No beat restarts, waits or is
// skipped, because no beat ever knew the geometry, and a tap that lands
// during the turn skips as it would at any other moment. (The alternative,
// holding whichever stage the POST started on until the fire, would leave a
// turned phone reading sideways for up to 30 s.)
//
// THE BACKDROP on the tall stage is the wide art re-cut by the stylesheet,
// not a second image and not live text; why, and what each of the other
// POST copies would need, is written beside the cuts in css/style.css.
const WIDE_W     = 1920;   // the baked art: app/splash.png
const WIDE_H     = 1080;
const TALL_MAX_W = 860;    // == PORTRAIT_MAX_W in main.js (and web-ver's)
const TALL_W     = 700;    // 50 cells of 14 px: 46 for the longest row + 2 + 2
const TALL_MIN_H = 1200;   // the tall stack at its tightest; style.css has the sum

// main.js's isPortrait(), strict on both tests like the original: a square
// window is not upright, and 860 px wide is already rails.
function isTall(W, H) {
  return H > W && W < TALL_MAX_W;
}

// The room the tall stage may use: the window less its safe-area insets, so
// nothing lands under a notch, a camera hole or the gesture bar. env(safe-
// area-inset-*) can be read from CSS only (main.js's safeInsets() goes
// through a probe element for the same reason), so the tall rule in
// style.css puts the four insets on #splash as padding, which also moves the
// stage, and this reads the padding back. An engine with no env() drops that
// declaration and reports 0, which is the right answer for it. The wide
// stage takes no inset, as before: it is contained and centered, and a phone
// on its side leaves it 75 px clear at either end.
function safeBox(splash, W, H) {
  let padX = 0, padY = 0;
  if (window.getComputedStyle) {
    const cs = window.getComputedStyle(splash);
    padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight)  || 0);
    padY = (parseFloat(cs.paddingTop)  || 0) + (parseFloat(cs.paddingBottom) || 0);
  }
  return { w: Math.max(1, W - padX), h: Math.max(1, H - padY) };
}

// Pick the stage and scale it. The backdrop used to be an object-fit:
// contain <img>, which centers and scales itself but gives the overlay no
// way to follow. Same geometry, done explicitly: a fixed-size stage scaled
// by the contain factor, with the art and the text as siblings inside it.
// The wide branch is 1.1.x's fit() unchanged; the tall one differs in that
// only its width is fixed, so it also writes the height the stage must be,
// in design px, for the scaled stage to end exactly on the safe box.
//
// A window with no size yet is left alone rather than scaled to nothing
// (a WebView can report 0 x 0 before its first layout; the resize that
// follows brings us back here).
function fitSplash() {
  const splash = document.getElementById("splash");
  const stage  = document.getElementById("splash-stage");
  if (!splash || !stage) return;
  const W = window.innerWidth, H = window.innerHeight;
  if (!(W > 0 && H > 0)) return;
  const tall = isTall(W, H);
  // The class first: the insets are padding that only the tall rule sets.
  splash.classList.toggle("tall", tall);
  let s;
  if (tall) {
    const box = safeBox(splash, W, H);
    s = Math.min(box.w / TALL_W, box.h / TALL_MIN_H);
    stage.style.setProperty("--splash-tall-h", (box.h / s) + "px");
  } else {
    s = Math.min(W / WIDE_W, H / WIDE_H);
  }
  stage.style.setProperty("--splash-scale", String(s));
  // The stage has a size now: style.css keeps an UPRIGHT window's stage out
  // of sight until this class says so (the note below).
  splash.classList.add("fitted");
}

// Fit once as the module is evaluated, long before runBootSplash() is called
// (init() awaits the DOS font first, up to 3 s). The stylesheet cannot do
// this by itself, since a scale is a bare number and CSS cannot divide one
// length by another, so until some script runs the stage sits at scale 1.
// On a TV that IS the right scale, which is why the art can paint before any
// script does. On an upright phone it is a 390 px slice out of the middle of
// a 1920 px picture ("DE  TE", seen in headless Firefox 2026-11-29), and it
// used to stay up until the font had landed. Two things now, for upright
// windows only: style.css hides the stage there until `fitted` is set, so
// the phone shows black instead of the slice; and this call sets it as soon
// as the module graph has loaded instead of after the font. A landscape
// window never matches that rule and paints its art first, as always. (An
// inline classic script in index.html, a second copy of this function,
// would put the right picture in the very first frame on a phone as well;
// not done in the first cut.) Guarded twice: node has no document when a
// test harness imports this file, and nothing thrown here may take the
// module graph, and with it the whole boot, down with it.
if (typeof document !== "undefined") {
  try { fitSplash(); } catch (e) { /* runBootSplash() fits again */ }
}

export function runBootSplash(opts) {
  const splash = document.getElementById("splash");
  const stage  = document.getElementById("splash-stage");
  const post   = document.getElementById("splash-post");
  const final  = document.getElementById("splash-final");
  const prompt = document.getElementById("splash-prompt");
  const onDone = opts.onDone;
  const holdFrom = opts.holdFrom || 0;

  // No splash in the DOM (or a stripped-down host page): nothing to animate.
  if (!splash || !stage || !post || !final) {
    onDone();
    return;
  }

  // --- the stage ------------------------------------------------------------
  // Which of the two, and how large: fitSplash(), above. Fitted again here
  // (the window may have turned since the module loaded) and on every resize
  // until the fire.
  fitSplash();
  window.addEventListener("resize", fitSplash);

  // --- line model ---------------------------------------------------------
  // One entry per POST line, appended as it starts. `dots` is how many have
  // ticked in so far; `value` stays empty until the line settles, at which
  // point the leader fills to DOT_COLUMN in one go.
  const lines = [];
  let cursorLine = -1;   // which line the cursor trails; -1 = its own blank row

  function render() {
    let html = "";
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i];
      const pad = Math.max(2, DOT_COLUMN - L.label.length);
      const shown = L.value ? pad : Math.min(L.dots, pad);
      // `blur` is a leading character count, not a flag: only the digits
      // smear during the memory count, not the word beside them.
      html += L.blur
        ? '<span class="splash-count">' + L.label.slice(0, L.blur) + "</span>" + L.label.slice(L.blur)
        : L.label;
      html += " " + ".".repeat(shown);
      if (L.value) html += " " + statusHtml(L.value);
      if (i === cursorLine) html += CURSOR;
      html += "\n";
    }
    if (cursorLine === -1) html += CURSOR;
    post.innerHTML = html;
  }

  // --- cancellable clock --------------------------------------------------
  // Every wait in the sequence goes through sleep(). After cancel() the
  // pending timer is cleared and no new sleep ever resolves, so the async
  // chain simply stops where it is — there is no abort flag to check after
  // each await, and no half-applied step.
  let cancelled = false;
  let timer = null;
  function sleep(ms) {
    return new Promise(function (resolve) {
      if (cancelled) return;
      timer = setTimeout(resolve, ms);
    });
  }
  function cancel() {
    cancelled = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  // --- steps --------------------------------------------------------------
  // Tick `dots` dots in one at a time, then fill the leader and print the
  // status word. `dots` of 0 means the step did no work at all and the value
  // lands immediately — which is the whole reason a SKIP, or the dance row's
  // DISABLED, is worth 0 dots.
  async function step(label, dots, value) {
    const L = { label: label, dots: 0, value: "", blur: 0,
                end: { value: value } };
    lines.push(L);
    cursorLine = lines.length - 1;
    render();
    for (let i = 0; i < dots; i++) {
      await sleep(DOT_MS);
      L.dots++;
      render();
    }
    await sleep(SETTLE_MS);
    L.value = value;
    render();
    return L;
  }

  // The memory count: the number spins up from 0K under a blur with the
  // cursor sitting beside it, then lands on 640K sharp and settles like any
  // other line. The label is right-padded to a fixed 3 digits so "embers"
  // never moves while the digits churn.
  async function countEmbers() {
    const label = function (k) { return String(k).padStart(3, " ") + "K embers"; };
    const L = { label: label(0), dots: 0, value: "", blur: 4,
                end: { value: "OK", label: label(EMBERS_K) } };
    lines.push(L);
    cursorLine = lines.length - 1;
    render();
    const start = now();
    for (;;) {
      await sleep(25);
      const t = Math.min(1, (now() - start) / RAM_MS);
      // Counted in 8K steps: fast enough to smear, coarse enough to read as
      // a machine walking banks rather than a decorative odometer.
      L.label = label(Math.round((t * EMBERS_K) / 8) * 8);
      render();
      if (t >= 1) break;
    }
    // Sharpen on the landing frame, not on the settle: the number is meant to
    // come into focus at 640K and only then get its leader.
    L.blur = 0;
    render();
    await sleep(SETTLE_MS);
    L.value = "OK";
    render();
  }

  // Step 3 resolves the entitlement answer the rest of the screen depends on.
  // main.js fires isEntitled() at the top of boot, so by the time we get here
  // it has had HOLD_MS + the first two steps to land — no guess at t=0 is
  // needed, which is exactly why the animated POST works where a premium
  // splash variant could not (webOS wipes its cache on every version bump,
  // and tvOS keeps none at all).
  //
  // The promise is raced against the first dot rather than awaited outright:
  // a known-entitled answer stops there (POST_TEX_FOUND_DOTS), and anything
  // else — not entitled, or not back yet — runs the full four dots
  // (POST_TEX_MISSING_DOTS; three until 1.2.0) and takes whatever has
  // arrived by then. Slow stores therefore cost the screen nothing.
  async function detectPremium(entitled) {
    // The co-processor line, as an XT BIOS printed its 8087 check: the label
    // is the spec, the verdict is the part found in the socket.
    const label = POST_TEX_LABEL;
    // Pessimistic until the store says otherwise: if a skip lands before the
    // answer does, NOT INSTALLED is what this line was going to say anyway.
    const L = { label: label, dots: 0, value: "", blur: 0,
                end: { value: POST_TEX_MISSING } };
    lines.push(L);
    cursorLine = lines.length - 1;
    render();

    let answer = null;
    entitled.then(function (v) {
      answer = v;
      if (v === true) L.end = { value: POST_TEX_FOUND };
    }, function () { /* never rejects today; NOT INSTALLED is the right fallback */ });

    // The dots a found part costs, then the verdict is read; an empty or
    // silent socket ticks on to the full count. (Written as 1, then 2, 3
    // until 1.2.0; the counts are named now so the identity above has one
    // place to live.)
    while (L.dots < POST_TEX_FOUND_DOTS) {
      await sleep(DOT_MS);
      L.dots++;
      render();
    }
    if (answer !== true) {
      while (L.dots < POST_TEX_MISSING_DOTS) {
        await sleep(DOT_MS);
        L.dots++;
        render();
      }
    }
    await sleep(SETTLE_MS);
    const ok = answer === true;
    L.value = ok ? POST_TEX_FOUND : POST_TEX_MISSING;
    render();
    return ok;
  }

  async function sequence() {
    // Backdrop alone for the hold, then the cursor on its own line.
    await sleep(Math.max(0, HOLD_MS - (now() - holdFrom)));
    render();
    await sleep(CURSOR_MS);

    await step("Initializing hearth", 3, "OK");
    await countEmbers();
    const ok = await detectPremium(opts.entitled);
    // Steps 4 to 6, the three premium rows under the verdict: a dot each
    // when TEX is installed, none when it is not, which is what the empty
    // socket's extra dots paid for (the POST_*_DOTS block). The two drivers
    // read OK or SKIP. Named the way the rest of the app names them
    // (KK_MODULE_NAME is the HUD's product-name spelling, not the button's).
    const featureDots  = ok ? POST_FEATURE_DOTS : 0;
    const featureValue = ok ? "OK" : "SKIP";
    await step("Loading " + KK_MODULE_NAME + " audio", featureDots, featureValue);
    await step("Configuring CRT adapter",              featureDots, featureValue);
    // The dance row (1.2.0): the same dots as the two above it, and its own
    // two statuses (POST_DANCE_ON / POST_DANCE_OFF, the user's words). Last
    // of the premium rows, so a free boot's SKIP, SKIP and DISABLED stack
    // straight under NOT INSTALLED as one yellow block, and directly above
    // the APU the dancers would have been following.
    await step(POST_DANCE_LABEL, featureDots, ok ? POST_DANCE_ON : POST_DANCE_OFF);
    await step("Initializing APU (4ch)", 1, "OK");
    await step(SONGS.length + "-carol system", 0, "READY");

    cursorLine = lines.length - 1;
    render();
    final.innerHTML = finalHtml(0, false);
    await sleep(FINAL_MS);
    for (let d = 1; d <= FINAL_DOTS; d++) {
      await sleep(DOT_MS);
      final.innerHTML = finalHtml(d, false);
    }
    await sleep(DOT_MS);
    final.innerHTML = finalHtml(FINAL_DOTS, true);   // ... HOT
    await sleep(DOT_MS);
    showPrompt();
    // TOTAL_MS is measured from navigation start, like HOLD_MS, so the whole
    // POST is 30 s to the fire however long the machine took to get here.
    await sleep(Math.max(0, TOTAL_MS - now()));
    finish();
  }

  function showPrompt() {
    if (!prompt) return;
    prompt.textContent = PROMPT_TEXT;
    prompt.classList.add("on");   // starts the blink lit, at this moment
  }

  // --- teardown -----------------------------------------------------------
  let finished = false;
  function finish() {
    if (finished) return;      // idempotent: the timer and a keypress can race
    finished = true;
    cancel();
    window.removeEventListener("keydown", onSkip, true);
    window.removeEventListener("pointerdown", onSkip, true);
    window.removeEventListener("resize", fitSplash);
    splash.remove();
    onDone();
  }

  // Any key or click skips. It jumps to the END state — the completed screen,
  // premium verdict included — rather than aborting mid-POST, so nothing
  // downstream ever sees a half-run boot. The listeners do not preventDefault
  // or stop propagation: the key must still reach main.js's onKeyDown, which
  // is what keeps Back alive during the splash.
  //
  // A pointer press that skips is the one thing held back, and only its
  // click (swallowClickOfPress, at the foot of this file). The splash comes
  // down on the DOWN half of the press, so when the finger lifts it is over
  // the screen that was under the boot screen, and a tap's click goes to
  // whatever is there. On a phone held upright that is the control block,
  // which is exactly where the tall POST prints PREHEATING THE COALS and
  // STRIKE ANY KEY TO IGNITE: a free user who tapped there to skip had
  // TEX.SYS SETUP open out of the boot screen (the tap landed on a bonus
  // theme or KILLER KARD), or the theme changed and the rotation stopped, or
  // the fire retuned, or the sound on (seen 2026-11-29 in headless Firefox at
  // 412x915 and 360x640). A tap on the POST means "skip" and nothing else.
  // The mechanism is as old as the skip itself; the tall stage is what put
  // the invitation over the keys. A mouse was never affected (its click goes
  // to the body, or nowhere on the old engines), and a key is not a press:
  // neither loses anything to the hold.
  function onSkip(e) {
    if (e.repeat) return;      // "any key" — a held button's repeats don't count
    if (e.type === "pointerdown") swallowClickOfPress();
    cancel();
    paintEnd();
    finish();
  }
  function paintEnd() {
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i];
      if (L.value) continue;
      L.blur = 0;
      if (L.end.label) L.label = L.end.label;
      L.value = L.end.value;
    }
    cursorLine = lines.length - 1;
    render();
    final.innerHTML = finalHtml(FINAL_DOTS, true);
  }

  window.addEventListener("keydown", onSkip, true);
  window.addEventListener("pointerdown", onSkip, true);

  sequence();
}

// --- The click a press still owes -------------------------------------------
// A pointer press is two halves, and the page is owed a `click` when the
// second one lands. Something that acts on the DOWN half and changes what
// lies under the pointer therefore has that click still coming, aimed at
// whatever it has just put there: a touch engine sends a tap's click to the
// element under the finger when the finger LIFTS, not to the one it landed
// on. Two things in the app do that. main.js's gated stoke is the one this
// was written for (TEX.SYS SETUP comes up under the finger, and the same tap
// pressed [ INSTALL ]; the comment there has the whole story). The tap that
// skips the POST is the other (onSkip, above: the boot screen goes and the
// panel keys are there).
//
// swallowClickOfPress() is called from inside such a pointerdown and takes
// that one click out before anything else on the page hears it. It listens
// on the window in the capture phase, which runs ahead of every other
// listener there is. Only a real click is held: one the page makes itself
// (button.click(), the DOS windows' OK-key path) is not the press's and
// passes untouched.
//
// THE HOLD ENDS WHEN THE PRESS DOES, by whichever of these comes first:
//
//   the click            It is swallowed, and the hold goes with it.
//   the press is let go  pointerup or pointercancel, and then PRESS_CLICK_MS
//                        with no click. Plenty of presses never get one: the
//                        right or middle mouse button, a long touch, a touch
//                        that moved, and, on Chromium before 73 (webOS 5.0 is
//                        68), a left mouse press whose two halves land on
//                        different elements, which is exactly what a press
//                        that changed the page under itself is.
//   the next press       Its pointerdown: whatever click follows is its own.
//
// The second way out was missing until the 1.2.0 review, and the comment
// here claimed "no later click is ever lost". One was. A press with no click
// that was followed by keys instead of a pointer left the hold armed for
// good, and the next real click it saw was the one the engine itself makes
// when OK / Enter activates a focused panel key (main.js onKeyDown counts on
// that click): the key showed its pressed look and did nothing; the second
// OK worked. On LG that is a Magic Remote click on the fire by a free user,
// Back, the D-pad to a key, OK. (Seen 2026-11-29 in headless Firefox, with
// the right button, the middle button and a 1.2 s touch standing in for the
// split press.)
//
// PRESS_CLICK_MS is how long after the release a click may still turn up. A
// mouse's follows its pointerup at once and a tap's within the engine's tap
// delay, 300 ms on the engines that still have one; 700 is past that with
// room to spare, and still well short of the time it takes to let go of the
// pointer and find a key.
//
// Only one hold exists at a time: a second can only be set from a later
// pointerdown, and that pointerdown has already released the first. The
// press that sets the hold cannot release it: a listener added while an
// event is being dispatched is not called for that event.
//
// It lives in this module, although the POST is only one of the two callers,
// because this is the one module that cannot import it from anywhere else:
// main.js imports boot.js, and the PWA's boot.js is this file byte for byte
// beside a main.js that is not the app's.
const PRESS_CLICK_MS = 700;

export function swallowClickOfPress() {
  let timer = null;
  const release = () => {
    clearTimeout(timer);
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("pointerdown", release, true);
    window.removeEventListener("pointerup", onPressOver, true);
    window.removeEventListener("pointercancel", onPressOver, true);
  };
  // The press is over. Its click, if it has one, comes now or not at all.
  const onPressOver = () => {
    clearTimeout(timer);
    timer = setTimeout(release, PRESS_CLICK_MS);
  };
  const onClick = (e) => {
    if (!e.isTrusted) return;
    release();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener("click", onClick, true);
  window.addEventListener("pointerdown", release, true);
  window.addEventListener("pointerup", onPressOver, true);
  window.addEventListener("pointercancel", onPressOver, true);
}

// performance.now() is ms since navigation start, so HOLD_MS can be spent
// from page load rather than from whenever the module graph finished.
function now() {
  return (window.performance && window.performance.now) ? window.performance.now() : Date.now();
}
