// Bootstrap: load font, lay out the bordered fire box + side panels (mirroring
// AppLayout.cpp geometry), wire controls/keys, and run the fire loop.
//
// Web edition — adds PWA service-worker registration, an idle cursor hide,
// a fullscreen toggle, and the exit-intent donation pop-up.

import { COLS, ROWS, TIMER_MS, FONT_NAME, PANEL_W } from "./constants.js";
import { PALETTES } from "./palettes.js";
import { Fire } from "./fire.js";
import { Crt } from "./crt.js";
import { AudioEngine, Mode } from "./audio.js";
import { DanceScheduler } from "./dance.js";
import { PLATFORM, keepScreenAlive, registerRemoteKeys, exitApp, isBackKey, applySafeArea, reduceMotion, danceLatencyFallbackMs } from "./platform.js";
import { initDonation, noDonate } from "./donate.js";
import { runBootSplash, swallowClickOfPress } from "./boot.js";
import { runIntro } from "./intro.js";
import { createHud } from "./hud.js";
import { startAnalytics } from "./analytics.js";

const fontSpec = (px) => `${px}px "${FONT_NAME}", monospace`;

const fire = new Fire();
const audio = new AudioEngine();

// Exit intent is a POINTER gesture -- the cursor leaving through the top of
// the viewport -- so on a touch device the donation pop-up had no way in at
// all. Rather than invent a mobile nag that interrupts, the pop-up gets a
// door: the HUD's lower-right slot, which in this free edition is empty
// forever (it exists for the premium nag the TV builds run, and there is no
// premium here). It already yields the row if it would collide with the
// now-playing readout, and the 1 Hz blink is already on the element.
//
// It is shown on EVERY pointer type, not just coarse ones. It was gated to
// coarse at first, on the reasoning that a mouse already has exit intent --
// but `(pointer: coarse)` is read once at load, so anything that changes
// afterwards is missed, and the gate mostly succeeded at hiding the control
// from the person developing it. A passive corner readout is also not the
// kind of "nag" that decision was about: it interrupts nothing.
//
// 1.2.0 gave the TV builds' nag a longer line: while a carol plays for a free
// user it reads DANCERS DISABLED TEX NOT INSTALLED, because that user's fire
// would be dancing to the carol. None of that is carried here. Nobody who
// opens this edition is a free user in that sense (nothing is gated, the
// dance included; see "Dancing flames" below), so no dancers are disabled and
// the slot stays what it was: the door to the donate card, reading the same
// two words whatever is playing. PROVISIONAL (1.2.0, user to decide); hud.js
// says the same at its head.
const DONATE_NAG_TEXT = "DONATE HERE!";
// Always lit, per the brief -- NOT hud.js's setNag() duty cycle, which shows
// the premium nag for 10 s per NOW PLAYING, at most 5 min apart. That cadence exists to keep
// a blinking corner from etching an LG OLED panel, and a permanent blink
// gives that protection up. Since this one is always on the anti-burn-in
// drift matters MORE, not less, so it is kept: same +-3 px / +-1 px jitter
// hud.js uses, just on its own slow timer instead of once per duty cycle.
const DONATE_DRIFT_MS = 30000;
const DONATE_DRIFT_X  = 3;
const DONATE_DRIFT_Y  = 1;
let openDonation = () => {};
let donateNagOn = false;

const jitter = (n) => Math.floor(Math.random() * (2 * n + 1)) - n;

function driftDonateNag() {
  if (!donateNagOn) return;
  hud.nag.style.transform =
    `translate(${jitter(DONATE_DRIFT_X)}px, ${jitter(DONATE_DRIFT_Y)}px)`;
}

// DEMO, flashing across the fire in big letters (user, 2026-12-06): this
// edition is a demonstration, not the app (firesideterminal.online), and
// says so where everyone looks. ?IDSPISPOPD hides it with the donate nag and
// card (donate.js noDonate()), for screenshots and recordings.
//   - Over the fire and its CRT glow, under the scanline grid: the HUD's
//     layer (css/style.css #demo), so the grid lays its lines over it.
//   - Takes no pointer, so a tap on it still stokes the fire beneath.
//   - Sized off the fire font, so it spans DEMO_SPAN of the fire's width
//     whatever the window: the DOS font's cell width is linear in its size.
//   - Blinks DEMO_BLINK_MS on, DEMO_BLINK_MS off, and moves with every blink
//     (user, 2026-12-06: "move with every blink and slowly everywhere"): each
//     time it comes back it is DEMO_STEP_COLS across and DEMO_STEP_ROWS down
//     (or up) from where it went out, and it bounces off the edges of the
//     fire, so over a minute or two it wanders the whole box. The two steps
//     are in a ratio that never repeats a short path, so no strip of the fire
//     is crossed more than any other. A word this size held in one place
//     would etch an OLED in an evening; the duty cycle halves the dose and
//     the wander spreads it over everything, the HUD drift's reasoning at the
//     scale of the thing being drawn.
const DEMO_TEXT      = "DEMO";
const DEMO_SPAN      = 0.6;
const DEMO_BLINK_MS  = 1000;
const DEMO_STEP_COLS = 1;
const DEMO_STEP_ROWS = 0.618;
const DEMO_OPACITY   = 0.85;
let demo     = null;
let demoWord = null;
let demoOn   = false;
// Where the word is, as a fraction of how far it can travel each way (so a
// relayout keeps its place), and which way it is heading. Starts anywhere.
const demoAt  = { x: Math.random(), y: Math.random() };
const demoDir = { x: Math.random() < 0.5 ? -1 : 1, y: Math.random() < 0.5 ? -1 : 1 };

function buildDemo() {
  demo = document.createElement("div");
  demo.id = "demo";
  demoWord = document.createElement("span");
  demoWord.id = "demo-word";
  demoWord.textContent = DEMO_TEXT;
  demo.appendChild(demoWord);
  document.body.insertBefore(demo, document.getElementById("grid"));
}

// How far the word can travel inside the box, in px, each way.
const demoRange = () => ({
  x: Math.max(0, demo.clientWidth - demoWord.offsetWidth),
  y: Math.max(0, demo.clientHeight - demoWord.offsetHeight),
});

function placeDemo() {
  const r = demoRange();
  demoWord.style.transform =
    `translate(${Math.round(demoAt.x * r.x)}px, ${Math.round(demoAt.y * r.y)}px)`;
}

// One step along each axis, reflected off the box's edges.
function stepDemo() {
  const r = demoRange();
  const step = { x: DEMO_STEP_COLS * layout.cw, y: DEMO_STEP_ROWS * layout.ch };
  for (const k of ["x", "y"]) {
    if (r[k] <= 0) { demoAt[k] = 0.5; continue; }
    let f = demoAt[k] + demoDir[k] * step[k] / r[k];
    if (f > 1) { f = 2 - f; demoDir[k] = -1; }
    if (f < 0) { f = -f;    demoDir[k] = 1; }
    demoAt[k] = Math.min(1, Math.max(0, f));
  }
}

