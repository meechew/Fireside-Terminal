// Dancing flames, the page's half of the timing (PLAN-1.2.0.md section 1).
//
// The worklet says what the fire should dance to and when its sample is
// RENDERED ({ type: "cues" } in audio/fireside-processor.js). A rendered
// sample is not heard yet: it still has the engine's output buffer and the
// device ahead of it. This module holds each cue until the moment its sound
// reaches the speaker, then moves the fire and repaints at once. It is the
// port of BurningLog::hearSound() / clearSound() in the Qt exemplar, and it is
// its own module, with the clock, the timers and the fire all handed in, so it
// can be run offline under node on a fake clock.
//
// Sync is the whole point on the carols (user, 2026-11-25: "does not feel like
// it is in sync with the music"; KillerKard's random pops hide any error, a
// steady beat hides none). The exemplar needed three things to get "on
// rhythm", and all three are here:
//   1. the output latency is added to every cue (heardAtMs below);
//   2. each cue waits for its own moment, not for the next 125 ms fire tick,
//      which lands a beat up to a frame late and by a different amount each
//      time;
//   3. the fire is repainted the moment the cue fires.
//
// Nothing here knows about premium or reduce motion: the page says whether
// the fire may dance right now through `allowed` (main.js danceAllowed).
//
// Samsung has no worklet. Its FileAudioEngine (audio-files.js) reads the cues
// from the dance track beside each MP3 and calls hear() with them the same
// way: there t is seconds into the file and `clock` is { currentTime: where
// the file is now }, with no latency of its own, so heardAtMs adds the
// platform's constant alone. When a file's sound is cut it calls clear().
//
// No optional chaining or other post-2018 syntax: this module also loads
// unbundled on Tizen 5.5 / Chromium M69, and LG's bundle is lowered to
// Chrome 68.

import { Dance } from "./fire.js";

// How far the engine's own output timestamp may disagree with the plain
// clock reading before it is not believed (see heardAtMs). The two differ by
// the age of the stamp and by one device callback of rendered audio, both a
// few tens of ms; a stamp further out than this is stale or on another clock.
export const DANCE_STAMP_TRUST_MS = 100;

// A timer may come back a hair before the moment it was set for. A cue that
// close is fired now rather than put back on a second timer, which would cost
// more than the hair. It is also what lets a melody note and the beat on the
// same sixteenth share one repaint.
const DANCE_EARLY_MS = 1;

const positive = (v) => typeof v === "number" && isFinite(v) && v > 0;

// The time between a sample being rendered and being heard, in seconds
// (PLAN-1.2.0.md "Output latency", user 2026-11-29): what the engine reports
// where it reports anything, and otherwise its processing latency plus a
// constant the platform supplies (platform.js danceLatencyFallbackMs), which
// stands for everything the engine cannot see. AudioContext.outputLatency is
// a late addition (Chromium 102), so the older LG engines take the constant.
// `clock` is the AudioContext, or anything shaped like one.
export function outputLatencySec(clock, fallbackMs) {
  if (positive(clock.outputLatency)) return clock.outputLatency;
  return (positive(clock.baseLatency) ? clock.baseLatency : 0) + fallbackMs / 1000;
}

// When the sample rendered at AudioContext time `t` is heard, on the page
// clock (`nowMs` is that clock's reading now): t plus the output latency,
// moved from the context's clock to the page's.
//
// The plain conversion reads currentTime now. That is sound but coarse: the
// audio thread renders a whole device callback in one go, so currentTime
// stands still between callbacks and a page that reads it late is off by up
// to one callback. getOutputTimestamp() does better where it can be used: it
// pairs a context time with the page-clock time at which THAT sample is at
// the output device, taken on the audio thread, so nothing depends on when
// the page got round to asking. Per the Web Audio spec the pair already
// includes the output latency, the very figure outputLatency reports, so it
// is used only on engines that report one (on an older engine there is no
// telling how much of the latency its stamp holds, so the platform constant
// could not be measured against it), and it stands in for "currentTime plus
// outputLatency" rather than being added to it. It is believed only while it
// agrees with the plain reading to within DANCE_STAMP_TRUST_MS. `useStamp` is
// false when the page clock is not performance.now(), which is the clock the
// stamp speaks.
export function heardAtMs(clock, t, nowMs, fallbackMs, useStamp) {
  const plain = nowMs + (t - clock.currentTime + outputLatencySec(clock, fallbackMs)) * 1000;
  if (!useStamp || !positive(clock.outputLatency) ||
      typeof clock.getOutputTimestamp !== "function") return plain;

  let stamp = null;
  try { stamp = clock.getOutputTimestamp(); } catch (err) { /* the plain reading will do */ }
  // A context that has not started yet answers with zeros.
  if (!stamp || !positive(stamp.contextTime) || !positive(stamp.performanceTime)) return plain;

  const stamped = stamp.performanceTime + (t - stamp.contextTime) * 1000;
  return Math.abs(stamped - plain) <= DANCE_STAMP_TRUST_MS ? stamped : plain;
}

