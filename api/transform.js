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
import path from "node:path";

const require = createRequire(import.meta.url);

export const config = { api: { bodyParser: false } };

const MAX_BYTES = 20 * 1024 * 1024; // 20 MB
const RENDER_SCALE = 2; // 144 DPI-ish, a good quality/size balance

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

// pdfjs-dist v3 legacy build is the CommonJS bundle that runs in Node without a
// browser. The standard-font data ships in the package and must be pointed at
// explicitly, or base-14 (Helvetica/Times/Courier) text renders blank.
function loadPdfjs() {
  const pdfjs = require("pdfjs-dist/legacy/build/pdf.js");
  const standardFontDataUrl =
    path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + "/";
  return { pdfjs, standardFontDataUrl };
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
  const { pdfjs, standardFontDataUrl } = loadPdfjs();
  const JSZip = require("jszip");
  const cf = makeCanvasFactory();

  const pdf = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    canvasFactory: cf,
    standardFontDataUrl,
    isEvalSupported: false,
    useSystemFonts: false
  }).promise;

  const n = pdf.numPages;
  if (!n) throw new Error("NO_PAGES");

  const zip = new JSZip();
  const ext = format === "jpeg" ? "jpg" : "png";
  const mime = format === "jpeg" ? "image/jpeg" : "image/png";
  const pad = String(n).length;

  for (let i = 1; i <= n; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: RENDER_SCALE });
    const cc = cf.create(vp.width, vp.height);
    // White background for JPEG (no alpha) and for transparent PDFs.
    cc.context.fillStyle = "#ffffff";
    cc.context.fillRect(0, 0, cc.canvas.width, cc.canvas.height);
    await page.render({ canvasContext: cc.context, viewport: vp, canvasFactory: cf }).promise;
    const out = format === "jpeg" ? cc.canvas.toBuffer(mime, 0.9) : cc.canvas.toBuffer(mime);
    cf.destroy(cc);
    page.cleanup();
    zip.file(`page-${String(i).padStart(pad, "0")}.${ext}`, out);
  }
  await pdf.cleanup();
  return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

// ----- extract-images -----
// Walk the PDF for image XObjects. DCTDecode (JPEG) and JPXDecode (JPEG2000)
// streams are saved as-is. Flate/LZW DeviceRGB/DeviceGray 8-bit bitmaps are
// re-encoded to PNG via canvas. Anything exotic (CMYK, indexed, 1-bit, masks
// with predictors) is skipped rather than risk a corrupt file.
async function extractImages(buffer) {
  const { PDFName, PDFRawStream, PDFDocument } = require("pdf-lib");
  const doc = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
  const JSZip = require("jszip");

  const context = doc.context;
  const zip = new JSZip();
  let count = 0;
  let cf = null;

  const enumerated = context.enumerateIndirectObjects();
  for (const [, obj] of enumerated) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    const subtype = dict.get(PDFName.of("Subtype"));
    if (!subtype || subtype.toString() !== "/Image") continue;

    const filterRaw = dict.get(PDFName.of("Filter"));
    const filter = filterRaw ? filterRaw.toString() : "";
    const bytes = obj.getContents();

    try {
      if (filter.includes("DCTDecode")) {
        count++;
        zip.file(`image-${String(count).padStart(3, "0")}.jpg`, bytes);
        continue;
      }
      if (filter.includes("JPXDecode")) {
        count++;
        zip.file(`image-${String(count).padStart(3, "0")}.jp2`, bytes);
        continue;
      }
      // Flate / LZW raw bitmap -> PNG, only for simple 8-bit RGB/Gray.
      const w = dict.get(PDFName.of("Width"));
      const h = dict.get(PDFName.of("Height"));
      const bpc = dict.get(PDFName.of("BitsPerComponent"));
      const cs = dict.get(PDFName.of("ColorSpace"));
      const csName = cs ? cs.toString() : "";
      const width = w && w.asNumber ? w.asNumber() : 0;
      const height = h && h.asNumber ? h.asNumber() : 0;
      const bits = bpc && bpc.asNumber ? bpc.asNumber() : 0;
      const isRGB = csName.includes("DeviceRGB");
      const isGray = csName.includes("DeviceGray");
      if (bits !== 8 || !width || !height || (!isRGB && !isGray)) continue; // skip exotic

      // pdf-lib already decoded Flate for getContents()? No — getContents is raw.
      // Inflate Flate streams; skip LZW/others.
      if (!filter.includes("FlateDecode")) continue;
      const zlib = require("node:zlib");
      let raw;
      try {
        raw = zlib.inflateSync(Buffer.from(bytes));
      } catch (_) {
        continue;
      }
      const channels = isRGB ? 3 : 1;
      if (raw.length < width * height * channels) continue;

      if (!cf) cf = makeCanvasFactory();
      const cc = cf.create(width, height);
      const imgData = cc.context.createImageData(width, height);
      const d = imgData.data;
      for (let p = 0, s = 0; p < width * height; p++) {
        const o = p * 4;
        if (isRGB) {
          d[o] = raw[s++]; d[o + 1] = raw[s++]; d[o + 2] = raw[s++];
        } else {
          const g = raw[s++]; d[o] = g; d[o + 1] = g; d[o + 2] = g;
        }
        d[o + 3] = 255;
      }
      cc.context.putImageData(imgData, 0, 0);
      count++;
      zip.file(`image-${String(count).padStart(3, "0")}.png`, cc.canvas.toBuffer("image/png"));
      cf.destroy(cc);
    } catch (_) {
      /* skip any image we can't safely decode */
    }
  }

  if (count === 0) throw new Error("NO_IMAGES");
  return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

