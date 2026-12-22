// Consolidated serverless endpoint for single-file PDF edit operations, so the
// deployment stays under the platform's per-deployment function limit.
// Dispatches on ?op=  — rotate | flatten | delete | compress | extract |
// watermark | pagenum.
// The browser POSTs the raw PDF bytes; op-specific params come as query params:
//   /api/edit?op=rotate&angle=90
//   /api/edit?op=delete&pages=2,5-7
//   /api/edit?op=extract&pages=1,4,8-10
//   /api/edit?op=watermark&text=CONFIDENTIAL
//   /api/edit?op=flatten
//   /api/edit?op=compress
//   /api/edit?op=pagenum

import { PDFDocument, degrees, radians, rgb } from "pdf-lib";
import { AppError, openPdf, sendError, sendFile } from "./_common.js";
import { clean, embedFaces } from "./_text.js";

export const config = { api: { bodyParser: false } };

const MAX_BYTES = 20 * 1024 * 1024; // 20 MB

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

// ----- rotate -----
export async function rotatePdf(buffer, angleRaw) {
  const angle = parseInt(String(angleRaw), 10);
  if (![90, 180, 270].includes(angle)) throw new Error("BAD_ANGLE");
  const doc = await openPdf(buffer);
  for (const page of doc.getPages()) {
    const current = page.getRotation().angle || 0;
    page.setRotation(degrees((current + angle) % 360));
  }
  return Buffer.from(await doc.save());
}

// ----- flatten -----
export async function flattenPdf(buffer) {
  const doc = await openPdf(buffer);
  try {
    const form = doc.getForm();
    try {
      form.updateFieldAppearances();
    } catch (_) {
      /* some fonts can't be refreshed; flatten with existing appearances */
    }
    form.flatten();
  } catch (_) {
    /* no AcroForm (or an unflattenable one) — return the document re-saved */
  }
  return Buffer.from(await doc.save());
}

// ----- compress -----
export async function compressPdf(buffer) {
  const doc = await openPdf(buffer, { updateMetadata: false });
  const out = await doc.save({ useObjectStreams: true });
  return Buffer.from(out.length < buffer.length ? out : buffer);
}

// ----- delete pages -----
// Parse "2, 5-7, 10" into a Set of 1-based page numbers.
export function parsePages(spec) {
  const set = new Set();
  for (const part of String(spec || "").normalize("NFKC").replace(/[\u2010-\u2015]/g, "-").split(/[,;\u3001]/)) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      let a = parseInt(m[1], 10);
      let b = parseInt(m[2], 10);
      if (a > b) [a, b] = [b, a];
      b = Math.min(b, a + 9999); // a typo like 1-999999999 must not hang us
      for (let i = a; i <= b; i++) set.add(i);
    } else if (/^\d+$/.test(t)) {
      set.add(parseInt(t, 10));
    }
  }
  return set;
}
export async function deletePages(buffer, spec) {
  const toRemove = parsePages(spec);
  if (toRemove.size === 0) throw new AppError("BAD_PAGES");
  const doc = await openPdf(buffer);
  const count = doc.getPageCount();
  const remaining = [];
  for (let i = 1; i <= count; i++) if (!toRemove.has(i)) remaining.push(i);
  if (remaining.length === count) throw new AppError("BAD_PAGES"); // none within range
  if (remaining.length === 0) throw new AppError("ALL_PAGES");
  for (let i = count; i >= 1; i--) if (toRemove.has(i)) doc.removePage(i - 1);
  return Buffer.from(await doc.save());
}

// ----- extract pages (keep only the selected pages, in document order) -----
export async function extractPages(buffer, spec) {
  const keep = parsePages(spec);
  if (keep.size === 0) throw new AppError("BAD_PAGES");
  const src = await openPdf(buffer);
  const count = src.getPageCount();
  const indices = [];
  for (let i = 1; i <= count; i++) if (keep.has(i)) indices.push(i - 1);
  if (indices.length === 0) throw new AppError("BAD_PAGES"); // none within range
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  copied.forEach((p) => out.addPage(p));
  return Buffer.from(await out.save());
}