// The box covers the fire grid exactly (layout.cols x ROWS cells from fireX,
// fireY); the word moves inside it. The live column count, not COLS: a
// window wider than 16:9, or a phone on its side, burns more than 80
// (computeLayout, rules 1 and 3), and the word still spans DEMO_SPAN of it,
// up to the box's height (line-height 1, so the word is px tall): past about
// 210 columns, a window far wider than 16:9, the height is what stops it.
function positionDemo() {
  if (!demo || !layout) return;
  const px = Math.min(Math.floor(layout.fontPx * DEMO_SPAN * layout.cols / DEMO_TEXT.length),
                      ROWS * layout.ch);
  Object.assign(demo.style, {
    left:   `${layout.fireX}px`,
    top:    `${layout.fireY}px`,
    width:  `${layout.cols * layout.cw}px`,
    height: `${ROWS * layout.ch}px`,
    font:   fontSpec(px),
  });
  placeDemo();
}

// The theme's alert color, glowing a little, as the DOS chrome's
// NOT INSTALLED does on the TV builds.
function styleDemo(p) {
  if (!demo) return;
  demo.style.color = p.hot;
  demo.style.textShadow = `0 0 0.08em ${p.hot}`;
  demo.style.opacity = String(DEMO_OPACITY);
}

function blinkDemo() {
  demoOn = !demoOn;
  if (demoOn && layout) {
    stepDemo();
    placeDemo();
  }
  demo.style.visibility = demoOn ? "visible" : "hidden";
}

let paletteIndex = 0;
let crtEnabled = false;
let layout = null;

const fireCanvas = document.getElementById("fire");
const fireCtx = fireCanvas.getContext("2d");
const leftPanel = document.getElementById("left");
const rightPanel = document.getElementById("right");
// No premium blink on this free edition, but the always-lit DONATE HERE! is
// burned in, beside the now-playing burn (PLAN-1.1.0.md feature 14). Like the
// premium nag it belongs to the build, so ?IDSPISPOPD hides the live nag and
// leaves this burn.
const crt = new Crt(fireCanvas, document.getElementById("crt"), document.getElementById("grid"),
                    { nag: DONATE_NAG_TEXT });
let hud = null;

const palette = () => PALETTES[paletteIndex];

// --- Font metrics ----------------------------------------------------------
function measure(ctx, px) {
  ctx.font = fontSpec(px);
  const m = ctx.measureText("Mg");
  const ascentRaw = m.fontBoundingBoxAscent || m.actualBoundingBoxAscent || px * 0.8;
  const descentRaw = m.fontBoundingBoxDescent || m.actualBoundingBoxDescent || px * 0.2;
  return {
    cw: Math.max(1, Math.round(ctx.measureText("-").width)),
    ch: Math.max(1, Math.ceil(ascentRaw + descentRaw)),
    ascent: Math.round(ascentRaw),
  };
}

// --- Layout ----------------------------------------------------------------
// Two geometries, one contract.
//
// LANDSCAPE is the TV layout: the bordered box between two vertical button
// rails, mirroring AppLayout.cpp so the panels track the fire box.
// Since 2026-12-09 it also widens the fire on a window wider than 16:9 and
// pairs the keys on a phone on its side (the rules above RAIL_KEYS, below);
// at 16:9 and narrower, off a phone, it is still exactly the TV layout.
//
// PORTRAIT (PLAN-1.1.0.md feature 10) stacks instead -- frame on top,
// full-width controls underneath. It exists because 83 columns plus two
// 225 px rails simply do not fit across a viewport held upright, and the old
// single geometry did not degrade, it inverted: `W - 2*PANEL_W - 40` went
// NEGATIVE on a 375 px phone, the font slammed into its floor, the right rail
// was laid out entirely off-screen (measured x = 577) and the left one sat on
// top of the fire clipping its own labels.
//
// Scaling the whole TV layout down to fit was the cheaper option and it is
// the wrong one here: 375/1920 is 0.195, which letterboxes the entire UI into
// a 211 px strip of 3.5 px text. The 80x32 grid is TEXTURE -- it still reads
// as fire at 4 px a cell -- but labels are TEXT, so portrait decouples the
// two and sizes panel type on its own (PORTRAIT_BTN_PX, below).
//
// PORTRAIT_MAX_W and isPortrait() (below) are COPIED in boot.js, as
// TALL_MAX_W and isTall(): since 1.2.0 the POST is tall exactly when the
// screen under it comes up stacked. Copied, because boot.js cannot import
// them from here: this module imports boot.js, and boot.js is the TV app's
// file byte for byte, beside a main.js there that is not this one. Nothing
// in the code ties the 860s together: change one without the others (here,
// boot.js, the app's main.js) and the boot screen and the layout under it
// disagree about which devices are upright.
const PORTRAIT_MAX_W  = 860;  // upright and narrower than this -> stacked
const PORTRAIT_MARGIN = 8;
const CONTROL_COLS    = 2;    // pairs the list up: FUEL / O2 / sound / premium
const BTN_MIN_H       = 44;   // touch-target floor
const BTN_GAP         = 6;
const STRIP_H         = 48;   // the palette row
const PORTRAIT_BTN_PX = 15;   // panel text -- NOT layout.fontPx
// The palette row shows all eight AT ONCE -- no scrolling. The cells split
// the width evenly and the type sizes itself to what a cell can hold: the
// largest size at which the LONGEST name still fits whole, capped at the
// control font and floored at STRIP_FONT_MIN.
//
// Above about 589 px -- upright tablets -- nothing truncates. That figure was
// worked out when DIGITAL RAIN (12 characters) was the longest name; since
// ABYSS took its slot back (2026-09-25) the longest is ALEJANDRA (9), so the
// real threshold is lower (522 px). Below it the row WRAPS to two rows of
// four (STRIP_WRAP_COLS) rather than ellipsizing: a single row on a phone
// floored at STRIP_FONT_MIN carried "DEF...", "CLA...", "ALE..." and
// "PHO..." at 360 px and "ALEJ..." / "PHOS..." at 411 px (2026-11-04), and
// a name cut to three letters is a bug, not a trade. Two rows of four give
// each cell a quarter of the width, which at 360 px holds ALEJANDRA at the
// control font itself, so on every phone the strip reads at the same size as
// the controls above it. The row still shows all eight AT ONCE -- eight
// palettes you can see and reach beat eight whole words parked off-screen
// behind a scroll gesture nobody knows is there -- it just costs one more
// row of the frame's budget, which the phone's height has to spare.
//
// The four geometry values are duplicated in css/style.css (`body.portrait
// #right`, `body.strip-wrap #right`) because the browser lays the cells out
// and this only predicts the result. Change them together or the type stops
// matching its cell.
const STRIP_GAP       = BTN_GAP;          // the control grid's own gap and gutters,
const STRIP_PAD_X     = PORTRAIT_MARGIN;  // so the two blocks line up edge to edge
const STRIP_CELL_PAD  = 2;     // each cell's gutters
const STRIP_FONT_MIN  = 11;
const STRIP_WRAP_COLS = 4;     // columns once the single row cannot carry the names
// Landscape floor: however little room the rails leave, the frame never gets
// squeezed below this, which is what keeps the width budget positive.
const MIN_BOX_W  = 320;
const FONT_FLOOR = 6;
// Below this a rail has no room for .panel's 12 px gutters and the longest
// labels ("KILLER KARD", "ALEJANDRA") clip; `body.tight-rails` drops them
// to 4 px. It shifts the HUD row 8 px out of register with the buttons, since
// hud.js hardcodes the 12 -- invisible, and not worth forking a shared file
// over at a width no shipping phone reports even on its side.
const RAIL_TIGHT_W = 100;

