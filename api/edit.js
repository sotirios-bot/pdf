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
//   /api/edit?op=compress[&target=100]   (target size in KB)
//   /api/edit?op=pagenum

import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFStream, concatTransformationMatrix, degrees, drawObject,
  popGraphicsState, pushGraphicsState, radians, rgb
} from "pdf-lib";
import { AppError, openPdf, sendError, sendFile } from "./_common.js";
import { compressImages, compressToSize } from "./_compress.js";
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
  return await doc.save();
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
  for (const page of doc.getPages()) flattenAnnotations(page);
  return await doc.save();
}

// Draws highlights, stamps, drawings etc. into the page and removes the
// annotation. Left alone: links, form fields that couldn't be flattened, notes
// and attachments (their content would be lost), and anything without a
// ready-made appearance to draw.
const KEEP = ["Link", "Widget", "Text", "FileAttachment", "Popup"].map((n) => PDFName.of(n));
function flattenAnnotations(page) {
  const annots = page.node.Annots();
  if (!annots) return;
  const name = (n) => PDFName.of(n);
  const numbers = (arr) => arr.asArray().map((_, i) => arr.lookup(i, PDFNumber).asNumber());
  const drawn = [];
  const gone = new Set();
  for (let i = 0; i < annots.size(); i++) {
    try {
      const annot = annots.lookup(i, PDFDict);
      const flags = annot.lookup(name("F"));
      if (KEEP.includes(annot.lookup(name("Subtype"))) || (flags instanceof PDFNumber && flags.asNumber() & 0x22)) continue;
      const states = annot.lookup(name("AP"), PDFDict);
      let ref = states.get(name("N"));
      let form = states.lookup(name("N"));
      if (form instanceof PDFDict) {
        const state = annot.lookup(name("AS"), PDFName);
        ref = form.get(state);
        form = form.lookup(state);
      }
      if (!(form instanceof PDFStream)) continue;
      // PDF spec 12.5.5: fit the appearance's transformed box into the rectangle.
      const [bx0, by0, bx1, by1] = numbers(form.dict.lookup(name("BBox"), PDFArray));
      const matrix = form.dict.lookup(name("Matrix"));
      const [a, b, c, d, e, f] = matrix instanceof PDFArray ? numbers(matrix) : [1, 0, 0, 1, 0, 0];
      const corners = [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
      const [xs, ys] = [corners.map((p) => p[0]), corners.map((p) => p[1])];
      const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
      const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
      const [rx0, ry0, rx1, ry1] = numbers(annot.lookup(name("Rect"), PDFArray));
      const sx = w ? Math.abs(rx1 - rx0) / w : 1;
      const sy = h ? Math.abs(ry1 - ry0) / h : 1;
      form.dict.set(name("Type"), name("XObject"));
      form.dict.set(name("Subtype"), name("Form"));
      const key = page.node.newXObject("Annot", ref);
      drawn.push(
        pushGraphicsState(),
        concatTransformationMatrix(sx, 0, 0, sy, Math.min(rx0, rx1) - x0 * sx, Math.min(ry0, ry1) - y0 * sy),
        drawObject(key),
        popGraphicsState()
      );
      gone.add(annots.get(i));
      if (annot.has(name("Popup"))) gone.add(annot.get(name("Popup")));
    } catch (_) {
      /* malformed annotation: leave it as it is */
    }
  }
  if (!drawn.length) return;
  // Undo whatever the page's own content did to the coordinate system first.
  const { context } = page.doc;
  page.node.wrapContentStreams(
    context.register(context.contentStream([pushGraphicsState()])),
    context.register(context.contentStream([popGraphicsState()]))
  );
  page.pushOperators(...drawn);
  const kept = annots.asArray().filter((r) => !gone.has(r));
  page.node.set(name("Annots"), context.obj(kept));
}

// ----- compress -----
export async function compressPdf(buffer, target) {
  const kb = Number(target);
  // KB as 1000 bytes, so the result passes upload forms that count either way.
  if (kb >= 10) return compressToSize(buffer, kb * 1000);
  const out = await compressImages(buffer);
  return out.length < buffer.length ? out : buffer;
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
  return await doc.save();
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
  return await out.save();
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
  return await doc.save();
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
  return await doc.save();
}

// Every operation takes at most one parameter.
const OPS = {
  rotate: { param: "angle", file: "rotated", run: rotatePdf },
  flatten: { file: "flattened", run: flattenPdf },
  compress: { param: "target", file: "compressed", run: compressPdf },
  delete: { param: "pages", file: "edited", run: deletePages },
  extract: { param: "pages", file: "extracted", run: extractPages },
  watermark: { param: "text", file: "watermarked", run: watermarkPdf },
  pagenum: { file: "numbered", run: addPageNumbers }
};
export const runEdit = (op, buffer, param) => OPS[op].run(buffer, param || "");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const params = new URL(req.url, "http://x").searchParams;
  const op = params.get("op") || "";
  if (!Object.hasOwn(OPS, op)) {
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
    const out = await runEdit(op, buffer, params.get(OPS[op].param));
    await sendFile(res, "application/pdf", `${OPS[op].file}.pdf`, out);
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
