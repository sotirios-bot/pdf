// Checks every /api tool on real inputs and reads the results back, so a tool
// that "succeeds" with a blank, corrupt or garbled file fails here.
// Run with: npm test
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { PDFName, PDFDocument, StandardFonts, degrees } from "pdf-lib";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import JSZip from "jszip";
import { openPdfjs } from "../api/_common.js";

async function call(url, body, headers = {}) {
  const [name] = url.split("?");
  const { default: handler } = await import(`../api/${name}.js`);
  const req = Object.assign(Readable.from([body]), { method: "POST", url: `/api/${url}`, headers });
  const chunks = [];
  const res = new Writable({ write(c, _e, cb) { chunks.push(c); cb(); } });
  Object.assign(res, {
    statusCode: 200, setHeader() {},
    status(c) { this.statusCode = c; return this; },
    json(o) { this.end(JSON.stringify(o)); return this; }
  });
  const done = new Promise((r) => res.on("finish", r));
  await handler(req, res);
  await done;
  const buf = Buffer.concat(chunks);
  return { status: res.statusCode, buf, code: res.statusCode === 200 ? null : JSON.parse(buf).code };
}
async function textOf(pdf, pages) {
  const doc = await openPdfjs(pdf);
  let out = "";
  for (let i = 1; i <= doc.numPages; i++) {
    if (pages && !pages.includes(i)) continue;
    out += (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str).join("") + "\n";
  }
  return out;
}
const filesOf = async (zip) => Object.entries((await JSZip.loadAsync(zip)).files);
const pw = (p) => ({ "x-pdf-password": encodeURIComponent(p) });

// ----- fixtures -----
const art = createCanvas(400, 300);
{
  const g = art.getContext("2d");
  for (let i = 0; i < 300; i++) { g.fillStyle = `hsl(${i * 7},80%,50%)`; g.fillRect((i * 37) % 400, (i * 53) % 300, 40, 40); }
}
const jpg = art.toBuffer("image/jpeg", 90);
const png = art.toBuffer("image/png");
async function makePdf({ rotate = 0, pages = 3 } = {}) {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const [a, b] = [await d.embedJpg(jpg), await d.embedPng(png)];
  for (let i = 1; i <= pages; i++) {
    const p = d.addPage([595, 842]);
    p.setRotation(degrees(rotate));
    p.drawText(`Marker${i}`, { x: 50, y: 700, size: 20, font: f });
    p.drawLine({ start: { x: 50, y: 600 }, end: { x: 400, y: 600 } });
    p.drawImage(i % 2 ? a : b, { x: 50, y: 300, width: 200, height: 150 });
  }
  return Buffer.from(await d.save());
}
const pdf = await makePdf();
const LANGS = {
  western: "Mañana “déjà vu” – 10 €", russian: "Привет, мир №5", kazakh: "Сәлем қазақ тілі ңғүұһө", turkish: "İğneyi ışık şöyle",
  uzbek: "Oʻzbek gʻalaba", polish: "Zażółć gęślą jaźń", vietnamese: "Tiếng Việt đẹp lắm ạ", romanian: "Știință și țară",
  chinese: "你好世界中文测试", mixed: "Русский 中文 İstanbul"
};
const squash = (s) => s.normalize("NFC").replace(/\s/g, "");