// --- Wide windows and phones on their side (user decisions 2026-12-09) -----
// Ported from the Qt exemplar's ScreenGeometry::compute()
// (src/Frontend/ScreenGeometry.cpp), which leads layout design. Three rules,
// all in the landscape branch of computeLayout(); none of them reaches
// portrait, a 1920x1080 TV, or a tablet at 16:9 or narrower:
//
//   1. WIDER THAN 16:9 -> MORE FIRE COLUMNS. The fire font is what the
//      height allows (the one a 16:9 window of the same height gets, wherever
//      that window is height-bound), the box keeps that 16:9 layout's side
//      margins, and every whole column that fits between them burns:
//      cols = max(COLS, floor((W - 2*margin)/cw) - 3).
//      Never fewer than COLS. The count is the layout's (`layout.cols`), and
//      relayout() hands it to Fire.resize(), which rebuilds the grid, the log
//      art, the ember bed and the hearth ledge for it; stoke and the dance's
//      `across` read the fire's own count. 3440x1440: 128 columns.
//   2. RAILS FILL THEIR MARGINS, AS ON A 1280x800 TABLET. A one-key-per-row
//      rail is its margin less RAIL_AIR_PER_PX of the fire font each side,
//      air to the window edge and to the frame (20 px at 1280x800's 18 px
//      type, where the rail stays PANEL_W). Every size copies that tablet's
//      proportions, TVs included: 1920x1080 rails are 362, not 225 (user
//      decision 2026-12-09). Never narrower than today's rail, so a window
//      whose margin cannot hold that keeps today's.
//   3. PHONE ON ITS SIDE -> TWO KEYS PER ROW. When one key per row would come
//      out under BTN_MIN_H, each rail pairs its keys, filled across then down
//      (the portrait grid's pairing: FUEL / O2 / sound / premium, and the
//      palettes in order), `body.paired-rails` in css/style.css. A paired key
//      is as wide as the longest label at PORTRAIT_BTN_PX plus PAIR_PAD_X a
//      side; BTN_GAP between keys both ways; PORTRAIT_MARGIN of air to the
//      window edge and to the frame; no side gutter. Where the width cannot
//      spare that beside a COLS-column box the keys narrow and the labels
//      shrink with them (never under the fire font), so the fire never drops
//      under COLS; whatever width is left over burns as extra columns.
//
// The pairing test asks the HEIGHT, not today's fit: it is made with the font
// the window's height allows (tallFontPx), as the exemplar makes it with its
// scaled font. Today's fit is squeezed by the 225 px rails on a small tablet
// (962x552 lays out 11 px type, keys 42.5 px tall) and would flip it to pairs;
// asked of the height, only a window under about 488 px tall pairs, which is
// every phone on its side and no tablet.
//
// The exemplar's figures are logical pt/dp at its own scaled font; the web's
// fit lands a pixel off here and there (9 px type where the exemplar has 8),
// so its column counts differ: iPhone 16 (852x393) 82 here, 104 there.
const RAIL_KEYS   = 8;    // keys per rail; both rails carry eight
const RAIL_GAP    = 8;    // between one-per-row keys: .panel button + button
const RAIL_GUTTER = 12;   // a one-per-row rail's side padding: .panel
const PAIR_PAD_X  = 6;    // each side of the longest label in a paired key
const RAIL_AIR_PER_PX = 20 / 18;   // rule 2: a rail's air per px of fire font

const isPortrait = (W, H) => H > W && W < PORTRAIT_MAX_W;

// env(safe-area-inset-*) is reachable from CSS only, so read it through a
// probe: portrait puts buttons against the bottom edge, where the home
// indicator lives, and the frame up under the notch.
function safeInsets() {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;" +
    "top:env(safe-area-inset-top,0px);bottom:env(safe-area-inset-bottom,0px)";
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const out = { top: parseFloat(cs.top) || 0, bottom: parseFloat(cs.bottom) || 0 };
  probe.remove();
  return out;
}

// Largest font whose frame fits the width and height budgets. cw is rounded
// to a whole pixel, so the size the ratios pick can still overflow by a few
// columns' worth -- hence the step-down against the real measured width.
//
// The same goes for height: ch is ceil()ed, so at small sizes the ratio
// under-estimates the line and the frame can come out taller than the
// window. On a phone held sideways (914x411 dp) it picked a size whose 39
// rows needed 429 px and clipped the frame's top border (2026-11-04). limitH
// is the hard ceiling, the whole window in landscape, NOT the 96% budget, so
// a size that already fits (39 x 27 = 1053 px at 1080p) is never stepped down
// and the TV layout is unchanged.
function fitFont(borderW, rowBudget, availW, availH, limitW, limitH) {
  const base = measure(fireCtx, 100);
  const byW = availW / borderW / (base.cw / 100);
  const byH = availH / rowBudget / (base.ch / 100);
  let px = Math.max(FONT_FLOOR, Math.floor(Math.min(byW, byH)));
  while (px > FONT_FLOOR) {
    const m = measure(fireCtx, px);
    if (m.cw * borderW <= limitW && m.ch * rowBudget <= limitH) break;
    px--;
  }
  return px;
}

const INNER_ROWS = ROWS + 4;               // 36 (fire + logs + embers + hearth base)
const TOTAL_ROWS = 1 + INNER_ROWS + 1 + 1;  // 39 (title lives in the bottom border)

// Today's landscape fit: the COLS-column box between two rails of PANEL_W
// (narrower only where the window cannot spare them). Returns the font and
// the rail width, which rule 2 then widens to fill the margin.
// computeLayout() runs it at the window's own size (wider than 16:9 too,
// rule 1).
function fitRails(W, H) {
  const railW = Math.max(0, Math.min(PANEL_W, Math.floor((W - MIN_BOX_W - 40) / 2)));
  const availW = W - 2 * railW - 40;   // keep the box between the panels
  // The step-down limit is the wider W - 2*railW - 8: if rounding pushes the
  // frame past the 40 px gutter it may eat into it rather than drop a whole
  // font size, which at these sizes costs a quarter of the box width.
  const fontPx = fitFont(COLS + 3, TOTAL_ROWS, availW, H * 0.96, W - 2 * railW - 8, H);
  return { fontPx, railW };
}

