// Ported 1:1 from src/Core/BurningLog.cpp — Doom-style ASCII fire on a
// cols x 32 heat grid, rendered as monospace text with the bordered "log"
// frame. cols is COLS (80) on every TV; a window wider than 16:9, or a phone
// on its side, gets more (main.js computeLayout, user decision 2026-12-09),
// and relayout() hands the count to resize().
// The simulation half of that file has since moved to src/Core/FireEngine.cpp,
// which is what stoke() and dance() here are kept in step with.

import { COLS, ROWS, TITLE, OXY_DEFAULT, FUEL_DEFAULT, PARAM_MIN, PARAM_MAX } from "./constants.js";

// Heat (0-255) -> ASCII density character, matching kHeatChar.
const HEAT_CHAR = (() => {
  const t = new Array(256);
  for (let i = 0; i < 256; i++) {
    if      (i < 20)  t[i] = " ";
    else if (i < 50)  t[i] = ".";
    else if (i < 80)  t[i] = "'";
    else if (i < 105) t[i] = ":";
    else if (i < 130) t[i] = ";";
    else if (i < 150) t[i] = "+";
    else if (i < 170) t[i] = "*";
    else if (i < 190) t[i] = "x";
    else if (i < 210) t[i] = "X";
    else if (i < 225) t[i] = "#";
    else if (i < 240) t[i] = "&";
    else if (i < 250) t[i] = "%";
    else              t[i] = "@";
  }
  return t;
})();

const randInt = (n) => Math.floor(Math.random() * n); // [0, n), mirrors QRandomGenerator::bounded

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// std::lround: halves round away from zero, where Math.round sends -0.5 to 0.
// The dance below is a port of FireEngine.cpp and rounds the way it does; the
// stoke code keeps the Math.round it has always had.
const lround = (v) => (v < 0 ? -Math.round(-v) : Math.round(v));

// What the fire can be asked to do in time with the sound; see dance(). Same
// order as FireEngine::Dance and SoundEngine::Cue in the exemplar, and as CUE
// in audio/fireside-processor.js, which is where a cue's `kind` comes from.
export const Dance = Object.freeze({ Pop: 0, Beat: 1, Bass: 2, Melody: 3, Snap: 4, Flare: 5 });

// Stoke tuning -- mirrored by kStoke* in src/Core/FireEngine.cpp.
// A click throws a shower of sparks: STOKE_SPARKS particles fly out of the
// struck cell, ride their own buoyancy, and cool as they go, each writing
// heat into the grid as it passes. Lifetimes are staggered so the shower
// thins out rather than ending all at once.
// How hard a click lands depends on where it lands: the bottom of the fire
// and the log art throw a shower that nearly fills the box, the middle row
// barely puffs, and anything above the middle row does nothing at all --
// poking at smoke should not stoke a fire.
const STOKE_SPARKS_MIN = 6;     // particles thrown at the middle row
const STOKE_SPARKS_MAX = 90;    // ditto at the hearth -- nearly fills the box
const STOKE_REACH_MIN  = 0.75;  // launch-speed scale at the middle row
const STOKE_REACH_MAX  = 1.70;  // ditto at the hearth
const STOKE_ENDURE_MIN = 0.80;  // lifetime scale at the middle row
const STOKE_ENDURE_MAX = 1.45;  // ditto at the hearth
const STOKE_LIFE_MIN   = 10;    // shortest spark lifetime, in fire ticks
const STOKE_LIFE_MAX   = 22;    // longest ditto -- ~2.75 s at kTimer, before scaling
const STOKE_SPEED_MIN  = 0.45;  // launch speed, in rows per tick
const STOKE_SPEED_MAX  = 1.30;
const STOKE_LIFT       = 0.45;  // upward bias added to every launch
const STOKE_RISE       = 0.10;  // buoyancy gained per tick (hot air climbs)
const STOKE_DRAG       = 0.94;  // velocity kept per tick
const STOKE_JITTER     = 0.25;  // random sideways nudge per tick
const STOKE_PEAK       = 255;   // spark heat at birth
const STOKE_TAIL       = 70;    // spark heat just before it dies
const STOKE_HALO       = 0.55;  // heat written to a spark's side neighbors
const STOKE_FLASH      = 1.3;   // radius, in rows, of the burst at the click
const STOKE_MAX_SPARKS = 420;   // total particles in flight, all clicks
const STOKE_LOG_ROWS   = 4;     // log art + ember rows under the grid, all hearth
const STOKE_ASPECT     = 2.2;   // cell width:height, so motion reads isotropic