// ----- protect (encrypt) -----
async function protectPdf(buffer, password) {
  if (!password) throw new Error("NO_PASSWORD");
  const cantoo = require("@cantoo/pdf-lib");
  let doc;
  try {
    doc = await cantoo.PDFDocument.load(buffer);
  } catch (e) {
    throw new Error("ALREADY_ENCRYPTED");
  }
  await doc.encrypt({ userPassword: password, ownerPassword: password });
  return Buffer.from(await doc.save());
}

// ----- unlock (decrypt) -----
async function unlockPdf(buffer, password) {
  if (!password) throw new Error("NO_PASSWORD");
  const cantoo = require("@cantoo/pdf-lib");
  let doc;
  try {
    doc = await cantoo.PDFDocument.load(buffer, { password });
  } catch (e) {
    throw new Error("WRONG_PASSWORD");
  }
  const out = await doc.save();
  return Buffer.from(out);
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

  const password = req.headers["x-pdf-password"]
    ? decodeURIComponent(String(req.headers["x-pdf-password"]))
    : "";

  try {
    if (op === "pdf-to-jpg" || op === "pdf-to-png") {
      const out = await rasterize(buffer, op === "pdf-to-jpg" ? "jpeg" : "png");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="images.zip"');
      res.status(200).send(out);
      return;
    }
    if (op === "extract-images") {
      const out = await extractImages(buffer);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="images.zip"');
      res.status(200).send(out);
      return;
    }
    if (op === "protect") {
      const out = await protectPdf(buffer, password);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", 'attachment; filename="protected.pdf"');
      res.status(200).send(out);
      return;
    }
    // unlock
    const out = await unlockPdf(buffer, password);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="unlocked.pdf"');
    res.status(200).send(out);
  } catch (err) {
    const map = {
      NO_PASSWORD: [400, "Enter a password."],
      WRONG_PASSWORD: [400, "That password is incorrect, or the file is not password-protected."],
      ALREADY_ENCRYPTED: [400, "This PDF is already password-protected. Unlock it first."],
      NO_IMAGES: [400, "No extractable images were found in this PDF."],
      NO_PAGES: [400, "This PDF has no pages."]
    };
    if (map[err.message]) {
      res.status(map[err.message][0]).json({ error: map[err.message][1] });
      return;
    }
    console.error(`Transform op '${op}' failed:`, err);
    res.status(500).json({ error: "Failed. Make sure the file is a valid PDF." });
  }
}
