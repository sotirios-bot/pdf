// Measures Compress PDF on the files in src/samples and draws the close-ups for
// the "compression test" page. Run it after changing the compressor:
//   node scripts/measure-compression.mjs
// Writes src/data/compression.json and src/assets/compare/*.webp.

import fs from "node:fs";
import { compressPdf } from "../api/edit.js";
import { drawingOptions, openPdfjs } from "../api/_common.js";
import { getCanvas } from "../api/_canvas.js";

const FILES = ["scanned-letter", "scanned-contract", "report-with-pictures", "text-document"];
const TARGETS = [2000, 1000, 500, 300, 200, 100, 50]; // KB
// Region to enlarge, in points from the top left of page 1.
const CLOSEUPS = [
  { file: "scanned-letter", name: "letter", at: [50, 145, 190, 95], sizes: ["original", "standard", 100, 50] },
  { file: "report-with-pictures", name: "photo", at: [225, 120, 190, 95], sizes: ["original", "standard"] }
];
const ZOOM = 4;

const outputs = {};
const files = {};
for (const file of FILES) {
  const original = fs.readFileSync(`src/samples/${file}.pdf`);
  outputs[file] = { original, standard: await compressPdf(original) };
  for (const kb of TARGETS) outputs[file][kb] = await compressPdf(original, kb);
  files[file] = Object.fromEntries(Object.entries(outputs[file]).map(([k, v]) => [k, v.length]));
  console.log(file, JSON.stringify(files[file]));
}
fs.mkdirSync("src/data", { recursive: true });
fs.writeFileSync("src/data/compression.json", JSON.stringify({ measured: new Date().toISOString().slice(0, 10), files }, null, 1) + "\n");

const canvas = await getCanvas();
fs.mkdirSync("src/assets/compare", { recursive: true });
for (const { file, name, at: [x, y, w, h], sizes } of CLOSEUPS) {
  for (const size of sizes) {
    const pdf = await openPdfjs(outputs[file][size], drawingOptions(canvas));
    const page = await pdf.getPage(1);
    const c = canvas.create(w * ZOOM, h * ZOOM);
    const viewport = page.getViewport({ scale: ZOOM, offsetX: -x * ZOOM, offsetY: -y * ZOOM });
    await page.render({ canvasContext: c.getContext("2d"), viewport }).promise;
    fs.writeFileSync(`src/assets/compare/${name}-${size}.webp`, await canvas.encode(c, "image/webp", 88));
  }
}
