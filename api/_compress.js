// Shrinks the images inside a PDF, which is where nearly all the size of a big
// PDF is. Text, vector drawings and page structure are untouched.

import { PDFArray, PDFName, PDFNumber, PDFRawStream, PDFBool } from "pdf-lib";
import { drawingOptions, openPdf, openPdfjs } from "./_common.js";
import { getCanvas } from "./_canvas.js";

const MAX_SIDE = 2000; // px; a full A4 page at ~170 DPI
const MAX_DECODE = 50e6; // px; leave anything larger alone rather than run out of memory
const MIN_BYTES = 16 * 1024;
const JPEG_QUALITY = 75;

const name = (n) => PDFName.of(n);

export async function compressImages(buffer) {
  const doc = await openPdf(buffer, { updateMetadata: false });
  const { context } = doc;

  const masks = new Set();
  const found = [];
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.lookup(name("Subtype")) !== name("Image")) continue;
    for (const key of ["SMask", "Mask"]) if (obj.dict.has(name(key))) masks.add(String(obj.dict.get(name(key))));
    found.push([ref, obj]);
  }

  const jobs = [];
  for (const [ref, obj] of found) {
    const { dict } = obj;
    const [w, h, bits] = ["Width", "Height", "BitsPerComponent"].map((k) => dict.lookup(name(k)));
    if (masks.has(String(ref)) || dict.lookup(name("ImageMask")) === PDFBool.True) continue;
    if (!(w instanceof PDFNumber) || !(h instanceof PDFNumber) || obj.getContentsSize() < MIN_BYTES) continue;
    if (bits instanceof PDFNumber && bits.asNumber() === 1) continue; // black & white scans are already tiny
    if (dict.lookup(name("Mask")) instanceof PDFArray) continue; // color-key transparency needs exact colors
    if (w.asNumber() * h.asNumber() > MAX_DECODE) continue;
    const filter = String(dict.lookup(name("Filter")) || "").replace(/[[\]\s]/g, "");
    const colorSpace = dict.lookup(name("ColorSpace"));
    const simple = filter === "/DCTDecode" && !dict.has(name("Decode")) && isRgbOrGray(colorSpace);
    jobs.push({ ref, obj, width: w.asNumber(), height: h.asNumber(), jpeg: filter.endsWith("/DCTDecode"), simple });
  }
  if (!jobs.length) return save(doc);

  const canvas = await getCanvas();
  const viaPdfjs = await openOnPages(doc, jobs.filter((j) => !j.simple), canvas);
  for (const job of jobs) {
    let picture;
    try {
      picture = job.simple ? await canvas.decode(job.obj.getContents()) : await viaPdfjs(job);
    } catch (_) {
      continue; // an image we can't read stays as it is
    }
    if (picture.width !== job.width || picture.height !== job.height) continue; // header disagrees with the data
    const scale = Math.min(1, MAX_SIDE / Math.max(job.width, job.height));
    const width = Math.max(1, Math.round(job.width * scale));
    const height = Math.max(1, Math.round(job.height * scale));
    const c = canvas.create(width, height);
    const g = c.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, width, height);
    g.imageSmoothingQuality = "high";
    g.drawImage(picture, 0, 0, width, height);
    const jpg = await canvas.encode(c, "image/jpeg", JPEG_QUALITY);
    c.width = c.height = 0;
    // Screenshots and diagrams compress well losslessly; only trade that for
    // JPEG when the saving is large. Photos need a worthwhile gain too.
    if (jpg.length > job.obj.getContentsSize() * (job.jpeg ? 0.9 : 0.5)) continue;

    const dict = job.obj.dict.clone(context);
    for (const k of ["DecodeParms", "Decode", "Length", "Metadata", "Intent"]) dict.delete(name(k));
    dict.set(name("Width"), PDFNumber.of(width));
    dict.set(name("Height"), PDFNumber.of(height));
    dict.set(name("BitsPerComponent"), PDFNumber.of(8));
    dict.set(name("ColorSpace"), name("DeviceRGB"));
    dict.set(name("Filter"), name("DCTDecode"));
    context.assign(job.ref, PDFRawStream.of(dict, jpg));
  }
  return save(doc);
}

const save = (doc) => doc.save({ useObjectStreams: true });

function isRgbOrGray(cs) {
  if (cs === name("DeviceRGB") || cs === name("DeviceGray")) return true;
  if (!(cs instanceof PDFArray) || cs.lookup(0) !== name("ICCBased")) return false;
  const profile = cs.lookup(1);
  const n = profile && profile.dict && profile.dict.lookup(name("N"));
  return n instanceof PDFNumber && (n.asNumber() === 3 || n.asNumber() === 1);
}

// Everything that isn't a plain RGB JPEG is decoded by PDF.js: each image goes
// on its own page of a scratch document and is rendered at native size.
async function openOnPages(doc, jobs, canvas) {
  if (!jobs.length) return null;
  const { PDFDocument, PDFObjectCopier } = await import("pdf-lib");
  const scratch = await PDFDocument.create();
  const copier = PDFObjectCopier.for(doc.context, scratch.context);
  for (const job of jobs) {
    const dict = job.obj.dict.clone(doc.context);
    dict.delete(name("SMask")); // transparency is kept separately
    dict.delete(name("Mask"));
    const ref = scratch.context.register(copier.copy(PDFRawStream.of(dict, job.obj.getContents())));
    const page = scratch.addPage([job.width, job.height]);
    page.node.set(name("Resources"), scratch.context.obj({ XObject: { Im0: ref } }));
    page.node.set(name("Contents"), scratch.context.register(scratch.context.stream(`q ${job.width} 0 0 ${job.height} 0 0 cm /Im0 Do Q`)));
  }
  const pdf = await openPdfjs(await scratch.save(), drawingOptions(canvas));
  return async (job) => {
    const page = await pdf.getPage(jobs.indexOf(job) + 1);
    const viewport = page.getViewport({ scale: 1 });
    const c = canvas.create(job.width, job.height);
    await page.render({ canvasContext: c.getContext("2d"), viewport }).promise;
    page.cleanup();
    return c;
  };
}
