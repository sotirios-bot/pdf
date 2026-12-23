// What the tools need from their surroundings, for Node. The same tools also
// run in the visitor's browser for files too big to upload; the browser build
// swaps this file for src/local/platform.js, which has the same exports.

import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "_fonts");

export const readFont = (file) => readFile(path.join(FONT_DIR, file));

export async function getPdfjs() {
  const pdfjs = require("pdfjs-dist/legacy/build/pdf.js");
  // PDF.js otherwise loads its worker through eval("require"), which bundlers
  // can't see; requiring it here guarantees it ships with the function.
  globalThis.pdfjsWorker ||= require("pdfjs-dist/legacy/build/pdf.worker.js");
  const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
  return { pdfjs, assets: root + "/" };
}