// Dancing-flames tuning -- mirrored by kPop* / kDance* / kLeap* / kCrack* /
// kStreak* / kFlare* / kBurst* in src/Core/FireEngine.cpp, value for value and
// in the same order. The exemplar leads: every figure here was tuned there
// with the user watching (2026-11-25..27), so retune it there and copy it
// across -- plus web-ver/js/fire.js, the byte-identical copy of this file.
//
// A KillerKard pop's jet of sparks up out of the hearth. They ride the stoke's
// particles (and its STOKE_LIFE_*, STOKE_RISE, STOKE_DRAG, STOKE_ASPECT, heat
// and STOKE_MAX_SPARKS), with a hotter, steadier flight.
const POP_SPARKS_MIN = 2;     // sparks in the faintest pop's jet
const POP_SPARKS_MAX = 11;    // ... and the loudest snap's
const POP_SPREAD     = 0.18;  // jet half-angle, radians off vertical
const POP_REACH_MIN  = 0.90;  // launch-speed scale of the faintest pop
const POP_REACH_MAX  = 1.45;  // ... and the loudest
const POP_WIDTH      = 0.8;   // columns the launch point scatters either side
const POP_SPEED_MIN  = 0.90;  // launch speed, rows per tick -- double the stoke's
const POP_SPEED_MAX  = 1.60;  //   floor, so even a faint pop clears the flames
const POP_ENDURE_MIN = 0.65;  // lifetime scale of the faintest pop ...
const POP_ENDURE_MAX = 0.95;  // ... and the loudest
const POP_WANDER     = 0.40;  // sideways nudge vs a stoke's, so a jet stays a jet
const POP_CONTRAST   = 1.6;   // strength exponent: quiet ticks shrink, snaps keep their size

const DANCE_TIP_HEAT  = 150;  // a cell this hot is still flame (the '*' band)
const LEAP_ROWS       = 7;    // rows the flames leap at full strength
const LEAP_HEAT       = 235;  // heat at the root of a leap, fading upward
// The next two and LEAP_BEAT_SCALE are the carols' own leap, which the user
// rejected on 2026-11-25 ("I do not want a swell either"). Nothing reads them
// here and nothing reads them in the exemplar; they are kept only so this
// block stays the exemplar's line for line. Do not build on them.
const LEAP_BASS_WIDTH = 7;    // columns either side a bass leap spans
const LEAP_BEAT_WIDTH = 5;    // ditto a plain beat -- narrower read as a spike
const LEAP_SNAP_WIDTH = 3;    // a KillerKard crack: narrow on purpose -- it streaks
const CRACK_FROM      = 0.55; // pop amplitude from which a pop cracks (~14%, plus every snap: ~20%)
const STREAK_FROM     = 0.75; // ... and from which the crack streaks (~3%, plus every snap: ~9%).
                              //   Streaking ~30% and then ~14% of pops both read as too busy
const CRACK_FLOOR     = 0.35; // crack size of the quietest pop that cracks; a snap is 1
const FLARE_FUEL      = 16.0; // fuel a full flare-up adds to the flames while it lasts
const LEAP_BEAT_SCALE = 0.5;  // a plain beat leaps half as high

// The carols' burst: the shower appears in full on the beat, as if it had
// already been thrown -- embers spread in a fan above the flame tips -- then
// drifts outward, floats, cools and winks out. Drawn over the fire, never
// diffused, so no ember leaves a trail.
const BURST_BEAT_MIN     = 6;     // embers in the faintest beat's burst
const BURST_BEAT_MAX     = 18;    // ... and the strongest
const BURST_BASS_MIN     = 14;    // ditto a bass beat
const BURST_BASS_MAX     = 40;
const BURST_BEAT_RADIUS  = 5.0;   // rows the fan reaches above the tips at full strength
const BURST_BASS_RADIUS  = 9.0;
const BURST_RADIUS_MIN   = 0.55;  // radius scale of the faintest burst
const BURST_BEAT_SPREAD  = 0.75;  // fan half-angle, radians off vertical
const BURST_BASS_SPREAD  = 1.15;
const BURST_TUNE_MIN     = 4;     // embers in the faintest melody note's burst
const BURST_TUNE_MAX     = 12;    // ... and the strongest
const BURST_TUNE_RADIUS  = 4.0;   // rows it reaches above the tips at full strength
const BURST_TUNE_SPREAD  = 0.55;  // fan half-angle -- narrower than a beat's
const BURST_CRACK_MIN    = 4;     // embers in the faintest crack's burst (KillerKard)
const BURST_CRACK_MAX    = 14;    // ... and a full snap's
const BURST_CRACK_RADIUS = 5.0;   // rows it reaches at full strength
const BURST_CRACK_SPREAD = 1.00;  // fan half-angle
const BURST_DRIFT        = 0.25;  // rows per tick each ember keeps moving outward
const BURST_DRAG         = 0.80;  // velocity kept per tick
const BURST_FLOAT        = 0.04;  // rise gained per tick
const BURST_LIFE_MIN     = 4;     // ticks an ember lasts (~0.5 s at TIMER_MS)
const BURST_LIFE_MAX     = 9;     // (~1.1 s)
const BURST_PEAK         = 250;   // ember heat at the burst
const BURST_TAIL         = 60;    // heat just before it winks out
const BURST_CONTRAST     = 1.6;   // strength exponent: faint beats shrink, accents keep their size
const BURST_MAX_MOTES    = 240;   // embers alive at once, all bursts

