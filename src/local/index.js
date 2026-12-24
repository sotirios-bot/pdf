// Runs the tools in the visitor's own browser. Used for files above the
// server's upload limit; loaded on demand by app.js.
const TOOLS = {
  "/api/convert": async ([f]) => (await import("../../api/convert.js")).convertPdfToXlsx(f),
  "/api/convert-word": async ([f]) => (await import("../../api/convert-word.js")).convertPdfToDocx(f),
  "/api/convert-ppt": async ([f]) => (await import("../../api/convert-ppt.js")).convertPdfToPptx(f),
  "/api/pdf-to-text": async ([f]) => (await import("../../api/pdf-to-text.js")).pdfToText(f),
  "/api/pdf-to-autocad": async ([f]) => (await import("../../api/pdf-to-autocad.js")).pdfToDxf(f),
  "/api/image-to-pdf": async ([f]) => (await import("../../api/image-to-pdf.js")).imageToPdf(f),
  "/api/text-to-pdf": async ([f]) => (await import("../../api/text-to-pdf.js")).textToPdf(f),
  "/api/md-to-pdf": async ([f]) => (await import("../../api/md-to-pdf.js")).markdownToPdf(f),
  "/api/merge-pdf": async (files) => (await import("../../api/merge-pdf.js")).mergePdfs(files),
  "/api/split-pdf": async ([f]) => (await import("../../api/split-pdf.js")).splitPdf(f),
  "/api/edit": async ([f], op, param) => (await import("../../api/edit.js")).runEdit(op, f, param),
  "/api/transform": async ([f], op, param) => (await import("../../api/transform.js")).runTransform(op, f, param)
};

// Resolves to the result as a Blob; known failures reject with a `code`.
export async function run(endpoint, files, param) {
  const url = new URL(endpoint, location.origin);
  const inputs = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
  const out = await TOOLS[url.pathname.replace(/\/$/, "")](inputs, url.searchParams.get("op"), param || url.searchParams.get("target"));
  return new Blob([out]);
}