// Pages can carry a /Rotate flag (common in scans and phone photos), so what the
// reader sees is turned relative to the page's own coordinates. These map a
// point in the upright, as-displayed page to page coordinates.
function displayFrame(page) {
  const box = page.getCropBox();
  const turn = (((page.getRotation().angle || 0) % 360) + 360) % 360;
  const sideways = turn === 90 || turn === 270;
  const width = sideways ? box.height : box.width;
  const height = sideways ? box.width : box.height;
  const toPage = (u, v) => {
    if (turn === 90) return { x: box.x + box.width - v, y: box.y + u };
    if (turn === 180) return { x: box.x + box.width - u, y: box.y + box.height - v };
    if (turn === 270) return { x: box.x + v, y: box.y + box.height - u };
    return { x: box.x + u, y: box.y + v };
  };
  return { width, height, toPage, turn: (turn * Math.PI) / 180 };
}

// ----- watermark (diagonal, centered, semi-transparent text on every page) -----
export async function watermarkPdf(buffer, textRaw) {
  const text = clean(textRaw || "").trim();
  if (!text) throw new Error("NO_TEXT");
  const doc = await openPdf(buffer);
  const { regular: font } = await embedFaces(doc, text);

  for (const page of doc.getPages()) {
    const { width, height, toPage, turn } = displayFrame(page);
    const angle = Math.atan2(height, width); // bottom-left → top-right diagonal
    const diag = Math.hypot(width, height);
    // Scale the text to span ~60% of the page diagonal.
    const baseW = Math.max(font.widthOfTextAtSize(text, 48), 1);
    const size = Math.max(12, Math.min(140, (48 * diag * 0.6) / baseW));
    const w = font.widthOfTextAtSize(text, size);
    // Anchor so the text is centered on the page center.
    const at = toPage(
      width / 2 - (w / 2) * Math.cos(angle) + size * 0.35 * Math.sin(angle),
      height / 2 - (w / 2) * Math.sin(angle) - size * 0.35 * Math.cos(angle)
    );
    font.draw(page, text, {
      ...at, size, angle: angle + turn,
      color: rgb(0.5, 0.5, 0.5),
      opacity: 0.3,
      rotate: radians(angle + turn)
    });
  }
  return Buffer.from(await doc.save());
}

// ----- add page numbers (bottom-center, "n / total") -----
export async function addPageNumbers(buffer) {
  const doc = await openPdf(buffer);
  const pages = doc.getPages();
  const { regular: font } = await embedFaces(doc, "0123456789 /");
  const size = 10;
  pages.forEach((page, i) => {
    const { width, toPage, turn } = displayFrame(page);
    const label = `${i + 1} / ${pages.length}`;
    const at = toPage((width - font.widthOfTextAtSize(label, size)) / 2, 24);
    font.draw(page, label, { ...at, size, angle: turn, rotate: radians(turn), color: rgb(0.3, 0.3, 0.3) });
  });
  return Buffer.from(await doc.save());
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const params = new URL(req.url, "http://x").searchParams;
  const op = params.get("op") || "";
  if (!["rotate", "flatten", "compress", "delete", "extract", "watermark", "pagenum"].includes(op)) {
    res.status(400).json({ error: "Unknown operation" });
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
    let out;
    if (op === "rotate") out = await rotatePdf(buffer, params.get("angle") || "");
    else if (op === "flatten") out = await flattenPdf(buffer);
    else if (op === "compress") out = await compressPdf(buffer);
    else if (op === "extract") out = await extractPages(buffer, params.get("pages") || "");
    else if (op === "watermark") out = await watermarkPdf(buffer, params.get("text") || "");
    else if (op === "pagenum") out = await addPageNumbers(buffer);
    else out = await deletePages(buffer, params.get("pages") || "");

    const name = { rotate: "rotated", flatten: "flattened", compress: "compressed", delete: "edited", extract: "extracted", watermark: "watermarked", pagenum: "numbered" }[op];
    await sendFile(res, "application/pdf", `${name}.pdf`, out);
  } catch (err) {
    if (sendError(res, err)) return;
    if (err.message === "BAD_ANGLE") {
      res.status(400).json({ error: "Enter a rotation of 90, 180, or 270 degrees." });
      return;
    }
    if (err.message === "NO_TEXT") {
      res.status(400).json({ error: "Enter the watermark text." });
      return;
    }
    console.error(`Edit op '${op}' failed:`, err);
    res.status(500).json({ error: "Failed. Make sure the file is a valid PDF." });
  }
}