// The largest font whose COLS-column frame fits the window's height, width no
// object: the fire font a paired layout starts from (rule 3), and the one the
// pairing test is made with.
const tallFontPx = (H) => fitFont(COLS + 3, TOTAL_ROWS, Infinity, H * 0.96, Infinity, H);

function computeLayout(W, H) {
  const boxW80 = COLS + 3;            // 83: the COLS-column box every fit is made against
  const innerRows = INNER_ROWS;
  const totalRows = TOTAL_ROWS;
  const portrait = isPortrait(W, H);
  // The HUD row sits one row BELOW the frame (constants.js hudRowTop), so in
  // portrait the vertical budget is the frame plus that row plus one spare.
  const HUD_ROWS = 2;

  const inset = safeInsets();
  let fontPx, railW = PANEL_W, frameTop = 0, frameBudgetH = 0;
  let blockTop = 0, controlsH = 0, stripPx = 0, stripH = STRIP_H, stripWrap = false;
  // Rules 1 and 3: the box's side margin when its width is the window's to
  // fill (more than COLS columns where they fit), or -1 for the COLS-column
  // box centered as it always was.
  let margin = -1;
  let paired = false, pairPx = 0;

  if (portrait) {
    // The palette strip first, since its row count is part of the block the
    // frame has to leave room for. The type size is whatever the cell can
    // hold: the largest at which the longest name still fits whole, capped
    // at the control font. If even the floor cannot carry it in one row of
    // eight, the row wraps to STRIP_WRAP_COLS and the size is taken again
    // against the wider cell.
    const nameMax = PALETTES.reduce((n, p) => Math.max(n, p.name.length), 1);
    const cwPerPx = measure(fireCtx, 100).cw / 100;
    const fitPx = (cols) => {
      const cellW = (W - 2 * STRIP_PAD_X - (cols - 1) * STRIP_GAP) / cols;
      return Math.floor((cellW - 2 * STRIP_CELL_PAD) / nameMax / cwPerPx);
    };
    let stripCols = PALETTES.length;
    stripWrap = fitPx(stripCols) < STRIP_FONT_MIN;
    if (stripWrap) stripCols = STRIP_WRAP_COLS;
    const stripRows = Math.ceil(PALETTES.length / stripCols);
    stripPx = Math.max(STRIP_FONT_MIN, Math.min(PORTRAIT_BTN_PX, fitPx(stripCols)));
    stripH  = stripRows * STRIP_H + (stripRows - 1) * STRIP_GAP;

    const rows = Math.ceil(LEFT_LABELS.length / CONTROL_COLS);
    controlsH = rows * BTN_MIN_H + (rows - 1) * BTN_GAP;
    const blockH = controlsH + BTN_GAP + stripH;
    const availW = W - 2 * PORTRAIT_MARGIN;
    frameTop     = inset.top + PORTRAIT_MARGIN;
    frameBudgetH = H - inset.top - inset.bottom - blockH - PORTRAIT_MARGIN * 3;
    blockTop     = H - inset.bottom - PORTRAIT_MARGIN - blockH;
    fontPx = fitFont(boxW80, totalRows + HUD_ROWS, availW, frameBudgetH, availW, frameBudgetH);
  } else {
    frameBudgetH = H * 0.96;
    // Rule 3's test: would one key per row, in rails as tall as the frame the
    // height allows, come out under the touch floor? (Asked of the height on
    // purpose; see the rules above.)
    const tallPx = tallFontPx(H);
    const tallH  = innerRows * measure(fireCtx, tallPx).ch;
    const keyH = (h) => (h - (RAIL_KEYS - 1) * RAIL_GAP) / RAIL_KEYS;
    paired = keyH(tallH) < BTN_MIN_H;
    // Wider than 16:9 and short (868-987 x 488-555, e.g. 900x500), the
    // height allows a roomy font but the 225 px rails squeeze today's fit to
    // 8-9 px, leaving one-per-row keys of 29-43 px: pair those too.
    if (!paired && W * 9 > H * 16) {
      paired = keyH(innerRows * measure(fireCtx, fitRails(W, H).fontPx).ch) < BTN_MIN_H;
    }

    if (paired) {
      // A phone on its side. The font is what the height allows, NOT what
      // fits between 225 px rails (that put ~7 px type between them), and
      // steps down only if COLS columns and two of the narrowest paired rails
      // (labels at the fire font itself) cannot share the width.
      const labels = LEFT_LABELS.concat(PALETTES.map((p) => p.name));
      const labelW = (px) => {
        fireCtx.font = fontSpec(px);
        return labels.reduce((w, s) => Math.max(w, fireCtx.measureText(s).width), 0);
      };
      const pairRailW = (px) => 2 * (Math.ceil(labelW(px)) + 2 * PAIR_PAD_X) + BTN_GAP;
      const needW = (px) => boxW80 * measure(fireCtx, px).cw + 2 * (pairRailW(px) + 2 * PORTRAIT_MARGIN);
      fontPx = tallPx;
      while (fontPx > FONT_FLOOR && needW(fontPx) > W) fontPx--;

      // The rail: as wide as a PORTRAIT_BTN_PX label wants, or what the width
      // beside the COLS-column box can spare; the label size is whatever the
      // key then holds, between the fire font and PORTRAIT_BTN_PX.
      const room = Math.floor((W - boxW80 * measure(fireCtx, fontPx).cw) / 2) - 2 * PORTRAIT_MARGIN;
      railW = Math.max(0, Math.min(pairRailW(PORTRAIT_BTN_PX), room));
      const keyW = Math.floor((railW - BTN_GAP) / 2);
      const fitPx = Math.floor((keyW - 2 * PAIR_PAD_X) / (labelW(100) / 100));
      pairPx = Math.max(fontPx, Math.min(PORTRAIT_BTN_PX, fitPx));
      margin = railW + 2 * PORTRAIT_MARGIN;
    } else if (W * 9 > H * 16) {
      // Wider than 16:9 (rule 1): the margins of a 16:9 window as tall as
      // this one, and the extra width is fire. The font is today's fit at
      // the real width, which wider than 16:9 is what the height allows; on
      // any window from about 630 px tall up that is the 16:9 window's
      // own font. Under that the 16:9 window's font is squeezed by its 225 px
      // rails rather than its height (1000x500: 9 px, keys 33.5 px tall,
      // where today's fit gives 12 px and 47 px keys), so the wider window
      // keeps its own, and its margin never drops under today's clearance
      // (a rail plus half the 40 px gutter), which that font needs.
      ({ fontPx, railW } = fitRails(W, H));
      const W16 = Math.round(H * 16 / 9);
      margin = Math.max(Math.floor((W16 - boxW80 * measure(fireCtx, fontPx).cw) / 2), railW + 20);
    } else {
      // 16:9 and narrower: the TV layout, exactly as it always was.
      ({ fontPx, railW } = fitRails(W, H));
    }
  }

  const { cw, ch, ascent } = measure(fireCtx, fontPx);

  // The column count: COLS, or every whole column the margins leave room for.
  const cols = margin < 0 ? COLS : Math.max(COLS, Math.floor((W - 2 * margin) / cw) - 3);
  const innerW = cols + 1;            // 81 at COLS
  const borderW = cols + 3;           // 83 at COLS

  const borderX = Math.floor((W - borderW * cw) / 2);
  const borderY = portrait
    ? frameTop + Math.max(0, Math.floor((frameBudgetH - (totalRows + HUD_ROWS) * ch) / 2))
    : Math.floor((H - totalRows * ch) / 2);
  const fireX = borderX + 2 * cw;
  const fireY = borderY + ch;
  const rightBorderX = borderX + (innerW + 1) * cw;
  const bottomBorderY = fireY + innerRows * ch;
  const borderRight = borderX + (cols + 2) * cw;

  // Rule 2: a one-key-per-row rail fills the narrower of its two margins,
  // less RAIL_AIR_PER_PX of the fire font each side (1920x1080: 362 wide,
  // 29 px of air), but never drops under today's width.
  const frameRight = borderRight + cw;
  if (!portrait && !paired) {
    const side = Math.min(borderX, W - frameRight);
    railW = Math.max(railW, side - 2 * Math.round(fontPx * RAIL_AIR_PER_PX));
  }

  // Panel boxes. Landscape (AppLayout.cpp): vertically aligned to the inner
  // rows, centered in the left/right margins around the bordered box.
  // Portrait: full-bleed under the frame, controls grid then palette strip.
  //
  // Both rails are centered in their true margins, from the frame's outer
  // edge to the window's, so the air either side of a rail is even.
  const railY = borderY + ch;
  const railH = innerRows * ch;
  const rightEdge = frameRight;
  const leftBox = portrait
    ? { x: 0, y: blockTop, w: W, h: controlsH }
    : { x: Math.floor(borderX / 2 - railW / 2), y: railY, w: railW, h: railH };
  const rightBox = portrait
    ? { x: 0, y: blockTop + controlsH + BTN_GAP, w: W, h: stripH }
    : { x: Math.floor((rightEdge + W) / 2 - railW / 2), y: railY, w: railW, h: railH };

  // HUD/burn-in anchors -- deliberately NOT the panel boxes above. hud.js and
  // crt.js read the readout row as `leftX + 12` and `rightX + PANEL_W - 12`.
  // crt.js is the TV app's file byte for byte, and hud.js (this edition's own
  // file now) keeps the same geometry, so the contract is honored in both
  // geometries rather than forked. Landscape at full
  // rail width reproduces the old values exactly; portrait anchors the row
  // just inside the frame, since there are no rails beside it any more.
  //
  // In landscape the row lines up on the keys' OUTER edges: RAIL_GUTTER in
  // from a one-per-row rail's sides, and the rail's own sides when the keys
  // are paired (no gutter), so leftX / rightX are set back by the 12 the
  // readers add. Any rail width works: the readers never see railW.
  const gutter = paired ? 0 : RAIL_GUTTER;
  const leftX  = portrait ? borderX : leftBox.x + gutter - 12;
  const rightX = portrait ? borderX + borderW * cw - PANEL_W
                          : rightBox.x + railW - gutter + 12 - PANEL_W;

  // Landscape panel type. The rails' labels are the fire font, as on the TVs
  // -- but that font is sized to put 83 columns across the window, and on a
  // phone held sideways (800x360 dp) it came out at 7 px, which is texture,
  // not a label (2026-11-04). So a label gets what its rail can carry: the
  // largest size at which the longest label still fits the rail's width and
  // a key's share of its height, capped at the portrait control size and
  // never LESS than the fire font. At 1080p (26 px) and 720p (17 px) the fire
  // font is already the larger and nothing changes; the lift only reaches
  // windows under about 1100 px wide, where the fire font has dropped below
  // PORTRAIT_BTN_PX. The 12 / 4 px gutters and the 8 px gap are .panel's in
  // css/style.css; change them together. A phone on its side no longer comes
  // through here: its keys pair (rule 3) and carry pairPx.
  const tightRails = !portrait && !paired && railW < RAIL_TIGHT_W;
  let railPx = paired ? pairPx : fontPx;
  if (!portrait && !paired && fontPx < PORTRAIT_BTN_PX) {
    const base     = measure(fireCtx, 100);
    const labelMax = LEFT_LABELS.concat(PALETTES.map((p) => p.name))
      .reduce((n, s) => Math.max(n, s.length), 1);
    const keys = Math.max(LEFT_LABELS.length, PALETTES.length);
    const keyH = (railH - (keys - 1) * 8) / keys;
    const byW  = Math.floor((railW - 2 * (tightRails ? 4 : 12)) / labelMax / (base.cw / 100));
    const byH  = Math.floor((keyH - 4) / (base.ch / 100));
    railPx = Math.max(fontPx, Math.min(PORTRAIT_BTN_PX, byW, byH));
  }

  return {
    portrait, fontPx, font: fontSpec(fontPx), cw, ch, ascent,
    cols,   // fire columns: COLS, more on a window wider than 16:9 or a phone on its side
    borderX, borderY, fireX, fireY, rightBorderX, bottomBorderY,
    innerW, innerRows, borderW,
    leftBox, rightBox, leftX, rightX,
    // Panel text is sized independently of the fire font in portrait: the
    // grid may shrink to texture, a label may not.
    buttonPx: portrait ? PORTRAIT_BTN_PX : railPx,
    stripPx: portrait ? stripPx : railPx,
    stripWrap,
    tightRails,
    pairedRails: paired,
  };
}