export class DanceScheduler {
  // opts:
  //   dance(kind, across, strength)  moves the fire (Fire.dance); returns true
  //                                  when the picture changed and wants a
  //                                  repaint now
  //   repaint()                      paints the fire, and the CRT over it
  //   allowed()                      may the fire dance right now? Asked when
  //                                  cues arrive and again when they fire, so
  //                                  a purchase or the OS reduce-motion switch
  //                                  takes effect on the very next cue
  //   fallbackLatencyMs              the platform's constant; see
  //                                  outputLatencySec
  //   now, setTimer, clearTimer      the page clock and its timers, for the
  //                                  offline harness; the page passes none
  constructor(opts) {
    this.danceCb    = opts.dance;
    this.repaintCb  = opts.repaint;
    this.allowed    = opts.allowed || (() => true);
    this.fallbackMs = opts.fallbackLatencyMs || 0;

    const perf = typeof performance !== "undefined" && performance &&
                 typeof performance.now === "function";
    this.now = opts.now || (perf ? () => performance.now() : () => Date.now());
    // The engine's output timestamp is on performance.now()'s clock. A clock
    // handed in is taken to be that one unless the caller says otherwise.
    this.useStamp   = opts.now ? opts.stamps !== false : perf;
    this.setTimer   = opts.setTimer   || ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer || ((id) => clearTimeout(id));

    this.queue      = [];          // cues waiting for their moment, soonest first
    this.timer      = null;        // the one timer, set for the head of the queue
    this.lastDue    = -Infinity;
    // Bumped by clear(), as BurningLog::m_soundGeneration is: a timer that
    // was already on its way when the sound stopped finds a newer number and
    // does nothing.
    this.generation = 0;
  }

  // How many cues are waiting. For the harness and the console.
  get waiting() { return this.queue.length; }

  // One "cues" message from the worklet: cues = [{ t, kind, across,
  // strength, f }, ...] in the order they sound, t in seconds on `clock`'s
  // timeline with no latency added. Each is put down for the moment it is
  // heard. A cue never goes ahead of one that arrived before it, so a
  // flare-up's closing "level 0" cannot be overtaken by the level before it.
  hear(cues, clock) {
    if (!cues || !cues.length || !clock) return;
    // Not allowed (no purchase, reduce motion, nobody watching): the cues
    // are dropped here, before they are ever put down, so nothing stale
    // plays when that changes -- the dance starts on the next cue the synth
    // sends. Anything already waiting goes too, and the flare's lift with
    // it, or a fire could be left standing tall with nothing to settle it.
    if (!this.allowed()) { this.clear(); return; }

    const zero = heardAtMs(clock, 0, this.now(), this.fallbackMs, this.useStamp);
    if (!isFinite(zero)) return;               // no clock to read: do not guess

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      let due = zero + cue.t * 1000;
      if (!isFinite(due)) continue;
      if (due < this.lastDue) due = this.lastDue;
      this.lastDue = due;
      this.queue.push({ due: due, kind: cue.kind, across: cue.across, strength: cue.strength });
    }
    this.arm();
  }

  // Sound off, a mode change, the page losing the screen: drop whatever is
  // still waiting and let a flare-up's lift go with it, at once. The port of
  // BurningLog::clearSound().
  clear() {
    this.generation++;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.queue.length = 0;
    this.lastDue = -Infinity;
    this.danceCb(Dance.Flare, 0.5, 0);
  }

  // Set the one timer for the head of the queue. The queue is in due order
  // (hear() keeps it so), so a timer that is already set is never too late
  // for anything behind it.
  arm() {
    if (this.timer !== null || !this.queue.length) return;
    const generation = this.generation;
    this.timer = this.setTimer(() => {
      if (generation !== this.generation) return;
      this.timer = null;
      this.fire();
    }, Math.max(0, this.queue[0].due - this.now()));
  }

  // The head of the queue is due: move the fire for it, and for anything
  // else due with it, then repaint once -- now, not on the next fire tick.
  fire() {
    const now = this.now() + DANCE_EARLY_MS;
    let count = 0;
    while (count < this.queue.length && this.queue[count].due <= now) count++;
    if (!count) { this.arm(); return; }

    // Asked again here, live: a purchase can be refunded and reduce motion
    // switched on between a cue arriving and its moment.
    if (!this.allowed()) { this.clear(); return; }

    const due = this.queue.splice(0, count);
    let painted = false;
    try {
      for (let i = 0; i < due.length; i++) {
        if (this.danceCb(due[i].kind, due[i].across, due[i].strength)) painted = true;
      }
      if (painted) this.repaintCb();
    } finally {
      this.arm();
    }
  }
}
