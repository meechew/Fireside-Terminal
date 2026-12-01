// deck.js — the order the carols play in: a shuffled deck (PLAN-1.2.0.md
// section 8). This is the PAGE's copy, for anything that runs on the main
// thread: today that is Samsung's FileAudioEngine (audio-files.js), which
// picks which MP3 to stream.
//
// THREE COPIES, ONE DECK. src/Sound/SongDeck.hpp (the Qt exemplar) is the
// original, and the two on the web are ports of it, line for line:
//   src/Sound/SongDeck.hpp                 the original; change it first
//   app/js/audio/fireside-processor.js     the worklet's copy. A worklet is a
//                                          classic script and cannot import,
//                                          so the deck is written out inside
//                                          that file
//   app/js/deck.js                         this one
// Everything between the two "SongDeck:" marker lines below is the SAME TEXT
// in both web files, comments included: change one, paste it over the other,
// and bring both back to the exemplar. Nothing links them, so a drift between
// the two would mean Samsung shuffling by different rules than LG.
//
// That shared text has to parse on the oldest engine either file meets: the
// worklet is embedded verbatim for LG, never passed through esbuild, so it is
// hand-written for Chromium 68 (webOS 5), and this module also loads as it
// stands on Tizen 5.5 (Chromium 69). So: no class fields, no static members,
// no private names, no optional chaining, no ??. That is why the two
// constants sit outside the class.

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

export { SongDeck, DECK_NONE, DECK_HISTORY_MAX };