// --- Panels ----------------------------------------------------------------
// Panel order matches tvOS (PLAN-1.1.0.md features 2 + 11): FUEL leads the
// flame pair, SOUND OFF leads the sound group, and the premium pair
// (KILLER KARD, CRT) sits together at the bottom.
const LEFT_LABELS = ["FUEL +", "FUEL -", "O2 +", "O2 -", "SOUND OFF", "PC SPEAKER", "KILLER KARD", "CRT FILTER"];
let leftButtons = [];
let rightButtons = [];
let crtButton = null;

function buildPanels() {
  leftPanel.innerHTML = "";
  rightPanel.innerHTML = "";
  leftButtons = LEFT_LABELS.map((label) => {
    const b = document.createElement("button");
    b.textContent = label;
    leftPanel.appendChild(b);
    return b;
  });
  crtButton = leftButtons[7];
  rightButtons = PALETTES.map((p) => {
    const b = document.createElement("button");
    b.textContent = p.name;
    rightPanel.appendChild(b);
    return b;
  });

  // Left controls
  leftButtons[0].onclick = () => fire.incrementFuel();
  leftButtons[1].onclick = () => fire.decrementFuel();
  leftButtons[2].onclick = () => fire.incrementOxygen();
  leftButtons[3].onclick = () => fire.decrementOxygen();
  leftButtons[4].onclick = () => setSoundMode(Mode.Off);
  leftButtons[5].onclick = () => setSoundMode(Mode.PcSpeaker);
  leftButtons[6].onclick = () => setSoundMode(Mode.KillerKard);
  crtButton.onclick = () => toggleCrt();
  showSoundMode();

  // Right palette selectors
  rightButtons.forEach((b, i) => { b.onclick = () => selectPalette(i); });
  showPalette();
}

