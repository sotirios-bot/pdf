// Canvas support for Node, separate from _platform.js so that only the tools
// that draw ship the (large) native library. Browser counterpart:
// src/local/canvas.js.

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export async function getCanvas() {
  const lib = require("@napi-rs/canvas");
  // PDF.js draws paths, gradients and clipping through these browser classes;
  // without them parts of a page are silently skipped.
  globalThis.DOMMatrix ||= lib.DOMMatrix;
  globalThis.Path2D ||= lib.Path2D;
  return {
    create: (w, h) => lib.createCanvas(w, h),
    // quality: 0-100
    encode: async (canvas, mime, quality) => canvas.toBuffer(mime, quality),
    decode: (bytes) => lib.loadImage(Buffer.from(bytes)),
    pdfjsOptions: { useSystemFonts: false }
  };
}
