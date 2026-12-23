// Text drawing for pdf-lib that works in every language the site supports.
//
// pdf-lib's built-in Helvetica/Courier only cover Western European characters.
// When the text needs more, we embed Liberation (same metrics as Helvetica;
// Latin, Cyrillic, Greek, Vietnamese) and, for Chinese/Japanese, WenQuanYi.
// Fonts are chosen per character, so mixed-script lines render correctly.

import { StandardFonts } from "pdf-lib";
import { hasCJK, loadCJKFontBytes, fontkit } from "./_cjkfont.js";
import { readFont } from "./_platform.js";

const ROLES = {
  regular: { std: StandardFonts.Helvetica, file: "LiberationSans-Regular.ttf" },
  bold: { std: StandardFonts.HelveticaBold, file: "LiberationSans-Bold.ttf" },
  italic: { std: StandardFonts.HelveticaOblique, file: "LiberationSans-Italic.ttf" },
  boldItalic: { std: StandardFonts.HelveticaBoldOblique, file: "LiberationSans-BoldItalic.ttf" },
  mono: { std: StandardFonts.Courier, file: "LiberationMono-Regular.ttf" }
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
    this.chars = new Map(); // char -> { font, ch, width at size 1 }
  }
  // Which font draws `ch`, and how wide it is. Remembered per character, so
  // measuring megabytes of text stays fast.
  char(ch) {
    let c = this.chars.get(ch);
    if (!c) {
      const f = this.fonts.find((x) => x.has(ch.codePointAt(0)));
      const font = (f || this.fonts[0]).font;
      const shown = f ? ch : "?";
      c = { font, ch: shown, width: font.widthOfTextAtSize(shown, 1000) / 1000 };
      this.chars.set(ch, c);
    }
    return c;
  }
  runs(text) {
    const out = [];
    for (const ch of text) {
      const c = this.char(ch);
      const last = out[out.length - 1];
      if (last && last.font === c.font) {
        last.text += c.ch;
        last.width += c.width;
      } else out.push({ font: c.font, text: c.ch, width: c.width });
    }
    return out;
  }
  widthOfTextAtSize(text, size) {
    let w = 0;
    for (const ch of text) w += this.char(ch).width;
    return w * size;
  }
  draw(page, text, opts) {
    const angle = opts.angle || 0;
    const { angle: _omit, ...rest } = opts;
    let { x, y } = opts;
    for (const r of this.runs(text)) {
      page.drawText(r.text, { ...rest, x, y, font: r.font });
      const w = r.width * opts.size;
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
  const cjkBytes = hasCJK(text) ? await loadCJKFontBytes() : null;
  const cjk = cjkBytes ? await embed(cjkBytes) : null;
  for (const r of roles) faces[r] = new Face([await embed(await readFont(ROLES[r].file)), ...(cjk ? [cjk] : [])]);
  return faces;
}

// Split a word that is wider than `maxWidth` into pieces that fit.
export function breakWord(word, face, size, maxWidth) {
  const out = [];
  let cur = "";
  let used = 0;
  for (const c of word) {
    const w = face.widthOfTextAtSize(c, size);
    if (cur && used + w > maxWidth) {
      out.push(cur);
      cur = "";
      used = 0;
    }
    cur += c;
    used += w;
  }
  if (cur) out.push(cur);
  return out;
}
