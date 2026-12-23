// Serverless conversion endpoint: image (raw request body) -> PDF.
// Used by /jpg-to-pdf and /png-to-pdf. The browser POSTs the raw image bytes.
// We detect JPEG vs PNG from the magic bytes, embed the image with pdf-lib,
// and fit it onto an A4 page (portrait), preserving aspect ratio.

import { PDFDocument, degrees } from "pdf-lib";
import { sendFile } from "./_common.js";

export const config = { api: { bodyParser: false } };

const MAX_BYTES = 20 * 1024 * 1024; // 20 MB
const A4 = { w: 595.28, h: 841.89 }; // points
const MARGIN = 24;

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

function detectType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (
    buf.length > 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  )
    return "png";
  return null;
}

// EXIF orientation (1–8) of a JPEG, or 1 when absent.
function exifOrientation(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let i = 2;
  while (i + 4 <= buf.length && buf[i] === 0xff) {
    const marker = buf[i + 1];
    const len = v.getUint16(i + 2);
    if (marker === 0xda || len < 2) break;
    if (marker === 0xe1 && String.fromCharCode(...buf.subarray(i + 4, i + 10)) === "Exif\0\0") {
      const start = i + 10;
      const end = Math.min(i + 2 + len, buf.length);
      if (end - start < 8) return 1;
      const le = buf[start] === 0x49;
      const u16 = (o) => (start + o + 2 > end ? 0 : v.getUint16(start + o, le));
      const ifd = v.getUint32(start + 4, le);
      for (let n = 0; n < u16(ifd); n++) {
        const entry = ifd + 2 + n * 12;
        if (u16(entry) === 0x0112) return u16(entry + 8);
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

// Core conversion, exported for testing. Returns a PDF Buffer.
// Throws Error("BAD_IMAGE") if the bytes aren't a supported JPG/PNG.
export async function imageToPdf(buffer) {
  const type = detectType(buffer);
  if (!type) throw new Error("BAD_IMAGE");

  const pdf = await PDFDocument.create();
  const img =
    type === "jpg" ? await pdf.embedJpg(buffer) : await pdf.embedPng(buffer);

  // Phone cameras store photos sideways plus an EXIF "turn me" flag, which PDF
  // ignores — so apply it here.
  const turn = type === "jpg" ? { 3: 180, 6: 270, 8: 90 }[exifOrientation(buffer)] || 0 : 0;
  const sideways = turn === 90 || turn === 270;
  const page = pdf.addPage([A4.w, A4.h]);
  const maxW = A4.w - MARGIN * 2;
  const maxH = A4.h - MARGIN * 2;
  const scale = Math.min(maxW / (sideways ? img.height : img.width), maxH / (sideways ? img.width : img.height), 1);
  const w = img.width * scale;
  const h = img.height * scale;
  // drawImage rotates about the bottom-left corner; offset so it stays centered.
  const [dx, dy] = { 0: [-w / 2, -h / 2], 90: [h / 2, -w / 2], 180: [w / 2, h / 2], 270: [-h / 2, w / 2] }[turn];
  page.drawImage(img, { x: A4.w / 2 + dx, y: A4.h / 2 + dy, width: w, height: h, rotate: degrees(turn) });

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
    const out = await imageToPdf(buffer);
    await sendFile(res, "application/pdf", "converted.pdf", out);
  } catch (err) {
    if (err.message === "BAD_IMAGE") {
      res.status(422).json({ error: "Unsupported or corrupt image. Please upload a JPG or PNG." });
      return;
    }
    console.error("Image→PDF failed:", err);
    res.status(500).json({ error: "Conversion failed" });
  }
}
