// Shared CJK-font helper for the text-to-pdf and md-to-pdf serverless
// functions. pdf-lib's StandardFonts (Helvetica/Courier) use WinAnsi and
// cannot draw CJK, so when uploaded text contains Chinese/Japanese
// characters we embed WenQuanYi Zen Hei (see _fonts/README.md) instead.
//
// The font read is wrapped so a bundling/path problem degrades gracefully:
// loadCJKFontBytes() returns null and the caller falls back to Helvetica
// (CJK then shows as "?"), rather than the endpoint failing.

import fontkit from "@pdf-lib/fontkit";
import { readFont } from "./_platform.js";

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

let cache; // undefined = not tried, null = failed, bytes = loaded
export async function loadCJKFontBytes() {
  if (cache === undefined) {
    try {
      cache = await readFont("wqy-zenhei-cjk.ttf");
    } catch (err) {
      console.error("CJK font unavailable, falling back to Helvetica:", err.message);
      cache = null;
    }
  }
  return cache;
}

export { fontkit };