// Log art: one split log stacked on two, bark ≡ with (@ @) end grain, over a
// glowing ember bed. Both rows are exactly cols-1 characters, built for the
// grid's width: at COLS they are the strings the box has always drawn (19
// columns in, a 37-bar top log; two in, bottom logs of 33 and 32 bars). A
// wider grid keeps the shape: the bottom pair still fills the row less two
// columns each side (one gap between them, the odd bar to the left), and the
// top log keeps its 37/80 share of the width, centered over them. Mirrors
// the exemplar's BurningLog constructor (src/Core/BurningLog.cpp).
function logArt(cols) {
  const log = (bars) => "(@" + "≡".repeat(bars) + "@)";
  const topBars = Math.floor(37 * cols / COLS);
  const top = " ".repeat(Math.floor((cols - 1 - (topBars + 4)) / 2)) + log(topBars);
  const bottomBars = cols - 15;   // the row less 2 lead, two logs' 4 ends each, 1 gap
  const bottom = "  " + log(Math.ceil(bottomBars / 2)) + " " + log(Math.floor(bottomBars / 2));
  return { top: top.padEnd(cols - 1), bottom: bottom.padEnd(cols - 1) };
}

export class Fire {
  constructor() {
    this.cols = COLS;
    this.rows = ROWS;
    this.oxygen = OXY_DEFAULT;
    this.fuel = FUEL_DEFAULT;
    this.heat = new Uint8Array(this.cols * this.rows);
    // Seed the bottom row to max so the fire starts immediately.
    for (let x = 0; x < this.cols; x++) this.heat[(this.rows - 1) * this.cols + x] = 255;
    this.embers = this.buildEmbers();
    this.sparks = [];    // live stoke particles; see stoke()
    // Dancing flames; see dance(). The motes are the embers of the bursts,
    // and glow is those embers plotted: drawn over the fire, never diffused.
    this.motes = [];     // live burst embers
    this.lift = 0;       // KillerKard flare lift, 0..1, set by Dance.Flare
    this.glow = new Uint8Array(this.cols * this.rows);
    this.logs = logArt(this.cols);
  }

  // A new grid width: a resize or a rotation took the layout across a column
  // boundary (main.js relayout). The fire is kept, not restarted: the columns
  // the two widths share are copied across centered, and the new ones start
  // cold (the next step() seeds their bottom row like any other). Sparks and
  // burst embers move with the columns under them; whatever lands off the
  // grid dies on its next step. The ember bed is rolled again for the new
  // width, and the log art and hearth ledge follow it.
  resize(cols) {
    if (cols === this.cols) return;
    const { rows } = this;
    const old   = this.cols;
    const shift = Math.floor((cols - old) / 2);   // new column = old column + shift
    const heat  = new Uint8Array(cols * rows);
    const from  = Math.max(0, shift);
    const to    = Math.min(cols, old + shift);
    for (let y = 0; y < rows; y++) {
      for (let x = from; x < to; x++) heat[y * cols + x] = this.heat[y * old + x - shift];
    }
    this.cols = cols;
    this.heat = heat;
    this.glow = new Uint8Array(cols * rows);
    for (let i = 0; i < this.sparks.length; i++) this.sparks[i].x += shift;
    for (let i = 0; i < this.motes.length; i++) this.motes[i].x += shift;
    this.plotMotes();
    this.embers = this.buildEmbers();
    this.logs = logArt(cols);
  }

  // A cell's heat as drawn: the fire, or a burst ember over it if hotter.
  // Everything that draws the grid reads the heat through here (render()
  // below is the only reader in the app; the CRT samples the painted canvas,
  // so the embers reach its burn-in with the rest of the frame, as decided
  // 2026-11-29). Mirrors FireEngine::heatAt().
  heatAt(row, col) {
    const i = row * this.cols + col;
    return this.heat[i] > this.glow[i] ? this.heat[i] : this.glow[i];
  }

  // Ember bed under the logs: denser toward the middle; mostly ░/▒ coals in
  // the deep-red band of the heat ramp, with a few hotter ∙/· sparks. Heat
  // values index the palette's stepped color table at render time, so every
  // theme gets embers in its own ramp colors.
  buildEmbers() {
    const w = this.cols - 1;
    const embers = new Array(w).fill(null);
    for (let x = 0; x < w; x++) {
      const mid = 1 - Math.abs(x - (w - 1) / 2) / ((w - 1) / 2);
      if (Math.random() < 0.85 * (0.25 + 0.75 * mid)) embers[x] = this.rollEmber();
    }
    return embers;
  }