function positionPanels() {
  // The stacked/rails split is half geometry (here) and half flow direction
  // (css/style.css `body.portrait`), so the class and the boxes have to be
  // set together or the grid lands on rail coordinates.
  document.body.classList.toggle("portrait", layout.portrait);
  document.body.classList.toggle("strip-wrap", layout.stripWrap);
  document.body.classList.toggle("tight-rails", layout.tightRails);
  document.body.classList.toggle("paired-rails", layout.pairedRails);
  for (const [panel, box] of [[leftPanel, layout.leftBox], [rightPanel, layout.rightBox]]) {
    panel.style.left = `${box.x}px`;
    panel.style.top = `${box.y}px`;
    panel.style.width = `${box.w}px`;
    panel.style.height = `${box.h}px`;
  }
}

// Mirrors AppLayout::applyButtonStyle — button bg = palette text color, button
// text = palette background color.
function applyButtonStyle() {
  const p = palette();
  // Two sizes in portrait: the controls get a comfortable fixed size, the
  // palette cells get whatever their eighth of the width will carry. In
  // landscape both are the fire font and this is the old single pass.
  const ctrl  = `${layout.buttonPx}px "${FONT_NAME}", monospace`;
  const strip = `${layout.stripPx}px "${FONT_NAME}", monospace`;
  for (const [list, css] of [[leftButtons, ctrl], [rightButtons, strip]]) {
    for (const b of list) {
      // --key-face / --key-ink, which style.css's held and latched rules
      // swap (app/js/main.js's applyButtonStyle, the exemplar's look).
      b.style.setProperty("--key-face", p.text);
      b.style.setProperty("--key-ink", p.background);
      b.style.font = css;
    }
  }
  if (hud) hud.applyPalette(p);
  styleDemo(p);
}

// --- Actions ---------------------------------------------------------------
// Apply a palette without any side effect on the rotation — the shared path
// used by both a user press and the auto-rotation.
function applyPalette(i) {
  paletteIndex = i;
  applyButtonStyle();
  showPalette();
  crt.setMonochrome(palette().monochrome, palette().textRGB);
  console.log("[Palette]", palette().name);
}

// The theme keys latch as a radio group too (the Qt exemplar's showPalette):
// the key for the palette on screen stays hollow, the rotation's included.
function showPalette() {
  rightButtons.forEach((b, i) => b.classList.toggle("latched", i === paletteIndex));
}

function selectPalette(i) {
  if (i < 0 || i >= PALETTES.length) return;
  stopThemeRotation();   // the user is taking control of the theme
  applyPalette(i);
}
// --- Theme rotation ----------------------------------------------------------
// Until the user picks a theme, cycle the palette on its own so the app shows
// off the whole set unattended (PLAN-1.1.0.md feature 5). Armed when the boot
// splash clears, so the first advance never lands during the splash.
//
// The rotation walks the FULL list, premium themes included — it is a showcase,
// so it applies palettes directly and never consults the paywall gate. Only a
// deliberate palette press stops it; O2/fuel, sound and CRT input all leave it
// running. No persistence: every launch starts rotating again.
const ROTATE_MS = 30000;
let rotateTimer = null;

function startThemeRotation() {
  if (rotateTimer !== null) return;
  rotateTimer = setInterval(() => applyPalette((paletteIndex + 1) % PALETTES.length), ROTATE_MS);
}

function stopThemeRotation() {
  if (rotateTimer === null) return;
  clearInterval(rotateTimer);
  rotateTimer = null;
}

function setSoundMode(mode) {
  // Sound off, or one sound for another: the dance stops with what it was
  // dancing to. Every cue still waiting is dropped and a KillerKard flare-up's
  // lift settles at once (the exemplar's BurningLog::clearSound, which
  // main.cpp calls on Mode::Off; the worklet itself closes a flare when
  // KillerKard is left for the carols, but the page does not wait for that).
  // Pressing the key of the mode that is already playing changes nothing, so
  // it drops nothing.
  if (mode !== audio.mode) dancer.clear();
  audio.setMode(mode);
  showSoundMode();
}

// The three sound keys latch as a radio group (style.css .latched): the key
// for the mode that is playing stays hollow, as the exemplar's do (main.cpp
// showSoundMode). Read back from the engine, so the keyboard mirrors and
// Play/Pause latch the panel the same way the buttons do.
function showSoundMode() {
  leftButtons[4].classList.toggle("latched", audio.mode === Mode.Off);
  leftButtons[5].classList.toggle("latched", audio.mode === Mode.PcSpeaker);
  leftButtons[6].classList.toggle("latched", audio.mode === Mode.KillerKard);
}

function toggleCrt() {
  crtEnabled = !crtEnabled;
  crt.setEnabled(crtEnabled);
  // A latching key: the label stays CRT FILTER and the key stays hollow
  // while the filter is on (style.css .latched), as the exemplar's does.
  crtButton.classList.toggle("latched", crtEnabled);
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}

// --- Stoke the fire --------------------------------------------------------
// Click/tap in the lower half of the fire throws a shower of sparks out of
// the struck cell (fire.js stoke(); PLAN-1.1.0.md #1). The canvas backing
// store is sized to the window and its CSS box to the viewport (style.css
// #fire: 100% by 100%), and the hit is scaled through the element's
// rendered rect rather than read straight from clientX.
//
// FREE HERE (1.2.0). In the TV app, stoking the fire went behind the purchase
// together with the dancing flames (user decision 2026-11-29): a free user's
// press in reach opens TEX.SYS SETUP instead of stoking, and the stoke is
// retried when a purchase lands. This edition has no purchase and no such
// window, so a press in reach stokes for every visitor, as it has since
// 1.1.0 (PLAN-1.2.0.md section 7: "The PWA stays ungated"). The path keeps
// the app's two steps in the app's order, with nothing standing where its
// gate does:
//
//   1. the press is mapped to a cell and the fire is asked whether that cell
//      is in reach (fire.inStokeRange): at or below the middle row of the
//      grid, or on the log art and ember bed under it, which count as the
//      bottom row. Out of reach (up in the smoke, on the border, off the
//      grid) the press does nothing;
//   2. a press in reach stokes.
//
// PROVISIONAL (1.2.0, user to decide): stoke stays free in the demo, with
// ?IDSPISPOPD or without, like the dance (the note above danceAllowed).
// (The TV app also takes out the `click` of a press its gate answered with
// the purchase window. No window opens under a press here, so there is no
// such click to take out.)
function onFirePointerDown(e) {
  if (!layout) return;
  const rect = fireCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const px = (e.clientX - rect.left) * (fireCanvas.width / rect.width);
  const py = (e.clientY - rect.top) * (fireCanvas.height / rect.height);
  const col = Math.floor((px - layout.fireX) / layout.cw);
  const row = Math.floor((py - layout.fireY) / layout.ch);
  // The reach first, as in the app, though nothing waits on the answer here
  // but the stoke itself (fire.stoke() asks the same question again). Presses
  // on the log art and the ember bed are in reach, as the bottom of the fire;
  // the border, the smoke and everything off the grid are not.
  if (!fire.inStokeRange(col, row)) return;
  fire.stoke(col, row);
}

