// Local build for the public PWA.
//
// The site is served straight from this repo's root by GitHub Pages, so any
// readable module committed here is also readable at firesideterminal.online.
// To make the deployed app harder to analyze, the readable ES-module source in
// js/ is bundled into one minified, name-mangled file and ONLY that output is
// committed and served; js/ itself is git-ignored (kept in step with the app
// via the usual copy/generate workflow — it is a build input, not a deliverable
// of this repo). See README.md.
//
// Outputs (committed, served):
//   build/app.js     — the whole js/main.js module graph, bundled + minified
//   build/worklet.js — js/audio/fireside-processor.js, minified (loaded by URL,
//                      not imported, so it is a separate entry point)
//
// Run with:  npm run build   (needs `npm install` once for esbuild)

import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";

const shared = {
  bundle:        true,
  minify:        true,
  format:        "esm",
  target:        ["es2020"],
  legalComments: "none",
};

// The main module graph. One self-contained ES module; index.html loads it with
// <script type="module" src="build/app.js">.
await build({ ...shared, entryPoints: ["js/main.js"], outfile: "build/app.js" });

// The AudioWorklet processor. It imports nothing and is handed to addModule() as
// a URL at runtime, so it cannot ride in the main bundle — it is its own entry.
await build({ ...shared, entryPoints: ["js/audio/fireside-processor.js"], outfile: "build/worklet.js" });

// audio.js passes the worklet's path to addModule() as a string literal, which
// survives minification unchanged. js/ is no longer served, so repoint it at the
// built worklet. Fail loudly if that literal ever moves, rather than ship a
// silent-no-sound build.
const APP  = "build/app.js";
const FROM = "js/audio/fireside-processor.js";
const TO   = "build/worklet.js";

let app = await readFile(APP, "utf8");
if (!app.includes(FROM)) {
  throw new Error(`addModule path "${FROM}" not found in ${APP} — did the worklet load change?`);
}
app = app.split(FROM).join(TO);
await writeFile(APP, app);

console.log("built build/app.js + build/worklet.js");
