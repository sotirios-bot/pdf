// Shared helpers for the serverless functions (underscore-prefixed files are
// not deployed as endpoints).
//
//  - AppError / sendError: map known failures to a stable `code` the frontend
//    can translate, instead of a one-size-fits-all "something went wrong".
//  - openPdf: load with pdf-lib, refusing encrypted files. (Loading them with
//    ignoreEncryption and saving again yields a blank or corrupt document.)
//  - openPdfjs: open with PDF.js, with CJK CMaps and standard fonts available.
//  - sendFile: stream the result in chunks — buffered responses are capped at
//    4.5 MB on Vercel, streamed ones are not.

import { getPdfjs } from "./_platform.js";

const ERRORS = {
  LOCKED: [422, "This PDF is password-protected. Unlock it first."],
  WRONG_PASSWORD: [422, "That password is incorrect."],
  NOT_ENCRYPTED: [422, "This PDF is not password-protected."],
  PASSWORD_CHARS: [400, "Use only Latin letters, digits and symbols in the password."],
  NO_PASSWORD: [400, "Enter a password."],
  NOT_PDF: [422, "This file is not a valid PDF, or it is damaged."],
  NO_TEXT: [422, "No extractable text found. The PDF may be scanned or image-only."],
  NO_CONTENT: [422, "No vector content found. The PDF may be scanned or image-only, which can't be converted to CAD."],
  NO_IMAGES: [422, "No extractable images were found in this PDF."],
  BAD_PAGES: [400, "Those page numbers don't match this PDF."],
  ALL_PAGES: [400, "That would delete every page. Keep at least one."],
  FILE_TOO_LARGE: [413, "File too large."]
};

export class AppError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Returns true when `err` was a known failure and a response has been sent.
export function sendError(res, err) {
  const known = err instanceof AppError && ERRORS[err.code];
  if (!known) return false;
  res.status(known[0]).json({ code: err.code, error: known[1] });
  return true;
}

export async function openPdf(buffer, options = {}) {
  const { PDFDocument } = await import("pdf-lib");
  let doc;
  try {
    doc = await PDFDocument.load(buffer, options);
    doc.getPageCount(); // damaged files can load but have no usable page tree
  } catch (err) {
    throw new AppError(/is encrypted/.test(err.message) ? "LOCKED" : "NOT_PDF");
  }
  return doc;
}

export async function openPdfjs(buffer, options = {}) {
  const { pdfjs, assets } = await getPdfjs();
  try {
    return await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false, // hardening: never eval content from the PDF
      useSystemFonts: true,
      cMapUrl: assets + "cmaps/",
      cMapPacked: true,
      standardFontDataUrl: assets + "standard_fonts/",
      verbosity: 0,
      ...options
    }).promise;
  } catch (err) {
    if (err && err.name === "PasswordException") throw new AppError("LOCKED");
    if (err && /^(InvalidPDF|MissingPDF|FormatError|UnknownError)/.test(err.name)) throw new AppError("NOT_PDF");
    throw err;
  }
}

// PDF.js options for drawing pages onto a canvas from getCanvas().
export function drawingOptions(canvas) {
  const size = (n) => Math.max(1, Math.ceil(n));
  return {
    ...canvas.pdfjsOptions,
    canvasFactory: {
      create(w, h) {
        const c = canvas.create(size(w), size(h));
        return { canvas: c, context: c.getContext("2d") };
      },
      reset(cc, w, h) {
        cc.canvas.width = size(w);
        cc.canvas.height = size(h);
      },
      destroy(cc) {
        cc.canvas.width = cc.canvas.height = 0;
      }
    }
  };
}

export async function sendFile(res, type, filename, buffer) {
  res.statusCode = 200;
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  const CHUNK = 256 * 1024;
  for (let i = 0; i < buffer.length; i += CHUNK) {
    if (res.destroyed) return;
    if (!res.write(buffer.subarray(i, i + CHUNK))) {
      await new Promise((go) => res.once("drain", go).once("close", go));
    }
  }
  res.end();
}
