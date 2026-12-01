// Shared CJK-font helper for the text-to-pdf and md-to-pdf serverless
// functions. pdf-lib's StandardFonts (Helvetica/Courier) use WinAnsi and
// cannot draw CJK, so when uploaded text contains Chinese/Japanese
// characters we embed WenQuanYi Zen Hei (see _fonts/README.md) instead.
//
// The font read is wrapped so a bundling/path problem degrades gracefully:
// loadCJKFontBytes() returns null and the caller falls back to Helvetica
// (CJK then shows as "?"), rather than the endpoint failing.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import fontkit from "@pdf-lib/fontkit";

// Unicode ranges that WenQuanYi covers and that we treat as "needs CJK font".
// Kept in sync with the subset ranges in _fonts/README.md.
export const CJK_CLASS =
  "⺀-⿟　-〿぀-ヿ㄀-ㄯ㆐-㆟" +
  "ㆠ-ㆿ㇀-㇯㈀-㏿㐀-䶿一-鿿" +
  "豈-﫿︰-﹏＀-￯";

const CJK_RE = new RegExp("[" + CJK_CLASS + "]", "u");

// True when the string contains any character that Helvetica can't render.
export function hasCJK(s) {
  return CJK_RE.test(String(s));
}

const FONT_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "_fonts",
  "wqy-zenhei-cjk.ttf"
);

let cache; // undefined = not tried, null = failed, Buffer = loaded
export function loadCJKFontBytes() {
  if (cache === undefined) {
    try {
      cache = readFileSync(FONT_PATH);
    } catch (err) {
      console.error("CJK font unavailable, falling back to Helvetica:", err.message);
      cache = null;
    }
  }
  return cache;
}

export { fontkit };