const tests = {};
for (const [lang, sample] of Object.entries(LANGS)) {
  tests[`text, markdown and watermark keep ${lang} text`] = async () => {
    const jobs = [["text-to-pdf", Buffer.from(sample)], ["md-to-pdf", Buffer.from(`# ${sample}\n\n**${sample}** \`${sample}\`\n\n- ${sample}`)], [`edit?op=watermark&text=${encodeURIComponent(sample)}`, pdf]];
    for (const [url, body] of jobs) {
      const r = await call(url, body);
      assert.equal(r.status, 200, url);
      assert.ok(squash(await textOf(r.buf)).includes(squash(sample)), `${url} lost characters`);
    }
  };
}
tests["every character is actually drawn, not just present as hidden text"] = async () => {
  const chars = [...new Set(squash(Object.values(LANGS).join("") + "机密文件，。繁體轉換漢字アイウABCxyz"))];
  const LINE = 11 * 1.45;
  for (let at = 0; at < chars.length; at += 40) {
    const group = chars.slice(at, at + 40);
    const out = (await call("text-to-pdf", Buffer.from(group.join("\n")))).buf;
    const [[, page]] = await filesOf((await call("transform?op=pdf-to-png", out)).buf);
    const img = await loadImage(await page.async("nodebuffer"));
    const c = createCanvas(img.width, img.height);
    c.getContext("2d").drawImage(img, 0, 0);
    const missing = group.filter((_, i) => {
      const { data } = c.getContext("2d").getImageData(100, Math.round((56 + i * LINE) * 2), 80, 30);
      return !data.some((v, k) => k % 4 === 0 && v < 128);
    });
    assert.deepEqual(missing, []);
  }
};
tests["text files in legacy encodings are decoded"] = async () => {
  const cases = [[Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), "Привет"], [Buffer.from("\ufeffПривет", "utf16le"), "Привет"], [Buffer.from("Ma\xf1ana caf\xe9", "latin1"), "Mañana café"]];
  for (const [body, want] of cases) assert.ok(squash(await textOf((await call("text-to-pdf", body)).buf)).includes(squash(want)), want);
};
tests["long words never run off the page"] = async () => {
  for (const [url, body] of [["text-to-pdf", "see " + "x".repeat(400)], ["md-to-pdf", "see " + "x".repeat(400)]]) {
    const doc = await openPdfjs((await call(url, Buffer.from(body))).buf);
    for (const it of (await (await doc.getPage(1)).getTextContent()).items) assert.ok(it.transform[4] + it.width <= 541, url);
  }
};
tests["page tools keep the right pages"] = async () => {
  const has = async (url) => (await textOf((await call(url, pdf)).buf)).match(/Marker\d/g).join();
  assert.equal(await has("edit?op=delete&pages=2"), "Marker1,Marker3");
  assert.equal(await has("edit?op=extract&pages=1,3"), "Marker1,Marker3");
  assert.equal(await has(`edit?op=extract&pages=${encodeURIComponent("1，2–3")}`), "Marker1,Marker2,Marker3");
  for (const op of ["rotate&angle=90", "flatten", "compress", "pagenum"]) assert.equal(await has(`edit?op=${op}`), "Marker1,Marker2,Marker3", op);
  assert.equal((await call("edit?op=delete&pages=99", pdf)).code, "BAD_PAGES");
  assert.equal((await call("edit?op=extract&pages=1-999999999999", pdf)).status, 200);
  assert.equal((await call("edit?op=delete&pages=1-3", pdf)).code, "ALL_PAGES");
};
tests["page numbers sit bottom-center even on rotated pages"] = async () => {
  for (const rotate of [0, 90, 180, 270]) {
    const doc = await openPdfjs((await call("edit?op=pagenum", await makePdf({ rotate, pages: 1 }))).buf);
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const it = (await page.getTextContent()).items.find((x) => x.str === "1 / 1");
    const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
    assert.ok(Math.abs(x + it.width / 2 - vp.width / 2) < 2 && Math.abs(vp.height - y - 24) < 1, `rotate ${rotate}: ${x},${y}`);
  }
};
tests["compress shrinks photos and scans, keeps text, never grows a file"] = async () => {
  const big = createCanvas(2400, 1800);
  const g = big.getContext("2d");
  for (let i = 0; i < 6000; i++) { g.fillStyle = `hsl(${i * 7},70%,50%)`; g.fillRect((i * 337) % 2400, (i * 193) % 1800, 60, 60); }
  for (const kind of ["jpg", "png"]) {
    const d = await PDFDocument.create();
    const img = kind === "jpg" ? await d.embedJpg(big.toBuffer("image/jpeg", 97)) : await d.embedPng(big.toBuffer("image/png"));
    const p = d.addPage([595, 842]);
    p.drawText("Marker1", { x: 50, y: 700, size: 20, font: await d.embedFont(StandardFonts.Helvetica) });
    p.drawImage(img, { x: 50, y: 200, width: 400, height: 300 });
    const before = Buffer.from(await d.save());
    const { buf } = await call("edit?op=compress", before);
    if (kind === "jpg") assert.ok(buf.length < before.length * 0.7, `${kind}: ${before.length} -> ${buf.length}`);
    assert.ok(buf.length <= before.length);
    assert.match(await textOf(buf), /Marker1/);
    const [[, page]] = await filesOf((await call("transform?op=pdf-to-png", buf)).buf);
    const [[, ref]] = await filesOf((await call("transform?op=pdf-to-png", before)).buf);
    const pixels = async (z) => { const im = await loadImage(await z.async("nodebuffer")); const c = createCanvas(im.width, im.height); c.getContext("2d").drawImage(im, 0, 0); return c.getContext("2d").getImageData(0, 0, im.width, im.height).data; };
    const [x, y] = [await pixels(page), await pixels(ref)];
    let diff = 0;
    for (let i = 0; i < x.length; i++) diff += Math.abs(x[i] - y[i]);
    assert.ok(diff / x.length < 4, `${kind}: picture changed by ${(diff / x.length).toFixed(1)}`);
  }
};
tests["compress to an exact size: gets under it, stays gentle, admits defeat"] = async () => {
  const pic = createCanvas(1800, 1800);
  const g = pic.getContext("2d");
  for (let i = 0; i < 5000; i++) { g.fillStyle = `hsl(${i * 7},60%,55%)`; g.fillRect((i * 337) % 1800, (i * 193) % 1800, 50, 50); }
  const make = async (pages) => {
    const d = await PDFDocument.create();
    const font = await d.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < pages; i++) {
      const p = d.addPage([595, 842]);
      p.drawText(`Marker${i + 1}`, { x: 50, y: 760, size: 20, font });
      p.drawImage(await d.embedJpg(pic.toBuffer("image/jpeg", 96)), { x: 50, y: 200, width: 480, height: 480 });
    }
    return Buffer.from(await d.save());
  };
  const src = await make(1);
  const sizes = [];
  for (const kb of [1000, 400, 200]) {
    const { buf } = await call(`edit?op=compress&target=${kb}`, src);
    assert.ok(buf.length <= kb * 1000, `${kb} KB: got ${buf.length}`);
    assert.match(await textOf(buf), /Marker1/);
    sizes.push(buf.length);
  }
  assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2], `a looser target keeps more quality: ${sizes}`);
  const small = (await call("edit?op=compress&target=200", src)).buf;
  assert.deepEqual((await call("edit?op=compress&target=1000", small)).buf, small); // already fits: untouched
  const many = await make(12);
  const least = (await call("edit?op=compress&target=100", many)).buf;
  assert.ok(least.length > 100000 && least.length < many.length / 3); // can't fit: smallest version
  assert.match(await textOf(least), /Marker12/);
};
tests["flatten draws annotations into the page, keeps links and notes"] = async () => {
  const d = await PDFDocument.create();
  const p = d.addPage([300, 300]);
  p.drawText("Body", { x: 20, y: 270, size: 12, font: await d.embedFont(StandardFonts.Helvetica) });
  const cx = d.context;
  // A red box: its appearance is 10x10 and must be stretched to the 100x50 rect.
  const box = cx.register(cx.stream("1 0 0 rg 0 0 10 10 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 10, 10] }));
  const annots = [
    { Type: "Annot", Subtype: "Square", Rect: [100, 100, 200, 150], AP: { N: box } },
    { Type: "Annot", Subtype: "Link", Rect: [0, 0, 20, 20], Border: [0, 0, 0] },
    { Type: "Annot", Subtype: "Text", Rect: [250, 250, 270, 270] }
  ].map((a) => cx.register(cx.obj(a)));
  p.node.set(PDFName.of("Annots"), cx.obj(annots));
  // Page content that leaves a scaled coordinate system behind.
  p.node.addContentStream(cx.register(cx.stream("0.5 0 0 0.5 0 0 cm")));
  const { buf } = await call("edit?op=flatten", Buffer.from(await d.save()));
  const out = await PDFDocument.load(buf);
  const left = out.getPage(0).node.Annots();
  assert.deepEqual(left.asArray().map((_, i) => String(left.lookup(i).get(PDFName.of("Subtype")))), ["/Link", "/Text"]);
  assert.match(await textOf(buf), /Body/);
  const [[, png]] = await filesOf((await call("transform?op=pdf-to-png", buf)).buf);
  const im = await loadImage(await png.async("nodebuffer"));
  const c = createCanvas(im.width, im.height);
  const g = c.getContext("2d");
  g.drawImage(im, 0, 0);
  const at = (x, y) => [...g.getImageData(Math.round((x * im.width) / 300), Math.round(((300 - y) * im.height) / 300), 1, 1).data.slice(0, 3)].join();
  assert.equal(at(105, 105), "255,0,0");
  assert.equal(at(195, 145), "255,0,0");
  assert.equal(at(95, 95), "255,255,255");
  assert.equal(at(205, 155), "255,255,255");
};
tests["split and merge"] = async () => {
  const parts = await filesOf((await call("split-pdf", pdf)).buf);
  assert.equal(parts.length, 3);
  assert.match(await textOf(await parts[1][1].async("nodebuffer")), /Marker2/);
  const b = "XX";
  const part = (n) => [`--${b}\r\nContent-Disposition: form-data; name="files"; filename="${n}.pdf"\r\nContent-Type: application/pdf\r\n\r\n`, pdf, "\r\n"];
  const body = Buffer.concat([...part(1), ...part(2), `--${b}--\r\n`].map((x) => Buffer.from(x)));
  const r = await call("merge-pdf", body, { "content-type": `multipart/form-data; boundary=${b}` });
  assert.equal((await textOf(r.buf)).match(/Marker/g).length, 6);
};
tests["converters output the document's text"] = async () => {
  const zipText = async (url) => (await Promise.all((await filesOf((await call(url, pdf)).buf)).filter(([n]) => /\.xml$/.test(n)).map(([, f]) => f.async("string")))).join("");
  for (const url of ["convert", "convert-word", "convert-ppt"]) assert.match(await zipText(url), /Marker3/, url);
  for (const url of ["pdf-to-text", "pdf-to-autocad"]) assert.match((await call(url, pdf)).buf.toString(), /Marker3/, url);
};
tests["PDF to JPG/PNG are sharp and faithful"] = async () => {
  for (const op of ["pdf-to-jpg", "pdf-to-png"]) {
    const files = await filesOf((await call(`transform?op=${op}`, pdf)).buf);
    assert.equal(files.length, 3);
    const img = await loadImage(await files[0][1].async("nodebuffer"));
    const c = createCanvas(img.width, img.height);
    c.getContext("2d").drawImage(img, 0, 0);
    // The picture is drawn at 200x150pt => 400x300px at x=100, y=(842-450)*2.
    const got = c.getContext("2d").getImageData(100, 784, 400, 300).data;
    const want = art.getContext("2d").getImageData(0, 0, 400, 300).data;
    let diff = 0;
    for (let i = 0; i < got.length; i++) if (i % 4 !== 3 && want[(i | 3)] === 255) diff += Math.abs(got[i] - want[i]);
    assert.ok(diff / got.length < 12, `${op}: average colour error ${(diff / got.length).toFixed(1)}`);
  }
};
tests["images are extracted intact"] = async () => {
  const files = await filesOf((await call("transform?op=extract-images", pdf)).buf);
  assert.deepEqual(files.map(([n]) => n), ["image-001.jpg", "image-002.png"]);
  assert.ok((await files[0][1].async("nodebuffer")).equals(jpg));
  const img = await loadImage(await files[1][1].async("nodebuffer"));
  assert.deepEqual([img.width, img.height], [400, 300]);
  const c = createCanvas(400, 300);
  c.getContext("2d").drawImage(img, 0, 0);
  assert.deepEqual([...c.getContext("2d").getImageData(10, 10, 1, 1).data], [...art.getContext("2d").getImageData(10, 10, 1, 1).data]);
};
tests["protect and unlock round-trip"] = async () => {
  for (const p of ["simple1", " spaced pass ", "p@$$/%20"]) {
    const locked = await call("transform?op=protect", pdf, pw(p));
    assert.equal(locked.status, 200, p);
    await assert.rejects(openPdfjs(locked.buf), /LOCKED/);
    await openPdfjs(locked.buf, { password: p }); // a normal reader accepts it
    assert.equal((await call("transform?op=unlock", locked.buf, pw(p + "x"))).code, "WRONG_PASSWORD");
    assert.match(await textOf((await call("transform?op=unlock", locked.buf, pw(p))).buf), /Marker3/);
  }
  assert.equal((await call("transform?op=protect", pdf, pw("пароль"))).code, "PASSWORD_CHARS");
  assert.equal((await call("transform?op=unlock", pdf, pw("x"))).code, "NOT_ENCRYPTED");
};
tests["locked and damaged files are refused, never returned blank"] = async () => {
  const locked = (await call("transform?op=protect", pdf, pw("x"))).buf;
  const urls = ["convert", "convert-word", "convert-ppt", "pdf-to-text", "pdf-to-autocad", "split-pdf", "transform?op=pdf-to-jpg", "transform?op=pdf-to-png", "transform?op=extract-images", "transform?op=protect"];
  for (const op of ["rotate&angle=90", "compress", "flatten", "pagenum", "watermark&text=X", "extract&pages=1", "delete&pages=1"]) urls.push(`edit?op=${op}`);
  for (const url of urls) {
    assert.equal((await call(url, locked, pw("x"))).code, "LOCKED", url);
    assert.equal((await call(url, jpg, pw("x"))).code, "NOT_PDF", url);
  }
};
tests["photos keep their orientation"] = async () => {
  // JPEG with EXIF orientation 6: stored landscape, meant to be shown portrait.
  const exif = Buffer.from("ffe1002245786966000049492a00080000000100120103000100000006000000000000000000", "hex");
  const photo = Buffer.concat([jpg.subarray(0, 2), exif.subarray(0, 36), jpg.subarray(2)]);
  const doc = await openPdfjs((await call("image-to-pdf", photo)).buf);
  const ops = await (await doc.getPage(1)).getOperatorList();
  let m = [1, 0, 0, 1, 0, 0];
  const { createRequire } = await import("node:module");
  const { OPS } = createRequire(import.meta.url)("pdfjs-dist/legacy/build/pdf.js");
  ops.fnArray.forEach((fn, i) => { if (fn === OPS.transform) { const t = ops.argsArray[i]; m = [m[0]*t[0]+m[2]*t[1], m[1]*t[0]+m[3]*t[1], m[0]*t[2]+m[2]*t[3], m[1]*t[2]+m[3]*t[3], m[0]*t[4]+m[2]*t[5]+m[4], m[1]*t[4]+m[3]*t[5]+m[5]]; } });
  const xs = [m[4], m[4] + m[0] + m[2]].sort((a, b) => a - b);
  const ys = [m[5], m[5] + m[1] + m[3]].sort((a, b) => a - b);
  assert.ok(ys[1] - ys[0] > xs[1] - xs[0], "shown portrait");
  assert.ok(m[1] < 0, "turned clockwise");
  assert.ok(Math.abs((xs[0] + xs[1]) / 2 - 297.64) < 1 && Math.abs((ys[0] + ys[1]) / 2 - 420.9) < 1, "centered");
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log(`ok    ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}\n      ${String(e.message).split("\n")[0]}`); }
}
console.log(failed ? `\n${failed} of ${Object.keys(tests).length} failed` : `\nAll ${Object.keys(tests).length} passed`);
process.exit(failed ? 1 : 0);
