// Consolidated serverless endpoint for the "new" v2 tools, kept as a single
// function so the deployment stays under the platform's per-deployment limit.
// Dispatches on ?op= — pdf-to-jpg | pdf-to-png | extract-images | protect | unlock
//
// Input: the browser POSTs the raw file bytes (single file). For protect/unlock
// the password is sent in the `x-pdf-password` header (never the URL/query, so
// it does not land in access logs).
//
// Output:
//   pdf-to-jpg / pdf-to-png / extract-images -> a ZIP (application/zip)
//   protect / unlock                         -> a PDF (application/pdf)
//
// Heavy dependencies are require()d lazily inside each op, so a cold start only
// loads what that request needs.

import { createRequire } from "node:module";
import { AppError, openPdf, openPdfjs, sendError, sendFile } from "./_common.js";

const require = createRequire(import.meta.url);

export const config = { api: { bodyParser: false } };

const MAX_BYTES = 20 * 1024 * 1024; // 20 MB
const RENDER_SCALE = 2; // 144 DPI, a good quality/size balance
const MAX_PIXELS = 24e6;
const JPEG_QUALITY = 90; // @napi-rs/canvas expects 0-100, not 0-1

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

// PDF.js draws paths, gradients and clipping through these browser classes; Node
// has neither, and without them parts of a page are silently skipped.
function installCanvasGlobals() {
  const canvas = require("@napi-rs/canvas");
  globalThis.DOMMatrix ||= canvas.DOMMatrix;
  globalThis.Path2D ||= canvas.Path2D;
}

function makeCanvasFactory() {
  const { createCanvas } = require("@napi-rs/canvas");
  return {
    createCanvas,
    create(w, h) {
      const canvas = createCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
      return { canvas, context: canvas.getContext("2d") };
    },
    reset(cc, w, h) {
      cc.canvas.width = Math.max(1, Math.ceil(w));
      cc.canvas.height = Math.max(1, Math.ceil(h));
    },
    destroy(cc) {
      cc.canvas.width = 0;
      cc.canvas.height = 0;
    }
  };
}

