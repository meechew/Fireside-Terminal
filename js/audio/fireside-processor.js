// AudioWorkletProcessor — port of src/Sound/AudioWorker.cpp (fillNes +
// buildGrainBank; fillKillerKard has since been reworked here web-first:
// stereo voices, wandering fire intensity, flare-ups). Self-contained
// (worklets can't import): song data arrives via processorOptions; control
// via port messages. The same port carries back the HUD's song announcements
// and the dancing flames' cues (see process).
//
// Output is float [-1,1]. The native scaled to int16 then divided implicitly
// by the DAC; here we clamp to the same effective level.

const TWO_PI = 6.28318530717958647692;
const KREST  = -128;
const W = { PULSE12: 0, PULSE25: 1, PULSE50: 2, TRIANGLE: 3, NOISE: 4 };

const MAX_TRACKS     = 4;
const NUM_GRAINS     = 16;
const CRACKLE_VOICES = 8;

// Tuning constants (Constants.hpp)
const ATTACK_MS = 2, RELEASE_MS = 8;
const NES_AMP = 30000, LP_CUTOFF = 12000;
const LFO_FREQ = 0.07, LFO_DEPTH = 0.18;
const RUMBLE_LEVEL = 0.45, RUMBLE_LFO_FREQ = 0.13, RUMBLE_LFO_DEPTH = 0.45;
// Low chimney-roar resonator; DEEP_LEVEL is its RMS contribution (the
// resonator is impulse-energy normalized at startup).
const DEEP_FREQ = 62, DEEP_R = 0.9955, DEEP_LEVEL = 0.06;
const HISS_LEVEL = 0.02, CRACKLE_LEVEL = 0.75, CLICK_LEVEL = 0.85;

// KillerKard dynamics
const INTENSITY_MIN = 0.35, INTENSITY_MAX = 1.0; // wandering fire-intensity range
const SNAP_PROB     = 0.06;   // chance a pop is a loud snap (spawns after-clatter)
const FLARE_MEAN_S  = 18;     // average seconds between flare-up surges

const rnd = Math.random;            // QRandomGenerator::generateDouble()
const boundedZero = (n) => Math.floor(rnd() * n) === 0; // rng->bounded(n) == 0

// Simulated retro "module swap": 0.25 s to unload whatever was sounding and
// 0.25 s to load what comes next — applied between songs (natural rotation
// AND Blue-key skip) and on mode switches (PLAN-1.1.0.md feature 4
// follow-up, user spec 2026-08-31). The Samsung file engine is exempt (CDN
// streaming latency already provides the gap), and the library renders pass
// `gapless` so no silence is ever baked into the MP3s.
const GAP_S = 0.25;

// What the HUD calls this mode. A worklet is a classic script and cannot
// import, so this mirrors KK_MODULE_NAME in constants.js by hand.
const KK_MODULE_NAME = "KillerKard";

// ---------------------------------------------------------------------------
// Dancing flames: the fire's cues (PLAN-1.2.0.md section 1).
//
// A port of the Qt exemplar's cue source and cue builder, to be changed
// together with it: AudioWorker::cueSparks, beatSpot and songLilts, the two
// logs fillNes and fillKillerKard keep for them, and loadSong's pick of the
// tune (src/Sound/AudioWorker.cpp).
//
// The cues come from the synths, never from the mix (user, 2026-11-25: an
// output analyzer was built and removed the same day, because it could not
// tell a pop from a sizzle or a beat from a melody note). Each mode picks its
// own:
//   KillerKard  the pops and the flare-ups: one cue per pop, sized by its
//               amplitude (snaps run past 1 and are clamped), placed by its
//               pan; a snap is its own kind. A flare-up is a level, sent for
//               as long as it lasts. The rumble, hiss, sizzles and whooshes
//               throw nothing.
//   PcSpeaker   the beat and the tune: a cue on each beat on which any part,
//               drums included, starts a note, sized by how much of the band
//               plays it; a beat with a bass note is a Bass cue. The beat is
//               the song's own (beat16: a quarter note, or the dotted quarter
//               of a 6/8 or 3/8 tune), counted from the end of its pickup
//               (pickup16) so the first beat is the first bar line; the
//               pickup itself is never a beat. The 16th index restarts with
//               every pass of a looping song, and a song can start its grid
//               over part-way through a pass (restarts16). In slow compound
//               time the lilt's upbeat, the eighth before the next beat,
//               throws a smaller one too (user, 2026-11-29: "I like LILT
//               best"). Every beat sits in the middle of the hearth. Around
//               it, a Melody cue on every note of the tune (the song's first
//               tonal track, see loadSong), placed by its pitch. Nothing else
//               between beats moves the fire, not even a drum fill: that read
//               as noise.
//
// CUE BUILDING NEVER CHANGES THE AUDIO. It draws nothing from rnd() and
// writes no field a synth reads, so a render is sample for sample what it was
// before the cues existed. The library's carol MP3s count on that
// (PLAN-1.2.0.md section 4): keep it true.
//
// The exemplar's dance lab (--dance-lab, the QUARTER and DOTTED beat rules)
// is test tooling and is deliberately not here; nor is kSparkQuarter16ths,
// which only the lab's QUARTER rule reads.
// ---------------------------------------------------------------------------

// What a cue is: SoundEngine::Cue, in the same order as FireEngine::Dance.
// It travels as the integer.
const CUE = { POP: 0, BEAT: 1, BASS: 2, MELODY: 3, SNAP: 4, FLARE: 5 };

// The kSpark* block beside cueSparks in AudioWorker.cpp, value for value.
const SPARK_BAND_WEIGHT     = 3.0;   // summed part weight of a full-strength beat
const SPARK_EDGE            = 0.06;  // keep clear of the hearth's last few columns
const SPARK_BEAT_ACROSS     = 0.5;   // where every beat bursts: the middle of the hearth
const SPARK_FLARE_FULL      = 0.6;   // flare envelope at full lift (a flare starts at 0.35-0.6)
const SPARK_FLARE_GONE      = 0.02;  // below this the flare is over
const SPARK_TUNE_LONG_16THS = 8;     // a melody note this long (a half note) is a full-size one
const SPARK_TUNE_FLOOR      = 0.35;  // size of the shortest melody note's shower vs a long one's

// The beat grid (see beatSpot and songLilts). The lilt's two numbers to tune:
// SPARK_LILT_SLOWER_THAN_MS decides which compound songs get the upbeat at
// all (at 700, I Saw Three Ships -- a 600 ms beat -- stays on plain dotted
// quarters; the four slower ones lilt), SPARK_UPBEAT_SCALE how big it is.
const SPARK_COMPOUND_BEAT_16THS = 6;    // a dotted-quarter beat: the songs that can lilt
const SPARK_UPBEAT_16THS        = 4;    // the lilt's upbeat, this far into a compound beat
const SPARK_LILT_SLOWER_THAN_MS = 700;  // only a beat slower than this gets the upbeat
const SPARK_UPBEAT_SCALE        = 0.5;  // an upbeat burst's strength vs the same notes on a beat

