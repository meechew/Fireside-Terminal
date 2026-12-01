// Audio engine facade (main thread). Mirrors SoundEngine: Off / PcSpeaker
// (NES carols) / KillerKard (fire synth). All synthesis runs in the
// fireside-processor AudioWorklet; this side just manages the context and
// relays mode/next-song messages. Songs are handed to the worklet at creation.
// The worklet also posts the dancing flames' cues, which are handed on as
// they come (onCues below); when each is shown is dance.js's business.

import { SONGS } from "./songs.js";

export const Mode = Object.freeze({ Off: "Off", PcSpeaker: "PcSpeaker", KillerKard: "KillerKard" });

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.node = null;
    this.mode = Mode.Off;
    this.ready = null;
    // HUD subscriber (PLAN-1.1.0.md feature 14).
    this.songStateCb = null;
    // Dancing-flames subscriber (1.2.0); see onCues().
    this.cuesCb = null;
  }

  // cb({ phase, name }) — phase is "loading" | "playing" | "off" | "error".
  onSongState(cb) { this.songStateCb = cb; }

  // Dancing flames: cb(cues, clock) for every { type: "cues" } message the
  // worklet posts while a sound mode is on. `cues` is the worklet's own list,
  // [{ t, kind, across, strength, f }, ...] (contract above process() in
  // audio/fireside-processor.js): t is when the cue's sample is RENDERED, in
  // seconds on the AudioContext's clock, with no output latency added.
  // `clock` is that AudioContext, handed over so the page can add the latency
  // and move t onto its own clock (dance.js heardAtMs reads currentTime,
  // outputLatency, baseLatency and getOutputTimestamp() off it, each
  // feature-tested there).
  //
  // The same method, called the same way, as AudioEngine.onCues in the TV
  // app's audio.js. (That app's Samsung engine takes a second callback, for a
  // stream cut under cues already handed over; there is no such engine here,
  // and a posted cue's sample is already rendered, so this takes one.)
  onCues(cb) { this.cuesCb = cb; }

  // Cues are passed on only while a sound mode is on. setMode() sets
  // this.mode before it does anything else, so a message the worklet posted
  // just before SOUND OFF, and that is still on its way to the page, is
  // dropped here. That matters for a flare-up: its closing "level 0" cue is
  // posted from process(), which may never run again once the context is
  // suspended, so a late "level 0.9" let through would leave the fire
  // standing tall with the sound off. (The page settles the lift itself on
  // every mode change: main.js setSoundMode, DanceScheduler.clear.)
  emitCues(cues) {
    if (this.cuesCb && this.mode !== Mode.Off) this.cuesCb(cues, this.ctx);
  }

  emitSongState(state) {
    if (this.songStateCb) this.songStateCb(state);
  }

  // Lazily create the AudioContext + worklet on first use (a user gesture, so
  // resume() is always allowed).
  ensureStarted() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx();
      if (!this.ctx.audioWorklet) {
        // Pre-2020 Tizen (Chromium < 66) has no AudioWorklet — run silent
        // rather than crash; the fire itself is unaffected.
        throw new Error("AudioWorklet unsupported on this engine — sound disabled");
      }
      await this.ctx.audioWorklet.addModule("js/audio/fireside-processor.js");
      this.node = new AudioWorkletNode(this.ctx, "fireside-processor", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { songs: SONGS },
      });
      this.node.port.onmessage = (e) => {
        const d = e.data;
        if (!d) return;
        if (d.type === "cues") { this.emitCues(d.cues); return; }
        if (d.type !== "song") return;
        if (d.phase === "playing") console.log("[NES] Now playing:", d.name);
        this.emitSongState(d);
      };
      this.node.connect(this.ctx.destination);
    })();
    return this.ready;
  }

  async setMode(mode) {
    this.mode = mode;
    try {
      await this.ensureStarted();
      if (mode === Mode.Off) {
        this.node.port.postMessage({ type: "mode", mode });
        if (this.ctx.state === "running") await this.ctx.suspend();
      } else {
        if (this.ctx.state !== "running") await this.ctx.resume();
        this.node.port.postMessage({ type: "mode", mode });
      }
    } catch (err) {
      console.error("[Audio] setMode failed:", err);
      // No worklet means no announcements will ever arrive, so the HUD would
      // sit on "LOADING ..." forever. Say what actually happened instead.
      this.emitSongState({ phase: mode === Mode.Off ? "off" : "error" });
    }
  }

  nextSong() {
    if (this.node) this.node.port.postMessage({ type: "next" });
  }
}