  rollEmber() {
    const r = Math.random();
    if (r < 0.85) return { glyph: r < 0.55 ? "░" : "▒", heat: 85 + randInt(50) };
    return { glyph: r < 0.95 ? "∙" : "·", heat: 145 + randInt(20) };
  }

  incrementOxygen() { this.oxygen = Math.min(this.oxygen + 1, PARAM_MAX); }
  decrementOxygen() { this.oxygen = Math.max(this.oxygen - 1, PARAM_MIN); }
  incrementFuel()   { this.fuel   = Math.min(this.fuel + 1, PARAM_MAX); }
  decrementFuel()   { this.fuel   = Math.max(this.fuel - 1, PARAM_MIN); }

  // Whether stoke(col, row) would do anything at all: the cell is in the
  // grid, or on the log art and ember bed under it, and at or below the
  // middle row. Read-only, and it is the test stoke() itself applies, so a
  // caller that has to decide something BEFORE stoking can never disagree
  // with the fire about what was in range. The caller is the premium gate
  // (PLAN-1.2.0.md section 7; main.js onFirePointerDown): a free user's stoke
  // opens the purchase window, but a press up in the smoke must go on doing
  // nothing. Mirrors FireEngine::inStokeRange() in src/Core/FireEngine.cpp.
  inStokeRange(col, row) {
    // Column cols-1 is never drawn, so it is excluded here too. Clicks on the
    // log art and ember bed below the grid count as the hearth, which is why
    // the row bound runs past rows-1: the caller hands over whatever cell the
    // pointer hit and the reach test lives here.
    if (col < 0 || col > this.cols - 2) return false;
    if (row < 0 || row > this.rows - 1 + STOKE_LOG_ROWS) return false;

    return this.strengthAt(row) >= 0;        // above the middle row: no effect
  }