// --- Dancing flames --------------------------------------------------------
// With sound on, the fire moves to what is playing (1.2.0; the Qt exemplar
// leads, and this is the TV app's wiring, app/js/main.js, piece for piece).
// The pieces, in the order a cue meets them:
//
//   audio/fireside-processor.js  the synth says what it played and when the
//                     sample is rendered ({ type: "cues" })
//   audio.js onCues   hands each message on while a sound mode is on
//   danceAllowed()    below: may the fire dance at all right now?
//   dance.js          holds each cue until its sound is heard (rendered time
//                     plus the output latency), then
//   fire.dance()      moves the fire, and paintFire() shows it at once
//
// Two things can say no, and the fire is asked neither:
//
//   Reduce motion. The OS setting is the dance's off switch (user,
//   2026-11-29: no ninth button). Read live at every cue, so flipping it
//   while the page is open is obeyed at once. Stoke does not ask it.
//
//   A hidden page. A browser keeps the sound playing in a tab nobody is
//   looking at, and the worklet keeps posting cues; they are dropped rather
//   than painted into a canvas no one sees (the TV app's rule for its own
//   hidden pages, kept). A refused cue also settles a flare-up's lift
//   (DanceScheduler.hear), so the fire is not left standing tall.
//
// The TV app has two more, and neither exists here:
//
//   The purchase. There, dancing flames are part of TEX since 1.2.0 and a
//   free user's cues are dropped. This edition has no purchase: it hands the
//   POST a settled "TEX installed" and gates nothing (KILLER KARD, the
//   themes, the CRT filter and stoke are all free here), so the dance is
//   free here too (PLAN-1.2.0.md section 7: "The PWA stays ungated").
//   PROVISIONAL (1.2.0, user to decide): the demo dances for everyone, with
//   ?IDSPISPOPD or without; that switch goes on meaning "no donate card, no
//   donate nag" and nothing else.
//
//   A fire that is not stepping. The TV app stops its fire loop when the
//   window loses focus and must not dance onto a frozen frame; this page's
//   loop never stops, so there is nothing to ask.
const danceAllowed = () => !reduceMotion() && !document.hidden;

// The fire, and the CRT over it when it is on: the fire tick's own paint,
// also called the moment a dance cue changes the picture so the beat shows
// on the beat rather than up to 125 ms after it.
//
// With the CRT on, the cue's repaint has to go through crt.render() too, or
// the burst would sit unseen under the CRT canvas until the next tick. But a
// cue's repaint is not a tick of the tube: it passes `expose` false, and
// crt.render() then presents the frame without folding it into the burn-in
// accumulator, which is exposed once a fire tick and no oftener (crt.js
// render() has the figures; the exemplar's overlay has always worked this
// way). The bursts reaching the burn-in is wanted (user, 2026-11-29: a blob
// mid-hearth "makes it more noticeable"), and they do: the tick folds every
// frame an ember is alive in. The loop in init() passes nothing, which
// exposes.
function paintFire(expose) {
  if (!layout) return;
  fire.render(fireCtx, palette(), layout);
  if (crtEnabled) crt.render(expose);
}

const dancer = new DanceScheduler({
  dance: (kind, across, strength) => fire.dance(kind, across, strength),
  repaint: () => paintFire(false),
  allowed: danceAllowed,
  fallbackLatencyMs: danceLatencyFallbackMs(),
});

// --- Keyboard --------------------------------------------------------------
// Same bindings as the TV builds' desktop mirrors:
//   N — switch to PC Speaker; if already active, next song
//   K — Killer Kard fire synth
//   M — sound off
//   C — toggle CRT filter
//   P — play/pause toggle
//   F — toggle fullscreen
// Arrow keys drive 5-way navigation across the two button panels.
let navPanel = 0;  // 0 = left, 1 = right
let navIndex = 0;
// Mode the Play/Pause toggle resumes into after a pause.
let lastSoundMode = Mode.KillerKard;

function focusNav() {
  const list = navPanel === 0 ? leftButtons : rightButtons;
  navIndex = Math.max(0, Math.min(navIndex, list.length - 1));
  list[navIndex].focus();
}

function onKeyDown(e) {
  const k = e.keyCode;
  if (isBackKey(e)) {
    exitApp();
    return;
  }
  if (k === 406 || k === 78 || e.key === "n" || e.key === "N" || e.key === "ColorF3Blue") {
    if (audio.mode !== Mode.PcSpeaker) setSoundMode(Mode.PcSpeaker);
    else audio.nextSong();
    return;
  }
  if (k === 405 || e.key === "k" || e.key === "K" || e.key === "ColorF2Yellow") {
    setSoundMode(Mode.KillerKard);
    return;
  }
  if (k === 404 || e.key === "m" || e.key === "M" || e.key === "ColorF1Green") {
    setSoundMode(Mode.Off);
    return;
  }
  if (k === 403 || e.key === "c" || e.key === "C" || e.key === "ColorF0Red") {
    toggleCrt();
    return;
  }
  if (e.key === "f" || e.key === "F") {
    toggleFullscreen();
    return;
  }
  if (e.key === "p" || e.key === "P" || e.key === "MediaPlayPause") {
    if (audio.mode === Mode.Off) setSoundMode(lastSoundMode);
    else { lastSoundMode = audio.mode; setSoundMode(Mode.Off); }
    return;
  }
  if (k >= 37 && k <= 40) {                     // Left/Up/Right/Down
    const focused = document.activeElement;
    const inPanels = leftButtons.includes(focused) || rightButtons.includes(focused);
    if (inPanels) {
      // Re-derive position from the actually-focused button (pointer clicks
      // move focus without updating nav state).
      navPanel = leftButtons.includes(focused) ? 0 : 1;
      navIndex = (navPanel === 0 ? leftButtons : rightButtons).indexOf(focused);
      if (k === 38) navIndex--;                 // Up
      else if (k === 40) navIndex++;            // Down
      else navPanel = k === 37 ? 0 : 1;         // Left / Right
    }
    // First arrow press (or focus lost): land on the current nav slot.
    focusNav();
    e.preventDefault();
  }
}

// --- Idle cursor -----------------------------------------------------------
// The TV builds hide the cursor outright; on the web it hides after 3 s of
// stillness and returns on the first movement, like a video player.
function initIdleCursor() {
  let timer = null;
  const hide = () => document.body.classList.add("idle");
  const wake = () => {
    document.body.classList.remove("idle");
    clearTimeout(timer);
    timer = setTimeout(hide, 3000);
  };
  window.addEventListener("pointermove", wake);
  window.addEventListener("pointerdown", wake);
  wake();
}