// How often a flare-up's level is cued: the exemplar's push interval (kPushMs
// in Constants.hpp), since AudioWorker::cueSparks runs once a push. A render
// quantum here is 128 frames, about 3 ms; a Flare cue on every one would be
// some fourteen times the exemplar's traffic for a lift that moves over
// seconds, so the cadence is kept in audio time instead (see fillKillerKard).
const PUSH_MS = 40;

// What a 16th of the playing song is to its beat.
const SPOT = { NONE: 0, BEAT: 1, UPBEAT: 2 };

// songLilts — whether a song takes the lilt's upbeat: compound time (a
// dotted-quarter beat) slower than SPARK_LILT_SLOWER_THAN_MS. This is the one
// place that decides it, so a song that should keep the plain dotted beat
// whatever its tempo is one more condition here.
const songLilts = (song) => {
  const beat16 = song.beat16 || 4;
  // One 16th lasts 15000 / bpm ms. Whole milliseconds, as the exemplar's
  // integer division gives.
  const beatMs = Math.floor(beat16 * 15000 / song.bpm);
  return beat16 === SPARK_COMPOUND_BEAT_16THS && beatMs > SPARK_LILT_SLOWER_THAN_MS;
};

// beatSpot — where a 16th (counted from the top of the current pass) falls on
// the song's beat grid: its own beat from the end of its pickup,
// pickup16 + k * beat16. Nothing in the pickup is a beat. The grid starts
// over at each of the song's restarts16, exactly as at the top of a pass
// (pickup, then beats), so a strain whose pickup moves the bar line stays on
// it. In a song that lilts, the 16th SPARK_UPBEAT_16THS into each beat -- the
// eighth before the next one -- is an upbeat.
// A song list without the meter fields (a songs.js older than the per-song
// meter) gets Song's own defaults: a quarter-note beat, no pickup, no restart.
const beatSpot = (song, sixteenth) => {
  const beat16   = song.beat16 || 4;
  const pickup16 = song.pickup16 || 0;
  const restarts = song.restarts16 || [];

  // Where the grid in force at this 16th starts: the top of the pass, or
  // the last restart at or before it.
  let gridFrom = 0;
  for (let r = 0; r < restarts.length; r++) {
    if (restarts[r] <= sixteenth && restarts[r] > gridFrom) gridFrom = restarts[r];
  }

  const sinceBarLine = sixteenth - gridFrom - pickup16;
  if (sinceBarLine < 0) return SPOT.NONE;               // in a pickup
  const intoBeat = sinceBarLine % beat16;
  if (intoBeat === 0) return SPOT.BEAT;

  if (intoBeat === SPARK_UPBEAT_16THS && songLilts(song)) return SPOT.UPBEAT;
  return SPOT.NONE;
};

// ---------------------------------------------------------------------------
// The order the carols play in: a shuffled deck (PLAN-1.2.0.md section 8).
//
// THREE COPIES, ONE DECK. src/Sound/SongDeck.hpp (the Qt exemplar) is the
// original, and the two on the web are ports of it, line for line:
//   src/Sound/SongDeck.hpp                 the original; change it first
//   app/js/audio/fireside-processor.js     this one. A worklet cannot import,
//                                          so the deck is written out here
//   app/js/deck.js                         the page's copy (Samsung's
//                                          FileAudioEngine, audio-files.js)
// Everything between the two "SongDeck:" marker lines below is the SAME TEXT
// in both web files, comments included: change one, paste it over the other,
// and bring both back to the exemplar. Nothing links them.
//
// This file is embedded verbatim for LG, never passed through esbuild, so the
// deck is hand-written for Chromium 68 like the rest of it: no class fields,
// no static members, no private names. That is why the two constants sit
// outside the class.
// ---------------------------------------------------------------------------

// ---- SongDeck: begin (the same text in fireside-processor.js and deck.js) ----

// Why a deck. The user, after skipping through the exemplar (2026-11-29): "I
// thought the songs were supposed to be in a random order." They were not,
// anywhere: every player picked a random FIRST carol and then walked the song
// list in order, so the same carol always followed the same carol. Decided
// the same day: "Yes, shuffle the songs for v1.2.0." A plain random pick each
// time is the wrong fix: it repeats carols and can starve others for an hour.
// A deck plays every carol once, in a random order, before any of them comes
// round again.
//
// The rules, all of them (SongDeck.hpp's, in its words):
//   The deck     every song, as its index 0 .. count-1 into the song list,
//                shuffled with Fisher-Yates and dealt a card at a time off
//                the top. It is shuffled when the first card is asked for,
//                not when it is built, so building one draws no random
//                number.
//   The seam     when the last card has gone the deck is shuffled afresh,
//                and the new deck never opens with the carol that just
//                ended: if the shuffle put that carol on top, it trades
//                places with one of the other cards, picked at random. That
//                leaves every order that does not open with it equally
//                likely, so the seam adds no bias of its own.
//   next()       the next carol. A song ending on its own and a skip (Blue /
//                N, Roku's Fast-Forward) are the same call, so skipping
//                walks the very order that listening would have.
//   History      the deck remembers what it has dealt, in the order it was
//                heard (the newest DECK_HISTORY_MAX cards). previous() steps
//                back through that, and next() then steps forward again
//                through the same cards before it deals a new one. Neither
//                touches the cards still to come while it is walking. Roku's
//                Rewind is the reason it is here; nothing on the web has a
//                key for it.
//   One song     a deck of one is that song every time. The seam rule cannot
//                hold and is skipped, and no random number is ever drawn.
//                (The library renderers pin the worklet to a one-song list,
//                so this case is used in earnest.)
//
// Not here: the exemplar's jump(), which plays one named carol at once. Only
// its dance lab (--dance-lab) jumps, and that is test tooling no port
// carries.
//
// Where this differs from the C++, because the language does: count is a
// plain field, not an accessor; the constants cannot be static members on
// Chromium 68; and pick() also has to fend off the two wrong answers only a
// JavaScript source can give, a fraction and NaN.
//
// How long a deck lasts is its owner's business: nothing here resets.

const DECK_NONE        = -1;    // no card: nothing dealt yet, or a deck of no songs (kNone)
const DECK_HISTORY_MAX = 256;   // cards previous() can walk back over: eight decks of 32 (kHistoryMax)

class SongDeck {
  // random(bound) is the random source, handed in so an offline harness can
  // seed a deck of its own: a whole number, uniform over [0, bound). It is
  // only ever asked with bound >= 2. On the web it is
  // Math.floor(Math.random() * bound); in the exemplar,
  // QRandomGenerator::global()->bounded(bound).
  constructor(count, random) {
    this.count   = count > 0 ? Math.floor(count) : 0;
    this.random  = random;
    this.pile    = [];      // cards still to come in this deck; the top is the last element
    this.history = [];      // cards heard, oldest first
    this.at      = -1;      // the current card's place in history; -1 before the first
  }

