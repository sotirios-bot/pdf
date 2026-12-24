// Shrinks the images inside a PDF, which is where nearly all the size of a big
// PDF is. Text, vector drawings and page structure are untouched.

import { PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream } from "pdf-lib";
import { drawingOptions, openPdf, openPdfjs } from "./_common.js";
import { getCanvas } from "./_canvas.js";

const MAX_DECODE = 50e6; // px; leave anything larger alone rather than run out of memory

// side: longest edge in px (2000 is a full A4 page at ~170 DPI).
// minBytes: images smaller than this are left alone.
// *Gain: a new image is used only if it is at most this fraction of the old one.
const NORMAL = { side: 2000, quality: 75, minBytes: 16 * 1024, jpegGain: 0.9, losslessGain: 0.5 };

// For an exact target size: from gentlest to strongest. The last step is about
// as far as a scanned page stays readable.
const STEPS = [
  [2000, 75], [1800, 65], [1600, 58], [1450, 50], [1300, 44], [1150, 38], [1000, 34], [900, 28], [760, 24]
].map(([side, quality]) => ({ side, quality, minBytes: 4 * 1024, jpegGain: 0.98, losslessGain: 0.98 }));

// Compresses no more than needed to get to `maxBytes`. When even the strongest
// step isn't enough, returns that result: the smallest we can make.
export async function compressToSize(buffer, maxBytes) {
  if (buffer.length <= maxBytes) return buffer;
  const cache = { pictures: new Map(), room: 40e6 }; // px, about 160 MB
  let best = null;
  let smallest = buffer;
  let lo = 0;
  let hi = STEPS.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const out = await compressImages(buffer, STEPS[mid], cache);
    if (out.length < smallest.length) smallest = out;
    if (out.length <= maxBytes) {
      best = out;
      hi = mid - 1;
    } else lo = mid + 1;
  }
  return best || smallest;
}

const name = (n) => PDFName.of(n);

// `cache` keeps decoded images between calls for the same file.
export async function compressImages(buffer, level = NORMAL, cache = null) {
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
    if (!(w instanceof PDFNumber) || !(h instanceof PDFNumber) || obj.getContentsSize() < level.minBytes) continue;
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
  const viaPdfjs = await openOnPages(doc, jobs.filter((j) => !j.simple && !cache?.pictures.has(j.ref)), canvas);
  for (const job of jobs) {
    let picture = cache?.pictures.get(job.ref);
    if (!picture) {
      try {
        picture = job.simple ? await canvas.decode(job.obj.getContents()) : await viaPdfjs(job);
      } catch (_) {
        continue; // an image we can't read stays as it is
      }
      if (picture.width !== job.width || picture.height !== job.height) continue; // header disagrees with the data
      if (cache) picture = remember(cache, job, picture, canvas);
    }
    const [width, height] = fit(job, level.side);
    const c = canvas.create(width, height);
    draw(c, picture);
    const jpg = await canvas.encode(c, "image/jpeg", level.quality);
    c.width = c.height = 0;
    // Screenshots and diagrams compress well losslessly; only trade that for
    // JPEG when the saving is large. Photos need a worthwhile gain too.
    if (jpg.length > job.obj.getContentsSize() * (job.jpeg ? level.jpegGain : level.losslessGain)) continue;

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

function fit(job, side) {
  const scale = Math.min(1, side / Math.max(job.width, job.height));
  return [job.width, job.height].map((n) => Math.max(1, Math.round(n * scale)));
}

function draw(c, picture) {
  const g = c.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = "high";
  g.drawImage(picture, 0, 0, c.width, c.height);
}

// Keeps the picture, no larger than any step needs, while there is room.
function remember(cache, job, picture, canvas) {
  const [w, h] = fit(job, STEPS[0].side);
  if (w * h > cache.room) return picture;
  cache.room -= w * h;
  const c = canvas.create(w, h);
  draw(c, picture);
  cache.pictures.set(job.ref, c);
  return c;
}

function save(doc) {
  dropUnused(doc.context);
  return doc.save({ useObjectStreams: true });
}

// Removes objects nothing points to any more, such as old versions that
// editors leave behind each time a PDF is saved.
function dropUnused(context) {
  const used = new Set();
  const { Root, Info, Encrypt } = context.trailerInfo;
  const queue = [Root, Info, Encrypt];
  while (queue.length) {
    const o = queue.pop();
    if (o instanceof PDFRef) {
      if (used.has(o)) continue;
      used.add(o);
      queue.push(context.lookup(o));
    } else if (o instanceof PDFDict) queue.push(...o.values());
    else if (o instanceof PDFArray) queue.push(...o.asArray());
    else if (o instanceof PDFStream) queue.push(o.dict);
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!used.has(ref)) context.delete(ref);
}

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