// hud.position() sizes BOTH readouts off the fire font, and the donate nag
// keeps that size so the two halves of the row match. In portrait that is
// the small texture size, which is fine to read and too small to hit with a
// thumb, so the nag's box -- not its type -- grows downward to a usable
// target: height past the row, line-height left at the row so the text stays
// on the readout's baseline. The box has no background (hud.js), so the
// extra height is invisible. Runs after position(), never inside hud.js,
// which knows nothing of the donate nag.
function styleDonateNag() {
  if (!hud || !donateNagOn) return;
  hud.nag.style.height = `${Math.max(layout.ch, BTN_MIN_H)}px`;
  hud.nag.style.visibility = "visible";   // re-assert every relayout
  hud.reflowNag();   // re-check the collision guard at the new width
}

// --- Loop ------------------------------------------------------------------
function relayout() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  fireCanvas.width = W;
  fireCanvas.height = H;
  layout = computeLayout(W, H);
  // A resize or rotation can change the column count (a window wider than
  // 16:9, a phone on its side): the fire rebuilds its grid to match before
  // anything draws it. Same count, no-op.
  fire.resize(layout.cols);
  crt.resize(W, H, layout);
  positionPanels();
  if (hud) {
    hud.position(layout, W);
    styleDonateNag();
  }
  positionDemo();
  applyButtonStyle();
  fire.render(fireCtx, palette(), layout);
  if (crtEnabled) crt.render();
}

async function init() {
  try {
    await document.fonts.load(fontSpec(32));
    await document.fonts.ready;
  } catch (err) {
    console.warn("[Font] load failed, using fallback metrics:", err);
  }

  buildPanels();
  hud = createHud();
  crt.maskUnder([hud.readout, hud.nag]);
  audio.onSongState((state) => hud.songState(state));
  // Dancing flames: the engine's cues go to the scheduler, which asks
  // danceAllowed() before it keeps one.
  audio.onCues((cues, clock) => dancer.hear(cues, clock));
  applySafeArea();
  crt.setMonochrome(palette().monochrome, palette().textRGB);

  console.log("[Platform]", PLATFORM);
  registerRemoteKeys();
  keepScreenAlive((s) => console.log("[ScreenSaver]", s));

  relayout();
  window.addEventListener("resize", relayout);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("dblclick", toggleFullscreen);
  fireCanvas.addEventListener("pointerdown", onFirePointerDown);
  initIdleCursor();
  if (!noDonate()) {
    hud.nag.textContent = DONATE_NAG_TEXT;
    hud.nag.classList.add("donate");
    hud.nag.setAttribute("role", "button");
    hud.nag.setAttribute("tabindex", "0");
    hud.nag.setAttribute("aria-label", "Donate");
    hud.nag.onclick = () => openDonation();
    // Enter/Space on a focused div-with-role=button is not free the way it is
    // on a real <button>; the element is hud.js's, so the keys are added here.
    hud.nag.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDonation(); }
    };
    donateNagOn = true;
    // Visible from here on. createHud() starts it hidden and nothing else ever
    // touches its visibility, because setNag() -- the only thing that would --
    // is deliberately never called on this edition.
    hud.nag.style.visibility = "visible";
    styleDonateNag();
    driftDonateNag();
    setInterval(driftDonateNag, DONATE_DRIFT_MS);

    buildDemo();
    positionDemo();
    styleDemo(palette());
    blinkDemo();
    setInterval(blinkDemo, DEMO_BLINK_MS);
  }

  // Boot splash — run the BIOS POST, then reveal the fire. Any key or click
  // skips it; boot.js owns both listeners and the key still reaches onKeyDown
  // above. Since 1.2.0 the `click` of a pointer press that skips is taken out
  // on the way (boot.js swallowClickOfPress): the splash comes down under the
  // finger, and a tap on the tall POST's prompt would otherwise land on the
  // control block beneath it. This edition ships no payment system, so the
  // premium step is handed a settled `true` and succeeds without asking
  // anyone: the TEX row reads 80T87 DETECTED, and 1.2.0's dance row under
  // the two drivers reads WARMING UP, for every visitor. That is the truth
  // here, since the dance is free (danceAllowed, above). PROVISIONAL (1.2.0,
  // user to decide), with the rest of this edition's answer to the gates.
  //
  // The donate card is wired up when the POST is over (onDone), not before.
  // Until 1.2.0 it was wired above, beside the nag, and could come up over
  // the POST: exit intent in its first seconds, or ?donate=1. The 1.2.0
  // boot.js takes out the click of EVERY pointer press made while the POST is
  // up, wherever it lands, so a card lying over the POST lost its first
  // press: [ CLOSE ] took two (seen 2026-12-01 in headless Firefox, wide
  // with a mouse and tall with a touch), and a payment link or a
  // copy-address card stands behind the same listener. Now nothing can raise
  // the card until the fire is up. Exit intent during the POST is not heard,
  // and not spent either: the next one opens the card. ?donate=1 opens it as
  // the POST ends. DONATE HERE! calls through `openDonation`, a no-op until
  // then; the nag lies under the boot screen all that while, and any key
  // that could reach it ends the POST first.
  //
  // One task later, not inside onDone itself: unless the 30 s deadline ended
  // the POST, onDone runs within the key or press that did, and the card
  // takes the focus for [ CLOSE ] as it opens. Wired at once, the Enter that
  // ended the POST was still being handled, reached [ CLOSE ] as that key's
  // click and shut the card it had just raised (seen the same day,
  // ?donate=1). The timer lets that one event finish first.
  // PROVISIONAL (1.2.0, user to decide): the other cure is in boot.js (take
  // out only the click of a press that landed on the boot screen itself).
  // That file is the TV app's, copied and never edited here; if the app
  // takes that cure, this can go back beside the nag.
  //
  // Ahead of it, the Colorful River company splash (intro.js, the TV app's,
  // copied; 1.2.0). The POST starts when it hands off, whether it played,
  // failed or threw.
  const post = () => runBootSplash({
    entitled: Promise.resolve(true),
    holdFrom: performance.now(),
    onDone: () => {
      startThemeRotation();
      setTimeout(() => { openDonation = initDonation(palette); }, 0);
    },
  });
  try {
    runIntro({ isBackKey, swallowClickOfPress, onDone: post });
  } catch (err) {
    console.error("[Init] company splash failed:", err);
    const intro = document.getElementById("intro");
    if (intro) intro.remove();
    post();
  }

  // Cookieless visit counting (analytics.js); a no-op until a token is set.
  startAnalytics();

  // PWA: register the service worker for offline + install support.
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("sw.js").catch((err) => {
      console.warn("[SW] registration failed:", err);
    });
  }

  setInterval(() => {
    fire.step();
    paintFire();
  }, TIMER_MS);
}

init();