  remaining() { return this.pile.length; }      // cards still to come in this deck
  current()   { return this.at < 0 ? DECK_NONE : this.history[this.at]; }

  // next — the carol to play now that the current one is over or skipped.
  // Forward through the history if previous() walked back over it, otherwise
  // the top card of the deck, shuffling a fresh deck first if the last one
  // is through.
  next() {
    if (this.at + 1 < this.history.length) return this.history[++this.at];
    if (this.count <= 0) return DECK_NONE;
    if (!this.pile.length) this.shuffle();
    const song = this.pile.pop();
    this.remember(song);
    return song;
  }

  // previous — one carol back through what was heard. At the oldest card
  // still remembered it stays there and answers that card again, so the
  // caller starts it over; it never wraps and never deals. Before anything
  // has been dealt there is nothing to go back to, so it deals the first
  // card as next() would.
  previous() {
    if (this.at < 0) return this.next();
    if (this.at > 0) --this.at;
    return this.history[this.at];
  }

  // One draw from the injected source, held inside [0, bound) whatever it
  // answers: a bad source can misorder the deck but never index outside it.
  // A bound of 1 has one answer and is not asked (the seam of a two-song
  // deck), which is what keeps the source's bound at 2 or more.
  pick(bound) {
    if (bound < 2) return 0;
    const drawn = this.random ? Math.floor(this.random(bound)) : 0;
    if (!(drawn > 0)) return 0;                 // 0, negative, or not a number at all
    return drawn >= bound ? bound - 1 : drawn;
  }

  // shuffle — a fresh deck of every song. Fisher-Yates, from the last place
  // down, each place trading with a random one at or below it: every order
  // is equally likely given a uniform source, which a sort by random keys or
  // a "swap with any place" loop is not. The top of the deck is the last
  // element of pile. Then the seam rule: the carol that just ended is the
  // current card (a new card is only dealt from the end of the history), and
  // it may not be on top.
  shuffle() {
    const pile = this.pile;
    const top  = this.count - 1;
    pile.length = 0;
    for (let i = 0; i < this.count; i++) pile.push(i);
    for (let i = top; i > 0; i--) {
      const j = this.pick(i + 1);
      const card = pile[i]; pile[i] = pile[j]; pile[j] = card;
    }
    if (this.count > 1 && pile[top] === this.current()) {
      const j = this.pick(top);
      const card = pile[top]; pile[top] = pile[j]; pile[j] = card;
    }
  }

  // remember — `song` is now the current card: into the history right after
  // the card it follows (the end, for a dealt card), dropping the oldest
  // once DECK_HISTORY_MAX are held.
  remember(song) {
    this.history.splice(this.at + 1, 0, song);
    ++this.at;
    if (this.history.length > DECK_HISTORY_MAX) {
      this.history.shift();
      --this.at;
    }
  }
}

// ---- SongDeck: end ----

// deckRandom — the shuffle's random source (AudioWorker::deckRandom): a whole
// number uniform over [0, bound), from the same rnd() the random first carol
// used to come from. SongDeck takes it as a parameter so that an offline
// harness can seed a deck of its own.
const deckRandom = (bound) => Math.floor(rnd() * bound);

class FiresideProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sr = sampleRate; // AudioWorkletGlobalScope global
    this.songs = (options && options.processorOptions && options.processorOptions.songs) || [];
    this.gapless = !!(options && options.processorOptions && options.processorOptions.gapless);
    this.gapFrames = 0;
    this.mode = "Off";

    // What the HUD is told (PLAN-1.1.0.md feature 14). The module-swap gap
    // below is a real load, so it gets a real two-phase announcement:
    // "loading" the moment the target is known, "playing" when the first
    // non-silent sample actually goes out. Before this, loadSong() posted a
    // single message at the START of the gap — i.e. a loading event wearing
    // a playing label.
    this.moduleName = "";
    this.pendingPlay = false;

    // ---- NES state ----
    // The order the carols play in: a shuffled deck of every song handed in,
    // each once, then a fresh shuffle that does not open with the carol that
    // just ended (SongDeck above; user, 2026-11-29: "Yes, shuffle the songs
    // for v1.2.0"). Until then a random first carol was followed by the song
    // list in order, so the same carol always followed the same carol. PC
    // Speaker coming on, a song's own end and the skip each take the next
    // card. One deck for this processor's whole life: see onMessage for what
    // a mode change does to it (nothing). Building it draws no random
    // number, and the library renderers' one-song list never draws one.
    this.deck = new SongDeck(this.songs.length, deckRandom);
    this.songIdx = 0;       // index into songs: the card the deck dealt last (0 before the first)
    this.loopsPlayed = 0;
    this.framesPer16th = 0;
    this.songPos = 0;
    this.songLenFrames = 0;
    this.tracks = Array.from({ length: MAX_TRACKS }, () => this.newTrack());
    this.dcPrevIn = 0; this.dcPrevOut = 0; this.lpPrev = 0;
    this.lpAlpha = 1 - Math.exp(-TWO_PI * LP_CUTOFF / this.sr);
    this.attackFrames = Math.max(1, Math.round(this.sr * ATTACK_MS / 1000));
    this.releaseFrames = Math.max(1, Math.round(this.sr * RELEASE_MS / 1000));

    // ---- KillerKard state ----
    this.brown = 0; this.hiss = 0;
    this.lfoPhase = 0; this.rumbleLfoPhase = 0;
    this.burstPopsRemaining = 0; this.burstNextPopFrame = 0; this.refractoryFrames = 0;
    this.intensity = 0.6; this.intensityTarget = 0.6; this.intensityTimer = 0;
    this.flareEnv = 0; this.flareDecayK = 1;
    this.intensityK = 1 - Math.exp(-1 / (this.sr * 2)); // ~2 s one-pole toward target
    // Deep-rumble resonator (wide 2-pole bandpass around DEEP_FREQ Hz).
    // Normalize by impulse energy so a white [-1,1] input yields RMS
    // DEEP_LEVEL regardless of the pole radius.
    const dOmega = TWO_PI * DEEP_FREQ / this.sr;
    this.deepA1 = 2 * DEEP_R * Math.cos(dOmega); this.deepA2 = DEEP_R * DEEP_R;
    this.deepY1 = 0; this.deepY2 = 0;
    {
      let y1 = 0, y2 = 0, e = 0;
      for (let n = 0; n < this.sr * 4; n++) {
        const x = n === 0 ? 1 - this.deepA2 : 0;
        const y = this.deepA1 * y1 - this.deepA2 * y2 + x;
        y2 = y1; y1 = y; e += y * y;
      }
      this.deepGain = DEEP_LEVEL / Math.sqrt(e / 3);   // uniform white has var 1/3
    }
    this.crackles = Array.from({ length: CRACKLE_VOICES }, () => this.newVoice());
    this.buildGrainBank();

    // ---- Dancing-flames cue state (no synth reads any of it) ----
    // Notes started during the current block, for the fire: in PC Speaker
    // the sparks follow the rhythm, which only the score knows -- in the mix
    // every melody note looks like a beat. frame is the offset into the
    // block; sixteenth is the note's place on the song's 16th grid, counted
    // from the start of the current pass (it restarts at 0 each time a song
    // loops).
    this.notesHeard = [];
    this.melodyTrack = -1;  // the current song's tune: its first tonal track (see loadSong)
    this.melodyLo = 0;      // that voice's range, which a melody note is placed within
    this.melodyHi = 0;
    // Pops spawned during the current block: in KillerKard only the pops
    // throw sparks, so they are taken from the synth itself rather than
    // heard in the mix, where a pop, a sizzle and the rumble all look alike.
    // across is the pop's pan mapped onto the hearth, 0 = left.
    this.popsHeard = [];
    // The flare envelope, read once every pushFrames of KillerKard audio.
    this.flaresHeard = [];
    this.pushFrames = Math.max(1, Math.floor(this.sr * PUSH_MS / 1000));
    this.pushPos = 0;       // KillerKard frames since the last reading
    this.flareSent = 0;     // last flare level cued to the fire; see cueSparks
    // The cues built during the current block, and the block's own place on
    // the clock (see process).
    this.cues = [];
    this.blockFrame = 0;
    this.blockTime = 0;
    this.framesOut = 0;     // frames this processor has rendered, all told

    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  newTrack() {
    return { noteIdx: 0, frameInNote: 0, noteFrames: 0, phase: 0, phaseInc: 0,
             finished: false, lfsr: 1, noisePeriod: 0, noiseTimer: 0 };
  }
  newVoice() {
    return { kind: 0, framesLeft: 0, amp: 0, decayK: 1, grainIdx: 0, grainPos: 0, grainRate: 1,
             bqA1: 0, bqA2: 0, bqY1: 0, bqY2: 0, attackFramesLeft: 0, attackInc: 0,
             flutterY1: 0, flutterY2: 0, flutterK: 0, flutterDepth: 0,
             gl: 0.7071, gr: 0.7071 };
  }

  // Queue the module-swap silence: 0.25 s per true flag (unload the old
  // sound, load the new one). No-op for gapless (offline render) instances.
  moduleGap(unload, load) {
    if (this.gapless) return;
    this.gapFrames = Math.round(this.sr * GAP_S) * ((unload ? 1 : 0) + (load ? 1 : 0));
  }

  // Arm a two-phase announcement. Must be called AFTER moduleGap(), so it can
  // see whether there is a gap to wait out; with no gap (gapless renders, or
  // a swap that armed none) the two phases collapse into one.
  announceLoading(name) {
    this.moduleName = name;
    this.pendingPlay = true;
    this.port.postMessage({ type: "song", phase: "loading", name });
    if (this.gapFrames <= 0) this.announcePlaying();
  }

  announcePlaying() {
    if (!this.pendingPlay) return;
    this.pendingPlay = false;
    this.port.postMessage({ type: "song", phase: "playing", name: this.moduleName });
  }

  onMessage(m) {
    if (!m) return;
    if (m.type === "mode") {
      if (this.mode === m.mode) return;
      this.moduleGap(this.mode !== "Off", m.mode !== "Off");
      this.mode = m.mode;
      // Drop any announcement the previous module still had in flight, so a
      // gap that is still draining cannot re-announce a mode the user has
      // already left.
      this.pendingPlay = false;
      // this.deck is deliberately NOT reset by any mode change: the deck
      // lasts for the processor's life, which is the app session (the page
      // builds one node and keeps it). Turning PC Speaker off and on again,
      // or going to KillerKard and back, takes the next card instead of
      // shuffling a new deck, so a carol is not heard twice before the deck
      // is through. The carol sound was turned off on counts as heard, cut
      // short or not; it does not start over. Only PC Speaker takes a card:
      // KillerKard and Off take none, or a carol would be used up unheard.
      // PROVISIONAL (1.2.0, user to decide): PLAN-1.2.0.md section 8 says
      // each carol once and then a fresh shuffle, but not what turning the
      // sound off does to the deck. The other reading is a new shuffle every
      // time PC Speaker is switched on. This is the exemplar's choice, made
      // the same way (AudioWorker::stopSink).
      if (m.mode === "PcSpeaker") this.startNes();
      else if (m.mode === "KillerKard") { this.resetKK(); this.announceLoading(KK_MODULE_NAME); }
      else this.port.postMessage({ type: "song", phase: "off" });
    } else if (m.type === "next") {
      // The skip: the deck's next card, through the same advanceSong a
      // song's own end takes (fillNes), so skipping walks the order
      // listening would have. No-op unless the carols are what is playing.
      if (this.mode === "PcSpeaker" && this.songs.length) {
        this.moduleGap(true, true);
        this.advanceSong();
      }
    }
  }

  // ---- NES bookkeeping ----
  // PC Speaker opens on the deck's next card: a random carol the first time,
  // since the deck is shuffled then, and after that the card that follows the
  // one sound was turned off on (see onMessage).
  startNes() {
    if (!this.songs.length) return;
    this.songIdx = this.deck.next();
    this.dcPrevIn = 0; this.dcPrevOut = 0; this.lpPrev = 0;
    this.loadSong();
  }
  loadSong() {
    const s = this.songs[this.songIdx];
    this.framesPer16th = Math.floor(this.sr * 60 / (s.bpm * 4));
    let maxS = 0;
    for (const tk of s.tracks) {
      let c = 0;
      for (const n of tk.notes) c += n[1];
      if (c > maxS) maxS = c;
    }
    this.songLenFrames = maxS * this.framesPer16th;
    this.loopsPlayed = 0;

    // The song's tune, for the dancing flames. The songs don't label their
    // voices, but every one lists first the voice that carries the tune most
    // -- the lead in every house-kit carol; in a Fable arrangement, where the
    // tune passes between voices, the one that holds it longest (the recorder
    // in What Child, the bells in Ding Dong). So the tune is the first tonal
    // track, and its own range places each melody note across the hearth.
    this.melodyTrack = -1;
    for (let t = 0; t < s.tracks.length && t < MAX_TRACKS && this.melodyTrack < 0; t++) {
      const tk = s.tracks[t];
      if (tk.wave === W.NOISE) continue;
      let lo = Infinity, hi = -Infinity;
      for (const n of tk.notes) {
        if (n[0] === KREST) continue;
        if (n[0] < lo) lo = n[0];
        if (n[0] > hi) hi = n[0];
      }
      if (lo > hi) continue;                // all rests
      this.melodyTrack = t;
      this.melodyLo = lo;
      this.melodyHi = hi;
    }

    this.resetTracks();
    this.announceLoading(s.name);
  }
  resetTracks() {
    this.songPos = 0;
    for (let i = 0; i < MAX_TRACKS; i++) {
      const lf = this.tracks[i].lfsr || 1;
      this.tracks[i] = this.newTrack();
      this.tracks[i].lfsr = lf;
    }
  }
  // advanceSong — take the deck's next card and load it. The one way on to
  // the next tune, for a song that has played out (fillNes) and for the skip
  // (onMessage "next") alike. Until 1.2.0 this was songIdx + 1: the song list
  // in order from a random start.
  advanceSong() {
    this.songIdx = this.deck.next();
    this.loadSong();
  }
  resetKK() {
    this.brown = 0; this.hiss = 0;
    this.lfoPhase = 0; this.rumbleLfoPhase = 0;
    this.burstPopsRemaining = 0; this.burstNextPopFrame = 0; this.refractoryFrames = 0;
    this.intensity = 0.6; this.intensityTarget = 0.6; this.intensityTimer = 0;
    this.flareEnv = 0; this.flareDecayK = 1;
    this.deepY1 = 0; this.deepY2 = 0;
    for (const c of this.crackles) c.framesLeft = 0;
    this.pushPos = 0;   // the fire's flare readings count from the first frame (cue state)
  }

  // ---- NES APU fill ----
  fillNes(out, frames) {
    const song = this.songs[this.songIdx];
    if (!song) { out.fill(0); return; }
    const tracks = song.tracks;
    const tcount = Math.min(tracks.length, MAX_TRACKS);
    const sr = this.sr;
    const triLevel = (phase) => { const step = (phase * 32 | 0) & 31; return step < 16 ? 15 - step : step - 16; };

    for (let i = 0; i < frames; i++) {
      let pulse1 = 0, pulse2 = 0, tri = 0, noise = 0, pulseIdx = 0;

      for (let t = 0; t < tcount; t++) {
        const tk = tracks[t];
        const st = this.tracks[t];

        if (!st.finished && st.frameInNote >= st.noteFrames) {
          if (st.noteIdx >= tk.notes.length) {
            st.finished = true;
          } else {
            const n = tk.notes[st.noteIdx++];
            st.noteFrames = n[1] * this.framesPer16th;
            st.frameInNote = 0;
            st.phase = 0;
            if (n[0] === KREST) {
              st.phaseInc = 0; st.noisePeriod = 0;
            } else {
              // Logged for the fire: PC Speaker's sparks follow the rhythm.
              this.notesHeard.push({ frame: i, track: t, wave: tk.wave, pitch: n[0],
                                     volume: tk.volume, dur16: n[1],
                                     sixteenth: Math.floor(this.songPos / this.framesPer16th) });
              const freq = 440 * Math.pow(2, n[0] / 12);
              st.phaseInc = freq / sr;
              st.noisePeriod = Math.max(1, Math.floor((sr / freq) / 8));
              st.noiseTimer = st.noisePeriod;
            }
          }
        }

        const active = !st.finished && (tk.wave === W.NOISE ? st.noisePeriod > 0 : st.phaseInc > 0);
        if (active) {
          let gate;
          if (tk.wave === W.NOISE) {
            const frac = st.noteFrames > 0 ? st.frameInNote / st.noteFrames : 1;
            gate = Math.exp(-4 * frac);
          } else {
            const atk = st.frameInNote < this.attackFrames ? st.frameInNote / this.attackFrames : 1;
            let rel = 1;
            if (st.frameInNote > st.noteFrames - this.releaseFrames) {
              rel = (st.noteFrames - st.frameInNote) / this.releaseFrames;
              if (rel < 0) rel = 0;
            }
            gate = Math.min(atk, rel);
            if (tk.decay > 0) {
              const tt = st.frameInNote / sr;
              gate *= Math.exp(-tk.decay * 4 * tt);
            }
          }

          const vol = tk.volume;
          switch (tk.wave) {
            case W.PULSE12:
            case W.PULSE25:
            case W.PULSE50: {
              const duty = tk.wave === W.PULSE12 ? 0.125 : tk.wave === W.PULSE25 ? 0.25 : 0.5;
              const v = (st.phase < duty ? vol : 0) * gate;
              if (pulseIdx++ === 0) pulse1 += v; else pulse2 += v;
              st.phase += st.phaseInc; if (st.phase >= 1) st.phase -= 1;
              break;
            }
            case W.TRIANGLE:
              tri += triLevel(st.phase) * gate;
              st.phase += st.phaseInc; if (st.phase >= 1) st.phase -= 1;
              break;
            case W.NOISE:
              if (--st.noiseTimer <= 0) {
                const fb = (st.lfsr ^ (st.lfsr >> 1)) & 1;
                st.lfsr = ((st.lfsr >> 1) | (fb << 14)) & 0x7fff;
                st.noiseTimer = st.noisePeriod;
              }
              noise += ((st.lfsr & 1) ? vol : 0) * gate;
              break;
          }
        } else if (tk.wave >= W.PULSE12 && tk.wave <= W.PULSE50) {
          pulseIdx++;
        }

        st.frameInNote++;
      }

      // APU nonlinear mixer (Blargg)
      const p = pulse1 + pulse2;
      const pulseOut = p > 0 ? 95.88 / (8128 / p + 100) : 0;
      const tnd = (tri > 0 || noise > 0) ? 159.79 / (1 / (tri / 8227 + noise / 12241) + 100) : 0;
      const mixed = pulseOut + tnd;

      // DC blocker
      const hp = mixed - this.dcPrevIn + 0.995 * this.dcPrevOut;
      this.dcPrevIn = mixed;
      this.dcPrevOut = hp;

      // Output low-pass
      this.lpPrev += this.lpAlpha * (hp - this.lpPrev);

      let s = this.lpPrev * NES_AMP;
      if (s > 32767) s = 32767; else if (s < -32767) s = -32767;
      out[i] = s / 32768;

      if (++this.songPos >= this.songLenFrames) {
        if (++this.loopsPlayed >= song.loops) {
          // Gap first: advanceSong() announces, and announceLoading() needs
          // to see the armed gap to know a "playing" phase is still coming.
          this.moduleGap(true, true);
          this.advanceSong();
          if (this.gapFrames > 0) { out.fill(0, i + 1); return; }
        } else {
          this.resetTracks();
        }
      }
    }
  }

  // ---- KillerKard grain bank ----
  buildGrainBank() {
    const sr = this.sr;
    this.grains = [];
    for (let gi = 0; gi < NUM_GRAINS; gi++) {
      const durMs = 20 + Math.floor(rnd() * 50);
      const frames = Math.floor(sr * durMs / 1000);
      const g = new Float32Array(frames);

      const f1 = 800 + rnd() * 4700;
      const r1 = 0.55 + rnd() * 0.30;
      const a1_1 = 2 * r1 * Math.cos(TWO_PI * f1 / sr), a2_1 = r1 * r1;

      const detune = 1.04 + rnd() * 0.12;
      const f2 = (Math.floor(rnd() * 2) === 0) ? f1 * detune : f1 / detune;
      const r2 = 0.55 + rnd() * 0.30;
      const a1_2 = 2 * r2 * Math.cos(TWO_PI * f2 / sr), a2_2 = r2 * r2;

      const mix2 = 0.25 + rnd() * 0.40;
      const decayK = Math.exp(-6.9 / frames);
      const clickMs = 3 + Math.floor(rnd() * 5);
      const clickFrames = Math.min(frames, Math.floor(sr * clickMs / 1000));

      let y1_1 = 0, y2_1 = 0, y1_2 = 0, y2_2 = 0, env = 1, peak = 0;
      for (let n = 0; n < frames; n++) {
        const w = rnd() * 2 - 1;
        const in1 = w * (1 - a2_1);
        const yn1 = a1_1 * y1_1 - a2_1 * y2_1 + in1; y2_1 = y1_1; y1_1 = yn1;
        const in2 = w * (1 - a2_2);
        const yn2 = a1_2 * y1_2 - a2_2 * y2_2 + in2; y2_2 = y1_2; y1_2 = yn2;
        let s = (yn1 + yn2 * mix2) * env;
        if (n < clickFrames) s += w * env * CLICK_LEVEL;
        g[n] = s;
        const a = Math.abs(s); if (a > peak) peak = a;
        env *= decayK;
      }
      if (peak > 1e-6) { const sc = 1 / peak; for (let n = 0; n < frames; n++) g[n] *= sc; }
      this.grains.push(g);
    }
  }

  // ---- KillerKard fill ----
  // Stereo, intensity-driven fire. A slowly wandering intensity sets how hard
  // the fire burns — pop rate, pop loudness ceiling, rumble, hiss, and sizzle
  // rate all follow it — and rare flare-ups surge it for a few seconds with a
  // whoosh and a flurry of pops. Pops are mostly lone quiet ticks (geometric
  // cluster sizes), with rare loud snaps that clatter briefly afterwards.
  fillKillerKard(outL, outR, frames) {
    const sr = this.sr;
    const lfoInc = TWO_PI * LFO_FREQ / sr;
    const rumbleInc = TWO_PI * RUMBLE_LFO_FREQ / sr;
    const grains = this.grains;
    const voices = this.crackles;

    // Equal-power pan, kept off the extremes so nothing sits hard in one ear.
    const setPan = (c, lo, hi) => {
      const pan = lo + rnd() * (hi - lo);
      c.gl = Math.cos(pan * Math.PI / 2);
      c.gr = Math.sin(pan * Math.PI / 2);
      return (pan - lo) / (hi - lo);          // 0 = hardest left this voice allows
    };

    // The frame the loop below is on, so a pop can say when it started.
    let frameNow = 0;

    const spawnPop = (c, eff) => {
      c.kind = 0;
      c.grainIdx = (rnd() * NUM_GRAINS) | 0;
      c.grainRate = 0.6 + rnd() * 1.0;
      c.grainPos = 0;
      // The snap draw is kept, where it used to be folded into the amp
      // expression, so the fire can be told a snap from a loud pop. Same
      // draws in the same order (u, the snap test, the snap's amp, the pan):
      // the sound is what it was.
      const u = rnd();
      const snap = rnd() < SNAP_PROB;
      c.amp = snap ? 0.85 + rnd() * 0.30                       // rare sharp crack
                   : 0.10 + u * u * u * (0.50 + 0.35 * eff);
      c.decayK = 1; c.attackFramesLeft = 0; c.attackInc = 0; c.flutterDepth = 0;
      // Logged for the fire: in this mode the pops throw the sparks, and a
      // snap streaks.
      this.popsHeard.push({ frame: frameNow, amp: c.amp, across: setPan(c, 0.15, 0.85), snap: snap });
      const grainLen = grains[c.grainIdx].length;
      c.framesLeft = Math.floor(grainLen / c.grainRate) + 1;
    };
    const spawnSizzle = (c, eff) => {
      c.kind = 1;
      const durMs = 80 + Math.floor(rnd() * 220);
      c.framesLeft = Math.floor(sr * durMs / 1000);
      c.amp = (0.18 + rnd() * 0.30) * (0.70 + 0.50 * eff);
      c.decayK = Math.exp(-6.9 / c.framesLeft);
      c.attackFramesLeft = 0; c.attackInc = 0;
      setPan(c, 0.25, 0.75);
      const f = 1000 + rnd() * 3000, omega = TWO_PI * f / sr, r = 0.75 + rnd() * 0.10;
      c.bqA1 = 2 * r * Math.cos(omega); c.bqA2 = r * r; c.bqY1 = 0; c.bqY2 = 0;
      const fF = 60 + rnd() * 140, oF = TWO_PI * fF / sr;
      c.flutterK = 2 * Math.cos(oF); c.flutterY1 = 0; c.flutterY2 = -Math.sin(oF);
      c.flutterDepth = 0.30 + rnd() * 0.30;
    };
    const spawnWhoosh = (c) => {
      c.kind = 2;
      const durMs = 400 + Math.floor(rnd() * 400);
      c.framesLeft = Math.floor(sr * durMs / 1000);
      const peak = 0.18 + rnd() * 0.20;
      c.amp = 0;
      c.decayK = Math.exp(-6.9 / c.framesLeft);
      c.flutterDepth = 0;
      setPan(c, 0.35, 0.65);
      const attackMs = 30 + Math.floor(rnd() * 50);
      c.attackFramesLeft = Math.floor(sr * attackMs / 1000);
      c.attackInc = peak / c.attackFramesLeft;
      const f = 200 + rnd() * 500, omega = TWO_PI * f / sr, r = 0.75 + rnd() * 0.10;
      c.bqA1 = 2 * r * Math.cos(omega); c.bqA2 = r * r; c.bqY1 = 0; c.bqY2 = 0;
    };
    const findFree = () => { for (const c of voices) if (c.framesLeft <= 0) return c; return null; };

    for (let i = 0; i < frames; i++) {
      frameNow = i;
      const white = rnd() * 2 - 1;

      this.brown = Math.max(-0.5, Math.min(0.5, (this.brown + 0.02 * white) * 0.999));
      this.hiss = this.hiss * 0.4 + white * 0.6;

      // Fire intensity — wanders between embers and full blaze on a ~4–14 s
      // timescale, plus a decaying flare-up envelope on top.
      if (--this.intensityTimer <= 0) {
        this.intensityTarget = INTENSITY_MIN + rnd() * (INTENSITY_MAX - INTENSITY_MIN);
        this.intensityTimer = (sr * (4 + rnd() * 10)) | 0;
      }
      this.intensity += (this.intensityTarget - this.intensity) * this.intensityK;
      if (this.flareEnv > 0.001) this.flareEnv *= this.flareDecayK; else this.flareEnv = 0;
      if (this.flareEnv < 0.05 && boundedZero(sr * FLARE_MEAN_S)) {
        this.flareEnv = 0.35 + rnd() * 0.25;
        this.flareDecayK = Math.exp(-1 / (sr * (1.2 + rnd() * 1.6)));   // 1.2–2.8 s tail
        const w = findFree(); if (w) spawnWhoosh(w);
        this.burstPopsRemaining += 2 + ((rnd() * 3) | 0);               // flurry rides the surge
        if (this.burstNextPopFrame <= 0) this.burstNextPopFrame = 1;
      }
      const eff = Math.min(1.25, this.intensity + this.flareEnv);

      const rLfo = Math.sin(this.rumbleLfoPhase);
      this.rumbleLfoPhase += rumbleInc; if (this.rumbleLfoPhase >= TWO_PI) this.rumbleLfoPhase -= TWO_PI;
      const rumbleGain = (1 + RUMBLE_LFO_DEPTH * rLfo) * (0.70 + 0.55 * eff);

      // Deep chimney roar — white noise through the ~62 Hz resonator, riding
      // the same slow rumble LFO so the low end swells and recedes.
      const dY = this.deepA1 * this.deepY1 - this.deepA2 * this.deepY2
               + white * (1 - this.deepA2);
      this.deepY2 = this.deepY1; this.deepY1 = dY;

      const noiseFloor = this.brown * RUMBLE_LEVEL * rumbleGain
                       + dY * this.deepGain * rumbleGain
                       + this.hiss * HISS_LEVEL * (0.60 + 0.80 * eff);

      // Pop scheduler — singles dominate; the trigger rate follows intensity.
      if (this.burstPopsRemaining > 0) {
        if (--this.burstNextPopFrame <= 0) {
          const c = findFree(); if (c) spawnPop(c, eff);
          if (--this.burstPopsRemaining > 0)
            this.burstNextPopFrame = (sr * (0.015 + rnd() * 0.095)) | 0;
        }
      } else if (this.refractoryFrames > 0) {
        this.refractoryFrames--;
      } else if (boundedZero((sr / (0.8 + 3.4 * eff)) | 0)) {
        let n = 1;
        while (n < 5 && rnd() < 0.35) n++;                    // geometric cluster size
        const c = findFree();
        if (c) {
          spawnPop(c, eff);
          if (c.amp > 0.8 && n < 3) n = 3;                    // snaps clatter afterwards
        }
        this.burstPopsRemaining = n - 1;
        this.burstNextPopFrame = (sr * (0.015 + rnd() * 0.095)) | 0;
        // Quiet embers leave long gaps between pops; a blaze barely pauses.
        this.refractoryFrames = (sr * (0.05 + rnd() * 0.30) * (1.7 - eff)) | 0;
      }

      if (boundedZero((sr / (0.5 + 1.3 * eff)) | 0)) { const c = findFree(); if (c) spawnSizzle(c, eff); }
      if (boundedZero(sr * 12)) { const c = findFree(); if (c) spawnWhoosh(c); }

      let crackleL = 0, crackleR = 0;
      for (const c of voices) {
        if (c.framesLeft <= 0) continue;
        let voice;
        if (c.kind === 0) {
          const g = grains[c.grainIdx];
          const idx = c.grainPos | 0;
          const last = g.length - 1;
          if (idx >= last) { c.framesLeft = 0; continue; }
          const frac = c.grainPos - idx;
          voice = (g[idx] + (g[idx + 1] - g[idx]) * frac) * c.amp;
          c.grainPos += c.grainRate;
        } else {
          const cwhite = rnd() * 2 - 1;
          const input = cwhite * (1 - c.bqA2);
          const y = c.bqA1 * c.bqY1 - c.bqA2 * c.bqY2 + input;
          c.bqY2 = c.bqY1; c.bqY1 = y;
          voice = y * c.amp;
          if (c.flutterDepth > 0) {
            const lfo = c.flutterK * c.flutterY1 - c.flutterY2;
            c.flutterY2 = c.flutterY1; c.flutterY1 = lfo;
            voice *= 1 + c.flutterDepth * lfo;
          }
        }
        crackleL += voice * c.gl;
        crackleR += voice * c.gr;
        if (c.attackFramesLeft > 0) { c.amp += c.attackInc; c.attackFramesLeft--; }
        else { c.amp *= c.decayK; }
        c.framesLeft--;
      }

      const lfo = Math.sin(this.lfoPhase);
      this.lfoPhase += lfoInc; if (this.lfoPhase >= TWO_PI) this.lfoPhase -= TWO_PI;
      const breathe = 1 + LFO_DEPTH * lfo;

      let sL = (noiseFloor + crackleL * CRACKLE_LEVEL) * breathe;
      let sR = (noiseFloor + crackleR * CRACKLE_LEVEL) * breathe;
      if (sL > 1) sL = 1; else if (sL < -1) sL = -1;
      if (sR > 1) sR = 1; else if (sR < -1) sR = -1;
      outL[i] = sL;
      outR[i] = sR;

      // Logged for the fire: the flare envelope as it stands on this frame,
      // once every pushFrames of this mode's audio. The exemplar reads it
      // once a push; a block here is some fourteen times shorter, so the
      // readings are counted out in frames to keep its cadence. One thing is
      // not the exemplar's: it stamps a reading at the head of the push it
      // closes, 40 ms before the sample it was read on. Here the reading
      // carries its own frame, so every cue lies inside the block that posts
      // it and none reaches the page already in the past. On a lift that
      // moves over seconds the 40 ms cannot be seen.
      if (++this.pushPos >= this.pushFrames) {
        this.pushPos = 0;
        this.flaresHeard.push({ frame: i, env: this.flareEnv });
      }
    }
  }

  // ---- Dancing flames: the cues ----

  // One cue for the fire. frame is its offset into the current block; it
  // leaves as t, seconds on the context's clock, and f, the same instant as
  // an absolute sample frame (see process).
  cue(frame, kind, across, strength) {
    this.cues.push({ t: this.blockTime + frame / this.sr, kind: kind, across: across,
                     strength: strength, f: this.blockFrame + frame });
  }

  // cueSparks — turn what the synth just played into cues for the fire. Runs
  // once a block, after the fill; `played` is the synth that filled the block
  // ("KillerKard", "PcSpeaker", or "Off" for silence: sound off, or the
  // module-swap gap). See the note above the SPARK_* block for what each mode
  // cues, and AudioWorker::cueSparks, which this is a port of.
  cueSparks(played) {
    if (played === "KillerKard") {
      // The pops, one for one, and between them the flare-up's surge as the
      // fire's lift: a reading every push while it lasts, and once more at 0
      // when it has died, so the flames settle with it. The two logs are
      // walked together to keep the exemplar's order, a push's pops and then
      // its flare level. A new flare-up may begin before the last has been
      // cued out (it can start under 0.05, the cues run down to 0.02), so a
      // Flare cue is "the level is now this", never one of a counted pair.
      const pops = this.popsHeard, flares = this.flaresHeard;
      let p = 0;
      for (let r = 0; r <= flares.length; r++) {
        const upTo = r < flares.length ? flares[r].frame : Infinity;
        for (; p < pops.length && pops[p].frame <= upTo; p++) {
          this.cue(pops[p].frame, pops[p].snap ? CUE.SNAP : CUE.POP,
                   pops[p].across, Math.min(pops[p].amp, 1));
        }
        if (r === flares.length) break;
        const flare = flares[r].env > SPARK_FLARE_GONE
                    ? Math.min(flares[r].env / SPARK_FLARE_FULL, 1) : 0;
        if (flare > 0 || this.flareSent > 0) {
          this.cue(flares[r].frame, CUE.FLARE, 0.5, flare);
          this.flareSent = flare;
        }
      }
      pops.length = 0;
      flares.length = 0;
      return;
    }

    // Leaving KillerKard mid-flare, for the carols or for silence: let the
    // flames settle. If the page suspends the context before another block
    // runs (SOUND OFF does), this goes out with the first block after it
    // resumes; a 0 is always safe to show, and the page zeroes the lift
    // itself when sound goes off.
    if (this.flareSent > 0) {
      this.cue(0, CUE.FLARE, 0.5, 0);
      this.flareSent = 0;
    }

    const heard = this.notesHeard;
    // The song these notes belong to. A block never holds the notes of two
    // songs: fillNes stops at a song's end, and a block is far shorter than
    // a 16th.
    const song = this.songs[this.songIdx];
    if (played !== "PcSpeaker" || !song) { heard.length = 0; return; }

    // Notes are logged in play order, so every note starting on one 16th
    // sits together; walk them a 16th at a time.
    for (let a = 0; a < heard.length; ) {
      let b = a;
      while (b < heard.length && heard[b].frame === heard[a].frame) b++;

      // The tune: a smaller shower on every note of it, beat or not, placed
      // by its pitch within the tune's own range and sized by how loud and
      // how long the note is.
      for (let k = a; k < b; k++) {
        const n = heard[k];
        if (n.track !== this.melodyTrack) continue;
        const at = this.melodyHi > this.melodyLo
                 ? (n.pitch - this.melodyLo) / (this.melodyHi - this.melodyLo)
                 : 0.5;
        const loud     = n.wave === W.TRIANGLE ? 1 : n.volume / 15;
        const held     = Math.min(n.dur16, SPARK_TUNE_LONG_16THS) / SPARK_TUNE_LONG_16THS;
        const strength = loud * (SPARK_TUNE_FLOOR + (1 - SPARK_TUNE_FLOOR) * held);
        this.cue(n.frame, CUE.MELODY,
                 SPARK_EDGE + Math.max(0, Math.min(1, at)) * (1 - 2 * SPARK_EDGE),
                 strength);
      }

      const spot = beatSpot(song, heard[a].sixteenth);
      if (spot === SPOT.NONE) {
        a = b;                              // in a pickup or between beats: no beat burst
        continue;
      }

      let weight = 0;                       // how much of the band plays on this beat
      let bass   = false;
      for (let k = a; k < b; k++) {
        const n = heard[k];
        if (n.wave === W.NOISE) {
          weight += n.volume / 15;
          continue;
        }
        // The triangle has no volume control on the NES: it is always full.
        weight += n.wave === W.TRIANGLE ? 1 : n.volume / 15;
        if (n.wave === W.TRIANGLE) bass = true;
      }

      // The beat is the centerpiece: always mid-hearth, with the tune's
      // smaller showers dancing around it. (Placed by its lowest note, it
      // sat on the bass -- always low, so always far left.) An upbeat is
      // the same burst smaller, and never the bass's bigger one: the beat
      // stays the centerpiece and the upbeat only answers it.
      const upbeat   = spot === SPOT.UPBEAT;
      const strength = Math.min(weight / SPARK_BAND_WEIGHT, 1)
                     * (upbeat ? SPARK_UPBEAT_SCALE : 1);
      if (strength > 0) {
        this.cue(heard[a].frame, bass && !upbeat ? CUE.BASS : CUE.BEAT,
                 SPARK_BEAT_ACROSS, strength);
      }
      a = b;
    }
    heard.length = 0;
  }

  // Fill one block with whatever is sounding, and say which synth did it:
  // "KillerKard", "PcSpeaker", or "Off" for silence.
  render(out, frames) {
    const ch0 = out[0];

    // Module-swap gap: hold silence while a "load" is in progress. Whole-
    // block granularity (128 frames ≈ 3 ms) is well under the 250 ms feel.
    if (this.gapFrames > 0) {
      this.gapFrames -= frames;
      for (const c of out) c.fill(0);
      if (this.gapFrames <= 0) this.announcePlaying();
      return "Off";
    }

    if (this.mode === "KillerKard") {
      if (out.length > 1) {
        this.fillKillerKard(ch0, out[1], frames);
        for (let c = 2; c < out.length; c++) out[c].set(ch0);
      } else {
        // Mono sink: render stereo into a scratch right channel and downmix.
        if (!this.kkMono || this.kkMono.length < frames) this.kkMono = new Float32Array(frames);
        this.fillKillerKard(ch0, this.kkMono, frames);
        for (let i = 0; i < frames; i++) ch0[i] = (ch0[i] + this.kkMono[i]) * 0.5;
      }
      return "KillerKard";
    }

    if (this.mode === "PcSpeaker") this.fillNes(ch0, frames);
    else ch0.fill(0);

    for (let c = 1; c < out.length; c++) out[c].set(ch0);
    return this.mode === "PcSpeaker" ? "PcSpeaker" : "Off";
  }

  // Each block: render it, then tell the page what in it the fire should
  // dance to. The message, at most one a block and only when there is a cue:
  //
  //   { type: "cues", cues: [ { t, kind, across, strength, f }, ... ] }
  //
  //   t         when the cue's sample is rendered, in seconds on the
  //             AudioContext's clock: this block's currentTime plus the cue's
  //             frame offset into the block. No output latency is added; the
  //             page knows its own and adds it.
  //   kind      a CUE value, 0..5 (Pop, Beat, Bass, Melody, Snap, Flare).
  //   across    0 = the left of the hearth .. 1 = the right.
  //   strength  0..1.
  //   f         the same instant as an absolute sample frame (currentFrame
  //             plus the offset), so the library renderers can lay a cue on a
  //             rendered file's own timeline with no context clock at all.
  //
  // Those renderers (scripts/render-library-audio.mjs, render-kk-loop.mjs)
  // run this file under node with no AudioWorkletGlobalScope, so neither
  // global is there: the clock then falls back to the frames this processor
  // has itself rendered, counted from its first block.
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out.length) return true;
    const frames = out[0].length;

    this.blockFrame = typeof currentFrame === "number" ? currentFrame : this.framesOut;
    this.blockTime  = typeof currentTime === "number" ? currentTime : this.blockFrame / this.sr;

    this.cueSparks(this.render(out, frames));
    this.framesOut += frames;

    if (this.cues.length) {
      // A fresh list each time, never this one emptied: a stub port keeps
      // the very array it is handed.
      this.port.postMessage({ type: "cues", cues: this.cues });
      this.cues = [];
    }
    return true;
  }
}

registerProcessor("fireside-processor", FiresideProcessor);
