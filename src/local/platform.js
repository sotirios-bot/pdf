// Browser counterpart of api/_platform.js (same exports).
import * as pdfjsModule from "pdfjs-dist/legacy/build/pdf.js";

const pdfjs = pdfjsModule.default || pdfjsModule;
const BASE = new URL("./", import.meta.url).href;

export async function readFont(file) {
  const res = await fetch(`${BASE}fonts/${file}`);
  if (!res.ok) throw new Error(`Font ${file}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function getPdfjs() {
  pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}pdf.worker.min.js`;
  return { pdfjs, assets: BASE };
}
