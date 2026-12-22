// Text drawing for pdf-lib that works in every language the site supports.
//
// pdf-lib's built-in Helvetica/Courier only cover Western European characters.
// When the text needs more, we embed Liberation (same metrics as Helvetica;
// Latin, Cyrillic, Greek, Vietnamese) and, for Chinese/Japanese, WenQuanYi.
// Fonts are chosen per character, so mixed-script lines render correctly.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { StandardFonts } from "pdf-lib";
import { hasCJK, loadCJKFontBytes, fontkit } from "./_cjkfont.js";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "_fonts");

const ROLES = {
  regular: { std: StandardFonts.Helvetica, load: () => readFileSync(join(DIR, "LiberationSans-Regular.ttf")) },
  bold: { std: StandardFonts.HelveticaBold, load: () => readFileSync(join(DIR, "LiberationSans-Bold.ttf")) },
  italic: { std: StandardFonts.HelveticaOblique, load: () => readFileSync(join(DIR, "LiberationSans-Italic.ttf")) },
  boldItalic: { std: StandardFonts.HelveticaBoldOblique, load: () => readFileSync(join(DIR, "LiberationSans-BoldItalic.ttf")) },
  mono: { std: StandardFonts.Courier, load: () => readFileSync(join(DIR, "LiberationMono-Regular.ttf")) }
};

// Expand tabs, drop control characters and zero-width marks fonts can't draw.
export function clean(s) {
  return String(s)
    .normalize("NFC")
    .replace(/\t/g, "    ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200d\u2060\ufe0e\ufe0f\ufeff]/g, "");
}

// Decode an uploaded text file: UTF-8 (with/without BOM), UTF-16, or the legacy
// Windows code pages Notepad still produces (1251 for Cyrillic, else 1252).
export function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder("utf-16be").decode(buffer);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch (_) {
    let high = 0;
    let letters = 0;
    for (const b of buffer) {
      if (b >= 0xc0) high++;
      if (b >= 0xc0 || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) letters++;
    }
    return new TextDecoder(high > letters * 0.4 ? "windows-1251" : "windows-1252").decode(buffer);
  }
}

class Face {
  constructor(fonts) {
    this.fonts = fonts; // [{ font, has(codePoint) }], in order of preference
  }
  runs(text) {
    const out = [];
    for (let ch of text) {
      let f = this.fonts.find((x) => x.has(ch.codePointAt(0)));
      if (!f) {
        f = this.fonts[0];
        ch = "?";
      }
      const last = out[out.length - 1];
      if (last && last.font === f.font) last.text += ch;
      else out.push({ font: f.font, text: ch });
    }
    return out;
  }
  widthOfTextAtSize(text, size) {
    return this.runs(text).reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);
  }
  draw(page, text, opts) {
    const angle = opts.angle || 0;
    const { angle: _omit, ...rest } = opts;
    let { x, y } = opts;
    for (const r of this.runs(text)) {
      page.drawText(r.text, { ...rest, x, y, font: r.font });
      const w = r.font.widthOfTextAtSize(r.text, opts.size);
      x += w * Math.cos(angle);
      y += w * Math.sin(angle);
    }
  }
}

const isLatin1 = (cp) => (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff);

// Embed what `text` needs for each role; returns { role: Face }.
export async function embedFaces(pdf, text, roles = ["regular"]) {
  const faces = {};
  const simple = [...clean(text.replace(/[\r\n]/g, ""))].every((c) => isLatin1(c.codePointAt(0)));
  if (simple) {
    for (const r of roles) faces[r] = new Face([{ font: await pdf.embedFont(ROLES[r].std), has: isLatin1 }]);
    return faces;
  }
  pdf.registerFontkit(fontkit);
  const embed = async (bytes) => {
    const covered = new Set(fontkit.create(bytes).characterSet);
    return { font: await pdf.embedFont(bytes, { subset: true }), has: (cp) => covered.has(cp) };
  };
  const cjkBytes = hasCJK(text) ? loadCJKFontBytes() : null;
  const cjk = cjkBytes ? await embed(cjkBytes) : null;
  for (const r of roles) faces[r] = new Face([await embed(ROLES[r].load()), ...(cjk ? [cjk] : [])]);
  return faces;
}

// Split a word that is wider than `maxWidth` into pieces that fit.
export function breakWord(word, face, size, maxWidth) {
  const out = [];
  let cur = "";
  for (const c of word) {
    if (cur && face.widthOfTextAtSize(cur + c, size) > maxWidth) {
      out.push(cur);
      cur = "";
    }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}
