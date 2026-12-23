// Serverless endpoint: plain text (raw request body) -> PDF.
//
// Deployed on Vercel as /api/text-to-pdf. The browser POSTs the raw .txt bytes
// (UTF-8). We lay the text onto A4 pages with pdf-lib, word-wrapping each line
// to the page width and paginating as needed.

import { PDFDocument, rgb } from "pdf-lib";
import { sendFile } from "./_common.js";
import { breakWord, clean, decodeText, embedFaces } from "./_text.js";

export const config = { api: { bodyParser: false } };

const MAX_BYTES = 20 * 1024 * 1024; // 20 MB
const PAGE = { w: 595.28, h: 841.89 }; // A4 points
const MARGIN = 56;
const FONT_SIZE = 11;
const LINE_HEIGHT = FONT_SIZE * 1.45;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BYTES) {
        reject(new Error("FILE_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Wrap a single logical line to fit `maxWidth` at the given font/size.
function wrapLine(line, font, size, maxWidth) {
  const space = font.widthOfTextAtSize(" ", size);
  const lines = [];
  let cur = null; // text of the line being filled, null when none
  let used = 0;
  for (const word of line.split(" ")) {
    const w = font.widthOfTextAtSize(word, size);
    if (cur !== null && used + space + w <= maxWidth) {
      cur += " " + word;
      used += space + w;
      continue;
    }
    if (cur !== null) lines.push(cur);
    // A word wider than the page (long URL, Chinese sentence) is hard-broken.
    const pieces = w > maxWidth ? breakWord(word, font, size, maxWidth) : [word];
    cur = pieces.pop();
    used = pieces.length ? font.widthOfTextAtSize(cur, size) : w;
    lines.push(...pieces);
  }
  lines.push(cur);
  return lines;
}

// Core conversion, exported for testing. Returns a PDF Buffer.
// Throws Error("EMPTY") when the input has no text.
export async function textToPdf(buffer) {
  const raw = decodeText(buffer);
  if (!raw.trim()) throw new Error("EMPTY");

  const pdf = await PDFDocument.create();

  const { regular: font } = await embedFaces(pdf, raw);

  const maxWidth = PAGE.w - MARGIN * 2;

  let page = pdf.addPage([PAGE.w, PAGE.h]);
  let y = PAGE.h - MARGIN;

  const inputLines = raw.replace(/\r\n?/g, "\n").split("\n");
  for (const inputLine of inputLines) {
    const wrapped = wrapLine(clean(inputLine), font, FONT_SIZE, maxWidth);
    for (const wl of wrapped) {
      if (y - LINE_HEIGHT < MARGIN) {
        page = pdf.addPage([PAGE.w, PAGE.h]);
        y = PAGE.h - MARGIN;
      }
      if (wl) {
        font.draw(page, wl, { x: MARGIN, y: y - FONT_SIZE, size: FONT_SIZE, color: rgb(0.1, 0.1, 0.1) });
      }
      y -= LINE_HEIGHT;
    }
  }

  return await pdf.save();
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  let buffer;
  try {
    buffer = await readBody(req);
  } catch (err) {
    const code = err.message === "FILE_TOO_LARGE" ? 413 : 400;
    res.status(code).json({ error: err.message });
    return;
  }
  if (!buffer || buffer.length === 0) {
    res.status(400).json({ error: "Empty body" });
    return;
  }

  try {
    const out = await textToPdf(buffer);
    await sendFile(res, "application/pdf", "converted.pdf", out);
  } catch (err) {
    if (err.message === "EMPTY") {
      res.status(400).json({ error: "The text file is empty." });
      return;
    }
    console.error("Text→PDF failed:", err);
    res.status(500).json({ error: "Conversion failed." });
  }
}
