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
// Heavy dependencies are imported lazily inside each op, so a cold start only
// loads what that request needs.

import { PDFBool, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import JSZip from "jszip";
import { AppError, drawingOptions, openPdf, openPdfjs, sendError, sendFile } from "./_common.js";
import { getCanvas } from "./_canvas.js";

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

// ----- pdf-to-jpg / pdf-to-png -----
async function rasterize(buffer, format /* "png" | "jpeg" */) {
  const canvas = await getCanvas();
  const drawing = drawingOptions(canvas);
  const cf = drawing.canvasFactory;
  const pdf = await openPdfjs(buffer, drawing);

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
    await page.render({ canvasContext: cc.context, viewport: vp }).promise;
    const out = await canvas.encode(cc.canvas, mime, format === "jpeg" ? JPEG_QUALITY : undefined);
    cf.destroy(cc);
    page.cleanup();
    zip.file(`page-${String(i).padStart(pad, "0")}.${ext}`, out);
  }
  await pdf.cleanup();
  return zip.generateAsync({ type: "uint8array", compression: "STORE" });
}

// ----- extract-images -----
// Plain JPEG streams are copied out untouched (original quality). Every other
// kind (Flate, indexed, ICC, CMYK, fax, JPEG 2000, transparent ...) is placed
// alone on a temporary page at its native pixel size and rendered to PNG, so
// whatever a PDF reader can show, we can extract.
async function extractImages(buffer) {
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
    const canvas = await getCanvas();
    const drawing = drawingOptions(canvas);
    const cf = drawing.canvasFactory;
    const pdf = await openPdfjs(await doc.save(), drawing);
    for (const { file, width, height, page: n } of toRender) {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: Math.min(1, Math.sqrt(MAX_PIXELS / (width * height))) });
      const cc = cf.create(viewport.width, viewport.height);
      await page.render({ canvasContext: cc.context, viewport, background: "rgba(0,0,0,0)" }).promise;
      file.data = await canvas.encode(cc.canvas, "image/png");
      cf.destroy(cc);
      page.cleanup();
    }
  }

  if (!files.length) throw new AppError("NO_IMAGES");
  const zip = new JSZip();
  files.forEach((f, i) => zip.file(`image-${String(i + 1).padStart(3, "0")}.${f.ext}`, f.data));
  return zip.generateAsync({ type: "uint8array", compression: "STORE" });
}

// ----- protect (encrypt) -----
async function protectPdf(buffer, password) {
  if (!password) throw new AppError("NO_PASSWORD");
  // Readers disagree on how to encode other characters, so such a password
  // could lock the owner out of their own file.
  if (!/^[\x20-\x7e]{1,32}$/.test(password)) throw new AppError("PASSWORD_CHARS");
  await openPdf(buffer); // rejects damaged or already-protected files
  const cantoo = await import("@cantoo/pdf-lib");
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
  return doc.save();
}

// Newer files hold the password as UTF-8 bytes; this gives them in the
// one-char-per-byte form the library consumes.
const utf8Bytes = (s) => String.fromCharCode(...new TextEncoder().encode(s));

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
  const cantoo = await import("@cantoo/pdf-lib");
  for (const candidate of new Set([password, utf8Bytes(password)])) {
    let doc;
    try {
      doc = await cantoo.PDFDocument.load(buffer, { password: candidate });
    } catch (_) {
      continue;
    }
    return doc.save();
  }
  throw new AppError("WRONG_PASSWORD");
}

const ZIP = ["application/zip", "images.zip"];
const OPS = {
  "pdf-to-jpg": { out: ZIP, run: (buffer) => rasterize(buffer, "jpeg") },
  "pdf-to-png": { out: ZIP, run: (buffer) => rasterize(buffer, "png") },
  "extract-images": { out: ZIP, run: extractImages },
  protect: { out: ["application/pdf", "protected.pdf"], run: protectPdf },
  unlock: { out: ["application/pdf", "unlocked.pdf"], run: unlockPdf }
};
export const runTransform = (op, buffer, password) => OPS[op].run(buffer, password || "");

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

  let password = String(req.headers["x-pdf-password"] || "");
  try {
    password = decodeURIComponent(password);
  } catch (_) {
    /* sent unencoded — use as is */
  }

  try {
    await sendFile(res, ...OPS[op].out, await runTransform(op, buffer, password));
  } catch (err) {
    if (sendError(res, err)) return;
    console.error(`Transform op '${op}' failed:`, err);
    res.status(500).json({ error: "Failed. Make sure the file is a valid PDF." });
  }
}