// ----- pdf-to-jpg / pdf-to-png -----
async function rasterize(buffer, format /* "png" | "jpeg" */) {
  installCanvasGlobals();
  const JSZip = require("jszip");
  const cf = makeCanvasFactory();
  const pdf = await openPdfjs(buffer, { canvasFactory: cf, useSystemFonts: false });

  const n = pdf.numPages;
  if (!n) throw new AppError("NOT_PDF");

  const zip = new JSZip();
  const ext = format === "jpeg" ? "jpg" : "png";
  const mime = format === "jpeg" ? "image/jpeg" : "image/png";
  const pad = String(n).length;

  for (let i = 1; i <= n; i++) {
    const page = await pdf.getPage(i);
    // Poster-size pages would exhaust the function's memory at full scale.
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(RENDER_SCALE, Math.sqrt(MAX_PIXELS / (base.width * base.height)));
    const vp = page.getViewport({ scale });
    const cc = cf.create(vp.width, vp.height);
    // White background for JPEG (no alpha) and for transparent PDFs.
    cc.context.fillStyle = "#ffffff";
    cc.context.fillRect(0, 0, cc.canvas.width, cc.canvas.height);
    await page.render({ canvasContext: cc.context, viewport: vp, canvasFactory: cf }).promise;
    const out = format === "jpeg" ? cc.canvas.toBuffer(mime, JPEG_QUALITY) : cc.canvas.toBuffer(mime);
    cf.destroy(cc);
    page.cleanup();
    zip.file(`page-${String(i).padStart(pad, "0")}.${ext}`, out);
  }
  await pdf.cleanup();
  return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

// ----- extract-images -----
// Plain JPEG streams are copied out untouched (original quality). Every other
// kind (Flate, indexed, ICC, CMYK, fax, JPEG 2000, transparent ...) is placed
// alone on a temporary page at its native pixel size and rendered to PNG, so
// whatever a PDF reader can show, we can extract.
async function extractImages(buffer) {
  const { PDFName, PDFNumber, PDFRawStream, PDFBool } = require("pdf-lib");
  const doc = await openPdf(buffer, { updateMetadata: false });
  const name = (n) => PDFName.of(n);
  const originalPages = doc.getPageCount();

  const images = [];
  const masks = new Set(); // transparency masks aren't pictures in their own right
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.lookup(name("Subtype")) !== name("Image")) continue;
    for (const key of ["SMask", "Mask"]) if (obj.dict.has(name(key))) masks.add(String(obj.dict.get(name(key))));
    if (obj.dict.lookup(name("ImageMask")) !== PDFBool.True) images.push({ ref, obj });
  }

  const files = [];
  const toRender = [];
  for (const { ref, obj } of images) {
    if (masks.has(String(ref))) continue;
    const dict = obj.dict;
    const filter = String(dict.lookup(name("Filter")) || "").replace(/[[\]\s]/g, "");
    const colorSpace = String(dict.lookup(name("ColorSpace")) || "");
    // Transparent, CMYK or remapped JPEGs would look wrong copied out raw.
    const plain = !dict.has(name("SMask")) && !dict.has(name("Decode")) && !/CMYK|Separation|DeviceN|Indexed/.test(colorSpace);
    if (filter === "/DCTDecode" && plain) {
      files.push({ ext: "jpg", data: obj.getContents() });
      continue;
    }
    const w = dict.lookup(name("Width"));
    const h = dict.lookup(name("Height"));
    if (!(w instanceof PDFNumber) || !(h instanceof PDFNumber)) continue;
    const [width, height] = [w.asNumber(), h.asNumber()];
    if (width < 1 || height < 1) continue;
    const page = doc.addPage([width, height]);
    page.node.set(name("Resources"), doc.context.obj({ XObject: { Im0: ref } }));
    page.node.set(name("Contents"), doc.context.register(doc.context.stream(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`)));
    const file = { ext: "png", data: null };
    files.push(file);
    toRender.push({ file, width, height, page: originalPages + toRender.length + 1 });
  }

  if (toRender.length) {
    installCanvasGlobals();
    const cf = makeCanvasFactory();
    const pdf = await openPdfjs(Buffer.from(await doc.save()), { canvasFactory: cf });
    for (const { file, width, height, page: n } of toRender) {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: Math.min(1, Math.sqrt(MAX_PIXELS / (width * height))) });
      const cc = cf.create(viewport.width, viewport.height);
      await page.render({ canvasContext: cc.context, viewport, canvasFactory: cf, background: "rgba(0,0,0,0)" }).promise;
      file.data = cc.canvas.toBuffer("image/png");
      cf.destroy(cc);
      page.cleanup();
    }
  }

  if (!files.length) throw new AppError("NO_IMAGES");
  const JSZip = require("jszip");
  const zip = new JSZip();
  files.forEach((f, i) => zip.file(`image-${String(i + 1).padStart(3, "0")}.${f.ext}`, f.data));
  return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

// ----- protect (encrypt) -----
async function protectPdf(buffer, password) {
  if (!password) throw new AppError("NO_PASSWORD");
  // Readers disagree on how to encode other characters, so such a password
  // could lock the owner out of their own file.
  if (!/^[\x20-\x7e]{1,32}$/.test(password)) throw new AppError("PASSWORD_CHARS");
  await openPdf(buffer); // rejects damaged or already-protected files
  const cantoo = require("@cantoo/pdf-lib");
  const doc = await cantoo.PDFDocument.load(buffer);
  // The library picks the cipher from the PDF version, which would give older
  // files 40-bit RC4. Force AES-128, which every reader opens.
  doc.context.header = cantoo.PDFHeader.forVersion(1, 7);
  await doc.encrypt({
    userPassword: password,
    ownerPassword: password,
    // Whoever has the password may do everything; it only guards opening.
    permissions: {
      printing: "highResolution", modifying: true, copying: true, annotating: true,
      fillingForms: true, contentAccessibility: true, documentAssembly: true
    }
  });
  return Buffer.from(await doc.save());
}

// Newer files hold the password as UTF-8 bytes; this gives them in the
// one-char-per-byte form the library consumes.
const utf8Bytes = (s) => Buffer.from(s, "utf8").toString("latin1");

// ----- unlock (decrypt) -----
async function unlockPdf(buffer, password) {
  if (!password) throw new AppError("NO_PASSWORD");
  let encrypted = false;
  try {
    await openPdf(buffer);
  } catch (err) {
    if (err.code !== "LOCKED") throw err;
    encrypted = true;
  }
  if (!encrypted) throw new AppError("NOT_ENCRYPTED");
  const cantoo = require("@cantoo/pdf-lib");
  for (const candidate of new Set([password, utf8Bytes(password)])) {
    let doc;
    try {
      doc = await cantoo.PDFDocument.load(buffer, { password: candidate });
    } catch (_) {
      continue;
    }
    return Buffer.from(await doc.save());
  }
  throw new AppError("WRONG_PASSWORD");
}

const OPS = ["pdf-to-jpg", "pdf-to-png", "extract-images", "protect", "unlock"];

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const params = new URL(req.url, "http://x").searchParams;
  const op = params.get("op") || "";
  if (!OPS.includes(op)) {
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

  let password = String(req.headers["x-pdf-password"] || "");
  try {
    password = decodeURIComponent(password);
  } catch (_) {
    /* sent unencoded — use as is */
  }

  try {
    const [type, name, out] =
      op === "protect" ? ["application/pdf", "protected.pdf", await protectPdf(buffer, password)]
      : op === "unlock" ? ["application/pdf", "unlocked.pdf", await unlockPdf(buffer, password)]
      : op === "extract-images" ? ["application/zip", "images.zip", await extractImages(buffer)]
      : ["application/zip", "images.zip", await rasterize(buffer, op === "pdf-to-jpg" ? "jpeg" : "png")];
    await sendFile(res, type, name, out);
  } catch (err) {
    if (sendError(res, err)) return;
    console.error(`Transform op '${op}' failed:`, err);
    res.status(500).json({ error: "Failed. Make sure the file is a valid PDF." });
  }
}