  // Stoke the fire (PLAN-1.1.0.md feature 1): a click bursts the struck cell
  // and throws a shower of sparks out of it. Only the particles are stored --
  // each step() moves them, writes their heat into the grid and cools them,
  // and the ordinary diffusion pass carries what they leave behind upward, so
  // the shower drifts and smears into the flames instead of sitting still.
  // Heat is only ever raised, so a spark can't dim a cell that's already
  // hotter. Column cols-1 is excluded because render() never draws it.
  //
  // The shower scales with how close to the fuel the click landed (see
  // strengthAt): the hearth erupts, the middle row barely puffs, and above the
  // middle row nothing happens.
  // Keep in step with FireEngine::stoke() in src/Core/FireEngine.cpp.
  stoke(col, row) {
    if (!this.inStokeRange(col, row)) return;

    const { rows } = this;
    const t = this.strengthAt(row);

    // A click on the wood is a click on the bottom of the fire.
    const originRow = Math.min(row, rows - 1);

    const count  = Math.round(STOKE_SPARKS_MIN + t * (STOKE_SPARKS_MAX - STOKE_SPARKS_MIN));
    const reach  = STOKE_REACH_MIN  + t * (STOKE_REACH_MAX  - STOKE_REACH_MIN);
    const endure = STOKE_ENDURE_MIN + t * (STOKE_ENDURE_MAX - STOKE_ENDURE_MIN);

    this.flash(col, originRow, reach);

    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (STOKE_SPEED_MIN + Math.random() * (STOKE_SPEED_MAX - STOKE_SPEED_MIN)) * reach;
      const life = STOKE_LIFE_MIN + randInt(STOKE_LIFE_MAX - STOKE_LIFE_MIN + 1);
      this.launch({
        x: col,
        y: originRow,
        // Columns are about half as wide as rows are tall, so the horizontal
        // component is stretched to keep the spray circular on screen.
        vx: Math.cos(ang) * spd * STOKE_ASPECT,
        vy: Math.sin(ang) * spd - STOKE_LIFT,
        age: 0,
        life: Math.max(2, Math.round(life * endure)),
        // KillerKard pop sparks only (see jet()); a stoke leaves both at
        // these defaults, so it behaves exactly as it always has.
        wander: 1,        // scale on the per-tick sideways nudge
        lasting: false,   // stay near full heat until late in life
      });
    }
  }

  // Append one spark. Oldest sparks lose their slots, so a burst of clicks
  // (or a loud passage) can't grow the list without bound.
  launch(s) {
    if (this.sparks.length >= STOKE_MAX_SPARKS) this.sparks.shift();
    this.sparks.push(s);
  }

  // Dancing flames (PLAN-1.2.0.md section 1) -- the fire moving in time with
  // the audio. This is the fire's half of the dance; the synth that is
  // playing decides when and where (the worklet's cueSparks(), delivered by
  // dance.js at the moment each sound is heard). `across` is 0 at the left
  // edge of the grid and 1 at the right, `strength` 0..1 scales how much, and
  // each kind moves the fire its own way:
  //
  //   Pop    (KillerKard) a narrow jet of sparks up out of the hearth --
  //          random pops hide any lag, and the sparks are the crackle made
  //          visible.
  //   Beat   (carols) a burst of embers that appears in full above the flame
  //          tips, already spread in a fan, then drifts and winks out.
  //   Bass   (carols) a bigger, wider burst.
  //   Melody (carols) a smaller, narrower burst on each note of the tune,
  //          placed by its pitch, so the showers walk with the melody.
  //   Snap   (KillerKard) a loud crack. Every Pop at CRACK_FROM or louder
  //          cracks too, sized by how loud: the pop's jet and a burst of
  //          embers. The loudest (STREAK_FROM) and every snap also streak --
  //          a leap, which the diffusion pass drags up (rejected on the
  //          carols, chosen here) -- and their burst sprays from the top of
  //          the streak.
  //   Flare  (KillerKard) a flare-up: the whole fire gets up to FLARE_FUEL
  //          more fuel, following the flare's own surge and fade. `strength`
  //          is the lift until the next Flare says otherwise (0 = settled).
  //
  // The carols get no flying sparks (user, 2026-11-25). A spark from the
  // bottom row is invisible inside fire that is already that hot and only
  // shows once it clears the tips, several frames after the beat; launching
  // from the tips put it on the beat but read as bottle rockets; fast hot
  // sparks in a narrow jet drew long vertical streaks, and so did the flames'
  // own swell (a leap of heat written into the grid, which the diffusion pass
  // carries straight up). So a beat is a burst of embers drawn over the fire,
  // never into it. Do not bring any of the four back.
  //
  // Returns true when the cue changed what is on screen right now (a burst
  // was plotted, a streak written), so the caller repaints at once and the
  // beat shows on the beat rather than on the next fire tick. A jet alone and
  // a Flare return false: neither shows before the next tick moves the fire,
  // and a page repaint here is a whole canvas pass, not Qt's coalesced
  // update(). That return value is the one thing FireEngine::dance() lacks;
  // everything else is kept in step with it.
  dance(kind, across, strength) {
    const t      = clamp(strength, 0, 1);
    const center = clamp(across, 0, 1) * (this.cols - 2);

    switch (kind) {
      case Dance.Pop:
      case Dance.Snap: {
        // Every pop throws its jet. A loud one -- not only the synth's rare
        // snaps -- also cracks: you hear it, so you see it, the moment it
        // sounds (the jet only shows once it clears the flames).
        this.jet(center, t);
        const snap = kind === Dance.Snap;
        if (!snap && t < CRACK_FROM) return false;
        this.crack(center,
                   CRACK_FLOOR + (1 - CRACK_FLOOR) * clamp((t - CRACK_FROM) / (1 - CRACK_FROM), 0, 1),
                   snap || t >= STREAK_FROM);
        return true;
      }
      case Dance.Flare:
        this.lift = t;
        return false;
      case Dance.Beat:
      case Dance.Bass:
      case Dance.Melody:
        this.burst(kind, center, t, 0);
        return true;
      default:
        return false;
    }
  }

  // A pop's jet of sparks up out of the hearth.
  jet(center, t) {
    const { cols, rows } = this;
    const count  = lround(POP_SPARKS_MIN + Math.pow(t, POP_CONTRAST) * (POP_SPARKS_MAX - POP_SPARKS_MIN));
    const reach  = POP_REACH_MIN  + t * (POP_REACH_MAX  - POP_REACH_MIN);
    const endure = POP_ENDURE_MIN + t * (POP_ENDURE_MAX - POP_ENDURE_MIN);

    for (let i = 0; i < count; i++) {
      const ang  = -Math.PI / 2 + (Math.random() * 2 - 1) * POP_SPREAD;
      const spd  = (POP_SPEED_MIN + Math.random() * (POP_SPEED_MAX - POP_SPEED_MIN)) * reach;
      const life = STOKE_LIFE_MIN + randInt(STOKE_LIFE_MAX - STOKE_LIFE_MIN + 1);
      this.launch({
        x: clamp(center + (Math.random() * 2 - 1) * POP_WIDTH, 0, cols - 2),
        y: rows - 1,               // out of the hearth
        vx: Math.cos(ang) * spd * STOKE_ASPECT,
        vy: Math.sin(ang) * spd,
        age: 0,
        life: Math.max(2, lround(life * endure)),
        wander: POP_WANDER,
        lasting: true,
      });
    }
  }

  // The topmost still-burning row around a column (the bottom row when
  // nothing is). Three columns are read and the highest kept, so one cold gap
  // in a flame doesn't sink the tip. It reads the fire alone, never the glow:
  // a burst must not stand on the embers of the one before it.
  flameTip(col) {
    const { cols, rows, heat } = this;
    let tip = rows - 1;
    for (let c = Math.max(0, col - 1); c <= Math.min(cols - 2, col + 1); c++) {
      for (let y = 0; y < tip; y++) {
        if (heat[y * cols + c] >= DANCE_TIP_HEAT) {
          tip = y;
          break;
        }
      }
    }
    return tip;
  }

  // A loud KillerKard pop, seen as it is heard: a burst of embers, and with
  // `streak` a streak of flame shooting up from the tips under it (a leap,
  // which the diffusion pass drags up), the burst spraying from its top.
  // `size` 0..1.
  crack(center, size, streak) {
    if (streak) this.leap(center, size, LEAP_SNAP_WIDTH);
    this.burst(Dance.Snap, center, size, streak ? LEAP_ROWS * size : 0);
  }

  // A burst of embers, in full: placed where a shower thrown from the flame
  // tips at `center` (raised by `raise` rows) would already be, spread
  // through a fan above them (more toward the rim than the middle), each
  // still drifting outward. Plotted at once so the beat shows on the beat.
  // `kind` is Beat, Bass or Melody, or Snap for a crack's.
  burst(kind, center, strength, raise) {
    const { cols } = this;
    const bass   = kind === Dance.Bass;
    const tune   = kind === Dance.Melody;
    const crack  = kind === Dance.Snap;
    const lo     = bass ? BURST_BASS_MIN    : tune ? BURST_TUNE_MIN    : crack ? BURST_CRACK_MIN    : BURST_BEAT_MIN;
    const hi     = bass ? BURST_BASS_MAX    : tune ? BURST_TUNE_MAX    : crack ? BURST_CRACK_MAX    : BURST_BEAT_MAX;
    const spread = bass ? BURST_BASS_SPREAD : tune ? BURST_TUNE_SPREAD : crack ? BURST_CRACK_SPREAD : BURST_BEAT_SPREAD;
    const radius = (bass ? BURST_BASS_RADIUS : tune ? BURST_TUNE_RADIUS : crack ? BURST_CRACK_RADIUS : BURST_BEAT_RADIUS)
                 * (BURST_RADIUS_MIN + (1 - BURST_RADIUS_MIN) * strength);
    const count  = lround(lo + Math.pow(strength, BURST_CONTRAST) * (hi - lo));
    const tip    = this.flameTip(lround(center)) - raise;

    for (let i = 0; i < count; i++) {
      const ang = (Math.random() * 2 - 1) * spread;          // 0 = straight up
      const r   = radius * (0.35 + 0.65 * Math.sqrt(Math.random()));

      const m = {
        x: center + Math.sin(ang) * r * STOKE_ASPECT,
        y: tip - Math.cos(ang) * r,
        vx: Math.sin(ang) * BURST_DRIFT * STOKE_ASPECT,
        vy: -Math.cos(ang) * BURST_DRIFT,
        age: 0,
        life: BURST_LIFE_MIN + randInt(BURST_LIFE_MAX - BURST_LIFE_MIN + 1),
        peak: lround(BURST_PEAK * (0.80 + 0.20 * Math.random())),   // heat at the burst, fading to BURST_TAIL
      };
      if (m.y < 0 || m.x < 0 || m.x > cols - 2) continue;

      if (this.motes.length >= BURST_MAX_MOTES) this.motes.shift();
      this.motes.push(m);
    }
    this.plotMotes();
  }

  // Drift, drag, a little float, age; then re-plot. No random draws, so a
  // fire with no cue arriving steps exactly as it did before the dance.
  stepMotes() {
    const edge = this.cols - 1.5;
    let kept = 0;
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      m.x  += m.vx;
      m.y  += m.vy;
      m.vx *= BURST_DRAG;
      m.vy  = m.vy * BURST_DRAG - BURST_FLOAT;
      m.age++;
      if (m.age >= m.life || m.y < -0.5 || m.x < -0.5 || m.x > edge) continue;
      this.motes[kept++] = m;
    }
    this.motes.length = kept;
    this.plotMotes();
  }

  // One cell per ember, fading over its life (slowly at first, so it reads as
  // a lit ember rather than a dimming dot), into the glow grid -- never into
  // the heat grid, where the diffusion pass would carry it straight up into a
  // trail a dozen rows tall. That is the fix for the streaks the carols'
  // first cuts drew.
  plotMotes() {
    const { cols, rows, glow } = this;
    glow.fill(0);
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      const x = lround(m.x);
      const y = lround(m.y);
      if (x < 0 || x > cols - 2 || y < 0 || y > rows - 1) continue;
      const f     = m.age / m.life;
      const value = Math.max(BURST_TAIL, lround(m.peak * (1 - f * f)));
      const c = y * cols + x;
      if (glow[c] < value) glow[c] = value;
    }
  }

  // The flames jump: above each column's tip, write a tongue of heat that is
  // tallest at `center` and tapers to nothing halfWidth columns out. Heat is
  // only raised. The ordinary diffusion pass then carries it up and cools it,
  // so the leap licks upward and dies on its own -- into a streak, which is
  // why only a KillerKard crack calls this (see dance()).
  leap(center, strength, halfWidth) {
    const { cols, heat } = this;
    const mid = lround(center);
    for (let dx = -halfWidth; dx <= halfWidth; dx++) {
      const c = mid + dx;
      if (c < 0 || c > cols - 2) continue;

      // A rounded (raised-cosine) swell, not a linear peak: a peak drew a
      // one-column spike that read as a streak.
      const fall  = 0.5 + 0.5 * Math.cos(Math.PI * dx / (halfWidth + 1));
      const reach = lround(LEAP_ROWS * strength * fall);
      const tip   = this.flameTip(c);
      for (let k = 0; k < reach; k++) {
        const y = tip - 1 - k;
        if (y < 0) break;
        const value = lround(LEAP_HEAT * (1 - 0.45 * k / reach) * (0.7 + 0.3 * fall));
        const i = y * cols + c;
        if (heat[i] < value) heat[i] = value;
      }
    }
  }

  // Proximity to the fuel, as 0 at the middle row of the fire box rising to 1
  // at the hearth (the bottom grid row and the log art under it). Returns -1
  // for anything above the middle row, where a click does nothing: the fire is
  // stoked from below, and up there it's just smoke.
  strengthAt(row) {
    const mid = Math.floor(this.rows / 2);
    if (row < mid) return -1;
    const bottom = this.rows - 1;
    if (row >= bottom) return 1;
    return (row - mid) / (bottom - mid);
  }

  // The burst at the click itself: a small hot core so the click reads as
  // instant, before the first sparks have travelled anywhere.
  flash(col, row, reach) {
    const { cols, rows, heat } = this;
    const radius = STOKE_FLASH * reach;
    const xSpan = Math.ceil(radius * STOKE_ASPECT);
    const ySpan = Math.ceil(radius);
    for (let dy = -ySpan; dy <= ySpan; dy++) {
      const y = row + dy;
      if (y < 0 || y > rows - 1) continue;
      for (let dx = -xSpan; dx <= xSpan; dx++) {
        const x = col + dx;
        if (x < 0 || x > cols - 2) continue;
        const ax = dx / STOKE_ASPECT;
        const d = Math.sqrt(ax * ax + dy * dy);
        if (d > radius) continue;
        const value = Math.round(STOKE_PEAK * (1 - 0.45 * (d / radius)));
        const i = y * cols + x;
        if (heat[i] < value) heat[i] = value;
      }
    }
  }

  // Write one spark into the grid: a hot cell with a cooler smear either side,
  // which is what gives a lone particle enough width to read as an ember.
  paintSpark(s) {
    const { cols, rows, heat } = this;
    const x = Math.round(s.x);
    const y = Math.round(s.y);
    if (y < 0 || y > rows - 1) return;
    // A stoke spark cools linearly. A pop's spark holds its heat and fades
    // only near the end, so it is still bright when it clears the flame tips
    // -- below them it is lost in fire that is already that hot.
    const f = s.age / s.life;
    const cooled = s.lasting ? 1 - f * f * f : 1 - f;
    const value = Math.max(STOKE_TAIL, Math.round(STOKE_PEAK * cooled));
    const halo = Math.round(value * STOKE_HALO);
    for (let dx = -1; dx <= 1; dx++) {
      const cx = x + dx;
      if (cx < 0 || cx > cols - 2) continue;
      const v = dx === 0 ? value : halo;
      const i = y * cols + cx;
      if (heat[i] < v) heat[i] = v;
    }
  }

  // Advance every spark one tick: buoyancy, drag, a sideways nudge, then paint.
  // Sparks that outlive their life or leave the grid are dropped.
  stepSparks() {
    const { cols, rows } = this;
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.vy -= STOKE_RISE;                                    // hot air climbs
      s.vx = s.vx * STOKE_DRAG + (Math.random() - 0.5) * STOKE_JITTER * STOKE_ASPECT * s.wander;
      s.vy *= STOKE_DRAG;
      s.x += s.vx;
      s.y += s.vy;
      s.age++;
      if (s.age >= s.life || s.y < -1 || s.y > rows || s.x < -1 || s.x > cols) {
        this.sparks.splice(i, 1);
        continue;
      }
      this.paintSpark(s);
    }
  }

  // One fire frame: re-seed the bottom row, propagate upward with drift +
  // cooling, then the sparks, the burst embers and the ember bed, in
  // FireEngine::tick()'s order.
  step() {
    const { cols, rows, heat } = this;

    for (let x = 0; x < cols; x++) {
      const decay = randInt(256 - this.oxygen);
      heat[(rows - 1) * cols + x] = Math.max(0, 255 - decay);
    }

    // A KillerKard flare-up's lift is extra fuel while it lasts: less drift
    // and cooling, so the whole fire stands taller, then settles. With no
    // flare the lift is 0 and this is this.fuel itself.
    const fuel = Math.min(255, this.fuel + lround(this.lift * FLARE_FUEL));

    for (let y = 0; y < rows - 1; y++) {
      for (let x = 0; x < cols; x++) {
        const drift = randInt(256 - fuel);
        const srcX = (((x - drift + 1) % cols) + cols) % cols;
        const below = heat[(y + 1) * cols + srcX];
        heat[y * cols + x] = Math.max(0, below - drift);
      }
    }

    this.stepSparks();
    this.stepMotes();

    // Ember flicker — a few coals wander in heat each frame; occasionally a
    // glyph re-rolls so the bed shimmers without changing its silhouette.
    for (let i = 0; i < 8; i++) {
      const e = this.embers[randInt(this.embers.length)];
      if (!e) continue;
      const spark = e.glyph === "∙" || e.glyph === "·";
      e.heat = clamp(e.heat + randInt(17) - 8, spark ? 145 : 85, spark ? 165 : 135);
      if (randInt(100) < 3) {
        e.glyph = spark ? (e.glyph === "∙" ? "·" : "∙")
                        : (e.glyph === "░" ? "▒" : "░");
      }
    }
  }

  // Render border + fire + log art + title. `L` is the layout from main.js.
  render(ctx, palette, L) {
    const { cw, ch, ascent, borderX, borderY, fireX, fireY,
            rightBorderX, bottomBorderY, innerW, innerRows } = L;
    const { cols, rows } = this;
    const text = palette.text;

    // Background
    ctx.fillStyle = palette.background;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    ctx.font = L.font;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    // --- Top border (CP437 double-line frame) ---
    ctx.fillStyle = text;
    ctx.fillText("╔", borderX, borderY + ascent);
    for (let i = 1; i <= innerW; i++) ctx.fillText("═", borderX + i * cw, borderY + ascent);
    ctx.fillText("╗", rightBorderX, borderY + ascent);

    // --- Side borders ---
    for (let row = 0; row < innerRows; row++) {
      const y = fireY + row * ch + ascent;
      ctx.fillText("║", borderX, y);
      ctx.fillText("║", rightBorderX, y);
    }

    // --- Bottom border, with the title set into the frame as a plaque ---
    const plaque = "╡ " + TITLE + " ╞";
    const side = Math.floor((innerW - plaque.length) / 2);
    const bottom = "═".repeat(side) + plaque + "═".repeat(innerW - side - plaque.length);
    ctx.fillText("╚", borderX, bottomBorderY + ascent);
    for (let i = 0; i < innerW; i++) ctx.fillText(bottom[i], borderX + (i + 1) * cw, bottomBorderY + ascent);
    ctx.fillText("╝", rightBorderX, bottomBorderY + ascent);

    // --- Fire grid (char-by-char, integer positions; matches cols-1 native bound) ---
    // heatAt(), not the heat grid: a burst's embers are drawn over the fire.
    const table = palette.table;
    let lastColor = null;
    for (let y = 0; y < rows; y++) {
      const baseY = fireY + y * ch + ascent;
      for (let x = 0; x < cols - 1; x++) {
        const h = this.heatAt(y, x);
        const glyph = HEAT_CHAR[h];
        if (glyph === " ") continue;
        const color = table[h];
        if (color !== lastColor) { ctx.fillStyle = color; lastColor = color; }
        ctx.fillText(glyph, fireX + x * cw, baseY);
      }
    }

    // --- Log art: wood-colored split logs over glowing embers ---
    const logY = fireY + rows * ch;
    const drawLog = (row, str) => {
      const y = logY + row * ch + ascent;
      for (let i = 0; i < str.length; i++) {
        if (str[i] !== " ") ctx.fillText(str[i], fireX + i * cw, y);
      }
    };
    ctx.fillStyle = palette.wood;
    drawLog(0, this.logs.top);
    drawLog(1, this.logs.bottom);

    const emberY = logY + 2 * ch + ascent;
    lastColor = null;
    for (let x = 0; x < this.embers.length; x++) {
      const e = this.embers[x];
      if (!e) continue;
      const color = table[e.heat];
      if (color !== lastColor) { ctx.fillStyle = color; lastColor = color; }
      ctx.fillText(e.glyph, fireX + x * cw, emberY);
    }

    // Hearth base — a solid masonry ledge the coals rest on, in the frame
    // color so it reads as part of the fireplace surround. cols-1 glyphs,
    // the ember bed's width.
    ctx.fillStyle = text;
    drawLog(3, "▀".repeat(this.embers.length));
  }
}
