// build.js — generates the static site from templates + locale JSON, and
// bundles the in-browser tools (esbuild). Run with: npm run build
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "src");
const OUT = path.join(__dirname, "public");

// ----- Site configuration -------------------------------------------------
const config = {
  // Used for canonical URLs / hreflang / sitemap. Update to your real domain.
  baseUrl: "https://www.pdfconvertme.com",
  // Google AdSense publisher id (also in the head meta tag). Used for ads.txt.
  adsensePublisherId: "pub-5220550180754289",
  defaultLocale: "en",
  locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"],
  // Languages a page falls back to when it isn't translated for a locale
  // (e.g. Kazakh has no legal pages → its footer links point here).
  ogImage: "/assets/og-image.png",
  ogLocaleMap: { en: "en_US", ru: "ru_RU", tr: "tr_TR", kk: "kk_KZ", uz: "uz_UZ", es: "es_ES", pt: "pt_BR", fr: "fr_FR", de: "de_DE", pl: "pl_PL", id: "id_ID", vi: "vi_VN", it: "it_IT", nl: "nl_NL", ro: "ro_RO", sv: "sv_SE", "zh-hans": "zh_CN", "zh-hant": "zh_TW" },
  // "Import from URL" box on the homepage. Off: nothing behind it downloads the
  // file yet, it only looked at the address. Needs a server-side fetch first.
  heroUrlImport: false,
  // Proves to Bing and other IndexNow search engines that we own the site; not a
  // secret. Used by scripts/indexnow.mjs, served at /<key>.txt.
  indexNowKey: "2c23eba8695561a7ea6af72f54e30baf",
  org: {
    name: "PDFConvertMe",
    legalName: "XYZ Lab Pte. Ltd.",
    url: "https://xyzlab.com/",
    domain: "xyzlab.com",
    email: "hello@xyzlab.com",
    street: "160 Robinson Road, #14-04, Singapore Business Federation Center",
    locality: "Singapore",
    postalCode: "068914",
    country: "SG"
  },
  // Pages to render. Each maps a locale `pages.<id>` block to a template.
  // `locales` restricts which languages a page is built for (default: all).
  pages: [
    { id: "home", template: "hub.html", type: "hub", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "pdfToExcel", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/convert", ext: "xlsx", downloadEvent: "excel_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf" },
    { id: "pdfToWord", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/convert-word", ext: "docx", downloadEvent: "download_word", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "pdfToPpt", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/convert-ppt", ext: "pptx", downloadEvent: "download_ppt", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "tr", "ru", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "jpgToPdf", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/image-to-pdf", ext: "pdf", downloadEvent: "jpg_to_pdf_download", inputAccept: "image/jpeg,.jpg,.jpeg", acceptExt: "jpe?g", locales: ["en", "uz", "kk", "ru", "tr", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "pngToPdf", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/image-to-pdf", ext: "pdf", downloadEvent: "png_to_pdf_download", inputAccept: "image/png,.png", acceptExt: "png", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "mdToPdf", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/md-to-pdf", ext: "pdf", downloadEvent: "md_to_pdf_download", inputAccept: ".md,.markdown,text/markdown,text/x-markdown", acceptExt: "md|markdown", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "textToPdf", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/text-to-pdf", ext: "pdf", downloadEvent: "text_to_pdf_download", inputAccept: "text/plain,.txt", acceptExt: "txt", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "pdfToText", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/pdf-to-text", ext: "txt", downloadEvent: "pdf_to_text_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "pdfToAutocad", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/pdf-to-autocad", ext: "dxf", downloadEvent: "pdf_to_autocad_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "mergePdf", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/merge-pdf", ext: "pdf", downloadEvent: "merge_pdf_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", multiple: true, locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "splitPdf", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/split-pdf", ext: "zip", downloadEvent: "split_pdf_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "deletePdfPages", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/edit?op=delete", ext: "pdf", downloadEvent: "delete_pages_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", param: "pages", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "compressPdf", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/edit?op=compress", ext: "pdf", downloadEvent: "compress_pdf_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    // Landing pages for one exact size: linked from the homepage and from each
    // other, but left out of menus, footer and "related tools".
    { id: "compressTo50kb", template: "converter.html", type: "converter", category: "edit", inMenus: false, targetKb: 50, endpoint: "/api/edit?op=compress&target=50", ext: "pdf", downloadEvent: "compress_pdf_50kb_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf" },
    { id: "compressTo100kb", template: "converter.html", type: "converter", category: "edit", inMenus: false, targetKb: 100, endpoint: "/api/edit?op=compress&target=100", ext: "pdf", downloadEvent: "compress_pdf_100kb_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf" },
    { id: "compressTo200kb", template: "converter.html", type: "converter", category: "edit", inMenus: false, targetKb: 200, endpoint: "/api/edit?op=compress&target=200", ext: "pdf", downloadEvent: "compress_pdf_200kb_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf" },
    { id: "compressTo300kb", template: "converter.html", type: "converter", category: "edit", inMenus: false, targetKb: 300, endpoint: "/api/edit?op=compress&target=300", ext: "pdf", downloadEvent: "compress_pdf_300kb_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf" },
    { id: "compressTo500kb", template: "converter.html", type: "converter", category: "edit", inMenus: false, targetKb: 500, endpoint: "/api/edit?op=compress&target=500", ext: "pdf", downloadEvent: "compress_pdf_500kb_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf" },
    { id: "compressTo1mb", template: "converter.html", type: "converter", category: "edit", inMenus: false, targetKb: 1000, endpoint: "/api/edit?op=compress&target=1000", ext: "pdf", downloadEvent: "compress_pdf_1mb_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf" },
    { id: "compressTo2mb", template: "converter.html", type: "converter", category: "edit", inMenus: false, targetKb: 2000, endpoint: "/api/edit?op=compress&target=2000", ext: "pdf", downloadEvent: "compress_pdf_2mb_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf" },
    { id: "rotatePdf", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/edit?op=rotate", ext: "pdf", downloadEvent: "rotate_pdf_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", param: "angle", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "flattenPdf", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/edit?op=flatten", ext: "pdf", downloadEvent: "flatten_pdf_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "extractPages", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/edit?op=extract", ext: "pdf", downloadEvent: "extract_pages_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", param: "pages", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "watermarkPdf", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/edit?op=watermark", ext: "pdf", downloadEvent: "watermark_pdf_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", param: "text", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "addPageNumbers", template: "converter.html", type: "converter", category: "edit", endpoint: "/api/edit?op=pagenum", ext: "pdf", downloadEvent: "add_page_numbers_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "pdfToJpg", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/transform?op=pdf-to-jpg", ext: "zip", downloadEvent: "pdf_to_jpg_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "pdfToPng", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/transform?op=pdf-to-png", ext: "zip", downloadEvent: "pdf_to_png_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "extractImages", template: "converter.html", type: "converter", category: "convert", endpoint: "/api/transform?op=extract-images", ext: "zip", downloadEvent: "extract_images_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "protectPdf", template: "converter.html", type: "converter", category: "security", endpoint: "/api/transform?op=protect", ext: "pdf", downloadEvent: "protect_pdf_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", param: "password", paramType: "password", paramIn: "header", paramHeader: "x-pdf-password", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "unlockPdf", template: "converter.html", type: "converter", category: "security", endpoint: "/api/transform?op=unlock", ext: "pdf", downloadEvent: "unlock_pdf_download", inputAccept: "application/pdf,.pdf", acceptExt: "pdf", param: "password", paramType: "password", paramIn: "header", paramHeader: "x-pdf-password", locales: ["en", "ru", "tr", "kk", "uz", "es", "pt", "fr", "de", "pl", "id", "vi", "it", "nl", "ro", "sv", "zh-hans", "zh-hant"] },
    { id: "compressionTest", template: "results.html", type: "results" },
    { id: "about", template: "about.html", type: "legal" },
    { id: "terms", template: "legal.html", type: "legal", updated: "2026-12-26" },
    { id: "privacy", template: "legal.html", type: "legal", updated: "2026-12-26" }
  ]
};

// ----- Helpers -------------------------------------------------------------
const read = (p) => fs.readFileSync(p, "utf8");
const loadLocale = (loc) =>
  JSON.parse(read(path.join(SRC, "locales", `${loc}.json`)));

// Replace every {{key}} in `str` using the flat `ctx` object.
function render(str, ctx) {
  return str.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) =>
    key in ctx ? ctx[key] : ""
  );
}

// URL path (root-relative) for a given locale + page slug.
function urlPath(locale, slug) {
  const localePart = locale === config.defaultLocale ? "" : `${locale}/`;
  const slugPart = slug ? `${slug}/` : "";
  return `/${localePart}${slugPart}`;
}
const absUrl = (loc, slug) => `${config.baseUrl}${urlPath(loc, slug)}`;
// Locales a given page is built for (defaults to all configured locales).
const pageLocales = (page) => page.locales || config.locales;

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, entry.name);
    const d = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

const ld = (obj) =>
  `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;

// ----- Build ---------------------------------------------------------------
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const headTpl = read(path.join(SRC, "partials", "head.html"));
const headerTpl = read(path.join(SRC, "partials", "header.html"));
const footerTpl = read(path.join(SRC, "partials", "footer.html"));
const allLocales = config.locales.map((l) => loadLocale(l));
const defaultT = allLocales.find((l) => l.lang === config.defaultLocale);
const getLocale = (code) => allLocales.find((l) => l.lang === code);
// Icon tile on cards. File-type icons (XLS, DOC...) are drawn large, without a
// tile, so their label stays readable.
const iconTile = (id, extra = "") =>
  `<span class="tool-icon tool-icon--${categoryOf(id)}${/^(pdfTo|compressTo|\w+ToPdf$)/.test(id) ? " tool-icon--file" : ""}${extra}">${icon(id)}</span>`;
// URL of a tool page in a given locale, falling back to the default locale
// when that language doesn't have the page.
function toolHref(locale, pageId) {
  const loc = getLocale(locale);
  if (loc.pages[pageId]) return urlPath(locale, loc.pages[pageId].slug || "");
  const d = getLocale(config.defaultLocale);
  return urlPath(config.defaultLocale, d.pages[pageId].slug || "");
}

// All converter pages, in config order, and the ones listed in menus.
const toolPages = config.pages.filter((p) => p.type === "converter");
const menuPages = toolPages.filter((p) => p.inMenus !== false);
// Icons live in one cached sprite, src/assets/icons.svg; tools use their page id.
const iconsHref = `/assets/icons.svg?v=${crypto.createHash("md5").update(read(path.join(SRC, "assets", "icons.svg"))).digest("hex").slice(0, 8)}`;
const icon = (id) => `<svg class="ico" aria-hidden="true"><use href="${iconsHref}#${id}"/></svg>`;
// Category of a tool id ("convert" | "edit" | "security"), used to colour-code icon tiles.
const categoryOf = (id) => { const c = config.pages.find((p) => p.id === id); return (c && c.category) || "convert"; };

// Homepage tool groups (keyed to home.groups labels). Empty groups are skipped.
const toolGroups = [
  { key: "convertFrom", ids: ["pdfToExcel", "pdfToWord", "pdfToPpt", "pdfToText", "pdfToAutocad", "pdfToJpg", "pdfToPng", "extractImages"] },
  { key: "convertTo", ids: ["jpgToPdf", "pngToPdf", "mdToPdf", "textToPdf"] },
  { key: "organize", ids: ["mergePdf", "splitPdf", "deletePdfPages", "extractPages", "addPageNumbers", "rotatePdf"] },
  { key: "optimize", ids: ["compressPdf", "compressTo50kb", "compressTo100kb", "compressTo200kb", "compressTo300kb", "compressTo500kb", "compressTo1mb", "compressTo2mb"] },
  { key: "edit", ids: ["watermarkPdf", "flattenPdf"] },
  { key: "security", ids: ["protectPdf", "unlockPdf"] }
];
// Hero uploader: which tools to suggest for a dropped file, by extension.
const suggestByExt = {
  pdf: ["pdfToWord", "pdfToExcel", "pdfToPpt", "pdfToJpg", "compressPdf", "mergePdf", "protectPdf", "pdfToText"],
  jpg: ["jpgToPdf"], jpeg: ["jpgToPdf"], png: ["pngToPdf"],
  md: ["mdToPdf"], markdown: ["mdToPdf"], txt: ["textToPdf"]
};
// <a> links to the tools in `category` available in `locale` (labelled locally).
function toolLinksFor(locale, t, category) {
  return menuPages
    .filter((p) => (p.category || "convert") === category && pageLocales(p).includes(locale))
    .map(
      (p) =>
        `<a href="${urlPath(locale, getLocale(locale).pages[p.id].slug || "")}">${t.nav[p.id]}</a>`
    );
}
// Same, but each link is prefixed with the tool's icon (for header dropdowns).
function navLinksFor(locale, t, category) {
  return menuPages
    .filter((p) => (p.category || "convert") === category && pageLocales(p).includes(locale))
    .map(
      (p) =>
        `<a href="${urlPath(locale, getLocale(locale).pages[p.id].slug || "")}"><span class="mega-ico">${icon(p.id)}</span>${t.nav[p.id]}</a>`
    );
}
// Flag emoji per locale, for the language mega menu.
const flags = { en: "🇬🇧", ru: "🇷🇺", tr: "🇹🇷", kk: "🇰🇿", uz: "🇺🇿", es: "🇪🇸", pt: "🇧🇷", fr: "🇫🇷", de: "🇩🇪", pl: "🇵🇱", id: "🇮🇩", vi: "🇻🇳", it: "🇮🇹", nl: "🇳🇱", ro: "🇷🇴", sv: "🇸🇪", "zh-hans": "🇨🇳", "zh-hant": "🇹🇼" };

// "All Tools" mega menu: a wide dropdown with one column per tool category,
// each listing its tools (with icons) that exist in this locale.
function allToolsMenu(locale, t) {
  const section = ([cat, label]) => {
    const items = menuPages
      .filter((p) => (p.category || "convert") === cat && pageLocales(p).includes(locale))
      .map(
        (p) =>
          `<a href="${urlPath(locale, getLocale(locale).pages[p.id].slug || "")}"><span class="mega-ico">${icon(p.id)}</span>${t.nav[p.id]}</a>`
      );
    if (!items.length) return "";
    return `<h4>${label}</h4>
              ${items.join("\n              ")}`;
  };
  // Two columns: three don't fit beside the logo in the longer languages.
  const cols = [
    [["convert", t.nav.convertPdf]],
    [["edit", t.nav.editPdf], ["security", t.pages.home.groups.security]]
  ]
    .map((cats) => `<div class="mega-col">
              ${cats.map(section).filter(Boolean).join("\n              ")}
            </div>`)
    .join("\n            ");
  return `<div class="nav-dropdown nav-dropdown--mega">
        <button type="button" class="nav-dropbtn" aria-haspopup="true"><span class="menu-label">${t.nav.allTools}</span><span class="caret" aria-hidden="true">▾</span><span class="menu-ico">${icon("menu")}</span></button>
        <div class="nav-menu nav-mega">
          <div class="mega-grid">
            ${cols}
          </div>
        </div>
      </div>`;
}

// Language mega menu: a flag + native-name grid. `items` is an array of
// { code, href, current }. Shows the current language on the button.
function langMenu(locale, label, items) {
  const cur = getLocale(locale);
  const code = { "zh-hans": "简", "zh-hant": "繁" }[locale] || locale.toUpperCase();
  const links = items
    .map(
      (it) =>
        `<a href="${it.href}"${it.current ? ' class="active" aria-current="true"' : ""}><span class="flag" aria-hidden="true">${flags[it.code]}</span>${getLocale(it.code).localeName}</a>`
    )
    .join("\n        ");
  return `<div class="lang-dropdown">
      <button type="button" class="lang-btn" aria-haspopup="true"><span class="visually-hidden">${label}: </span>
        <span class="flag" aria-hidden="true">${flags[locale]}</span><span class="lang-cur">${cur.localeName}</span><span class="lang-code">${code}</span><span class="caret" aria-hidden="true">▾</span>
      </button>
      <div class="nav-menu lang-mega">
        ${links}
      </div>
    </div>`;
}

// Header dropdown + footer column for a category, or "" if it has no tools
// in this locale (e.g. Edit PDF on non-English pages).
function navGroup(locale, t, category, label) {
  const plain = toolLinksFor(locale, t, category);
  if (!plain.length) return { dropdown: "", footerCol: "" };
  const withIcons = navLinksFor(locale, t, category);
  return {
    dropdown: `<div class="nav-dropdown">
        <button type="button" class="nav-dropbtn" aria-haspopup="true">${label}<span class="caret" aria-hidden="true">▾</span></button>
        <div class="nav-menu">
          ${withIcons.join("\n          ")}
        </div>
      </div>`,
    footerCol: `<div class="footer-col">
      <h2>${label}</h2>
      ${plain.join("\n      ")}
    </div>`
  };
}

// Links between Compress PDF and its exact-size pages.
const sizePages = toolPages.filter((p) => p.targetKb);
function sizeLinks(locale, t, currentId) {
  if (!["compressPdf", "compressionTest"].includes(currentId) && !sizePages.some((p) => p.id === currentId)) return "";
  const links = ["compressPdf", ...sizePages.map((p) => p.id)]
    .filter((id) => id !== currentId)
    .map((id) => `<a class="chip" href="${toolHref(locale, id)}">${t.common.sizes[id] || t.nav[id]}</a>`);
  return `<nav class="size-links" aria-label="${t.common.exactSizes}">
      <h2>${t.common.exactSizes}</h2>
      ${links.join("\n      ")}
    </nav>`;
}

// ----- Measured compression results (scripts/measure-compression.mjs) -----
const compression = JSON.parse(read(path.join(SRC, "data", "compression.json")));
const sampleFiles = Object.keys(compression.files);
const sizeUnits = (t) => [t.common.sizes.compressTo100kb, t.common.sizes.compressTo1mb].map((x) => x.split("\u00a0")[1]);
// "154,000" -> "154 KB" / "1.2 MB" in the page's own language and units.
function fileSize(t, bytes) {
  const [kb, mb] = sizeUnits(t);
  return bytes < 1e6
    ? `${Math.round(bytes / 1000)}\u00a0${kb}`
    : `${new Intl.NumberFormat(t.lang, { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(bytes / 1e6)}\u00a0${mb}`;
}
// A close-up with its caption. `size`: "original", "standard" or a target in KB.
function closeup(t, name, size) {
  const file = { letter: "scanned-letter", photo: "report-with-pictures" }[name];
  const label = size === "original" ? t.pages.compressionTest.original : size === "standard" ? t.nav.compressPdf : t.nav[`compressTo${size}kb`];
  const src = `assets/compare/${name}-${size}.webp`;
  const ver = crypto.createHash("md5").update(fs.readFileSync(path.join(SRC, src))).digest("hex").slice(0, 8);
  return `<figure><img src="/${src}?v=${ver}" width="760" height="380" loading="lazy" decoding="async" alt="${label}: ${fileSize(t, compression.files[file][size])}" /><figcaption><strong>${label}</strong> ${fileSize(t, compression.files[file][size])}</figcaption></figure>`;
}
// Before/after on Compress PDF and its exact-size pages.
function compareSection(locale, t, page) {
  if (page.id !== "compressPdf" && !page.targetKb) return "";
  const after = [50, 100].includes(page.targetKb) ? page.targetKb : "standard";
  return `<section class="compare">
      <h2>${t.common.seeDifference}</h2>
      <div class="closeups">
        ${closeup(t, "letter", "original")}
        ${closeup(t, "letter", after)}
      </div>
      <p><a href="${toolHref(locale, "compressionTest")}">${t.common.seeResults}</a></p>
    </section>`;
}
// Body of the results page.
function resultsBody(t, p) {
  const files = compression.files;
  const targets = sizePages.map((x) => x.targetKb).reverse();
  const fill = (text) =>
    text
      .replace("{c0}", fileSize(t, files["scanned-contract"].original)).replace("{c1}", fileSize(t, files["scanned-contract"].standard))
      .replace("{r0}", fileSize(t, files["report-with-pictures"].original)).replace("{r1}", fileSize(t, files["report-with-pictures"].standard))
      .replace("{t0}", fileSize(t, files["text-document"].original)).replace("{t1}", fileSize(t, files["text-document"].standard))
      .replace(/\{k(\d+)\}/g, (_, kb) => t.common.sizes[`compressTo${kb}kb`])
      .replace("{date}", new Date(compression.measured).toLocaleDateString(t.lang, { dateStyle: "long", timeZone: "UTC" }));
  const cell = (f, kb) => (files[f][kb] > kb * 1000 ? `<td class="missed">${fileSize(t, files[f][kb])}*</td>` : `<td>${fileSize(t, files[f][kb])}</td>`);
  return `<section>
      <h2>${p.resultsHeading}</h2>
      <div class="table-scroll" role="region" aria-label="${p.resultsHeading}" tabindex="0">
      <table class="results-table">
        <thead><tr><th scope="col">${p.thFile}</th><th scope="col">${p.original}</th><th scope="col">${t.nav.compressPdf}</th>${sizePages.slice().reverse().map((x) => `<th scope="col">${t.common.sizes[x.id]}</th>`).join("")}</tr></thead>
        <tbody>
          ${sampleFiles.map((f, i) => `<tr><th scope="row">${p.fileNames[i]}</th><td>${fileSize(t, files[f].original)}</td><td>${fileSize(t, files[f].standard)}</td>${targets.map((kb) => cell(f, kb)).join("")}</tr>`).join("\n          ")}
        </tbody>
      </table>
      </div>
      <p class="table-note">${p.note}</p>
    </section>
    <section>
      <h2>${p.learnHeading}</h2>
      <ul>${p.learn.map((x) => `<li>${fill(x)}</li>`).join("")}</ul>
    </section>
    <section>
      <h2>${p.closeHeading}</h2>
      <p>${p.closeText}</p>
      <div class="closeups">
        ${["original", "standard", 100, 50].map((x) => closeup(t, "letter", x)).join("\n        ")}
      </div>
      <div class="closeups">
        ${["original", "standard"].map((x) => closeup(t, "photo", x)).join("\n        ")}
      </div>
    </section>
    <section>
      <h2>${p.howHeading}</h2>
      <p>${fill(p.how)}</p>
    </section>
    <section>
      <h2>${p.filesHeading}</h2>
      <p>${p.files}</p>
      <ul>${sampleFiles.map((f, i) => `<li><a href="/samples/${f}.pdf" download>${p.fileNames[i]}</a> (PDF, ${fileSize(t, files[f].original)})</li>`).join("")}<li><a href="/samples/results.csv" download>results.csv</a></li></ul>
    </section>`;
}

// "Related tools" section: 3 other tools (cyclic from the current one),
// localized, linking to the same-language pages. Card text reuses the hub's
// localized tool names/descriptions. Returns "" if none are available.
function relatedSection(locale, t, currentId) {
  const order = menuPages.map((p) => p.id);
  const idx = order.indexOf(order.includes(currentId) ? currentId : "compressPdf");
  const cards = [];
  for (let i = 1; i < order.length && cards.length < 6; i++) {
    const id = order[(idx + i) % order.length];
    const cfg = config.pages.find((p) => p.id === id);
    if (!pageLocales(cfg).includes(locale)) continue;
    const meta = (t.pages.home.tools || []).find((c) => c.id === id);
    const page = t.pages[id];
    if (!meta || !page) continue;
    cards.push(`<a class="tool-card" href="${urlPath(locale, page.slug || "")}">
          ${iconTile(id)}
          <span class="tool-name">${meta.name}</span>
          <span class="tool-desc">${meta.description}</span>
        </a>`);
  }
  if (!cards.length) return "";
  return `<section class="related">
      <h2>${t.common.relatedTools}</h2>
      <div class="related-grid">
        ${cards.join("\n        ")}
      </div>
    </section>`;
}
const ogImageAbs = `${config.baseUrl}${config.ogImage}`;
const footerYear = Math.max(2027, new Date().getFullYear());
const buildDate = new Date().toISOString().slice(0, 10);

// Content-hash the CSS/JS into the URL (?v=hash) so browsers/CDN always fetch
// the latest after a change, while still allowing long caching.
const assetVer = (rel) =>
  crypto.createHash("md5").update(read(path.join(SRC, rel))).digest("hex").slice(0, 8);
const cssHref = `/assets/css/styles.css?v=${assetVer("assets/css/styles.css")}`;
const jsHref = `/assets/js/app.js?v=${assetVer("assets/js/app.js")}`;

// The tools, bundled to run in the browser. app.js loads them on demand for
// files above the server's upload limit. The directory name is a content hash.
const localToolsHref = await (async () => {
  const tmp = path.join(OUT, "assets", "tools", "tmp");
  const result = await esbuild.build({
    entryPoints: [path.join(SRC, "local", "index.js")],
    outdir: tmp,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    logLevel: "error",
    metafile: true,
    define: { global: "globalThis" },
    alias: { busboy: path.join(SRC, "local", "empty.js") }, // multipart parsing is server-only
    plugins: [{
      name: "browser-platform",
      setup(b) {
        b.onResolve({ filter: /\/_(platform|canvas)\.js$/ }, (a) => ({ path: path.join(SRC, "local", path.basename(a.path).slice(1)) }));
      }
    }]
  });
  const nm = path.join(__dirname, "node_modules", "pdfjs-dist");
  fs.copyFileSync(path.join(nm, "legacy", "build", "pdf.worker.min.js"), path.join(tmp, "pdf.worker.min.js"));
  copyDir(path.join(nm, "cmaps"), path.join(tmp, "cmaps"));
  copyDir(path.join(nm, "standard_fonts"), path.join(tmp, "standard_fonts"));
  copyDir(path.join(__dirname, "api", "_fonts"), path.join(tmp, "fonts"));
  const hash = crypto.createHash("md5");
  for (const f of Object.keys(result.metafile.outputs).sort()) hash.update(read(path.join(__dirname, f)));
  const dir = hash.digest("hex").slice(0, 8);
  fs.renameSync(tmp, path.join(OUT, "assets", "tools", dir));
  return `/assets/tools/${dir}/index.js`;
})();

const privacySlug = defaultT.pages.privacy.slug || "privacy";
const termsSlug = defaultT.pages.terms.slug || "terms";

// Precompute hreflang alternates per page id (only the locales it's built for).
const altsByPage = {};
for (const page of config.pages) {
  const links = pageLocales(page).map((code) => ({
    hreflang: code,
    href: absUrl(code, getLocale(code).pages[page.id].slug || "")
  }));
  links.push({
    hreflang: "x-default",
    href: absUrl(config.defaultLocale, defaultT.pages[page.id].slug || "")
  });
  altsByPage[page.id] = links;
}

// Who owns the site, for the bottom of every page.
const footerLegal = (t) => ({
  footerProperty: t.footer.property.replace("{x}", `<a href="${config.org.url}">${config.org.domain}</a>`),
  footerMadeIn: t.footer.madeIn,
  footerCompany: `${config.org.legalName} · ${config.org.street}, ${config.org.locality} ${config.org.postalCode} · <a href="mailto:${config.org.email}">${config.org.email}</a>`
});

// Reusable Organization + WebSite structured data.
const orgId = `${config.baseUrl}/#organization`;
const siteId = `${config.baseUrl}/#website`;
const orgLd = {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": orgId,
  name: config.org.name,
  url: `${config.baseUrl}/`,
  logo: `${config.baseUrl}/assets/icons/icon-512.png`,
  email: config.org.email,
  parentOrganization: {
    "@type": "Organization",
    name: config.org.legalName,
    url: config.org.url,
    email: config.org.email,
    address: {
      "@type": "PostalAddress",
      streetAddress: config.org.street,
      addressLocality: config.org.locality,
      postalCode: config.org.postalCode,
      addressCountry: config.org.country
    }
  }
};

const sitemapEntries = [];

// Real "last changed" dates for the sitemap: a page keeps its date until its
// visible text, title or description changes. Commit src/lastmod.json after
// building, or the live build will date changed pages itself.
const lastmodFile = path.join(SRC, "lastmod.json");
const lastmodOld = fs.existsSync(lastmodFile) ? JSON.parse(read(lastmodFile)) : {};
const lastmodNew = {};
function lastmod(route, html, pdata) {
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>")).replace(/<script[\s\S]*?<\/script>|<[^>]+>/g, " ").replace(/\s+/g, " ");
  const hash = crypto.createHash("md5").update(pdata.title + pdata.metaDescription + main).digest("hex").slice(0, 10);
  const old = lastmodOld[route];
  lastmodNew[route] = old && old[0] === hash ? old : [hash, buildDate];
  return lastmodNew[route][1];
}

for (const locale of config.locales) {
  const t = loadLocale(locale);

  for (const page of config.pages) {
    const locs = pageLocales(page);
    if (!locs.includes(locale)) continue; // page not built for this language
    const pdata = t.pages[page.id];
    const slug = pdata.slug || "";
    const route = urlPath(locale, slug);
    const canonical = `${config.baseUrl}${route}`;

    // The hub homepage offers every language (pointing to each language's
    // root); other pages only list the locales they're actually built for.
    const switcherLocales = page.type === "hub" ? config.locales : locs;
    const langItems = switcherLocales.map((code) => {
      const o = getLocale(code);
      const href =
        page.type === "hub" ? urlPath(code, "") : urlPath(code, o.pages[page.id].slug || "");
      return { code, href, current: code === locale };
    });
    const langOptions = langItems
      .map((it) => `<option value="${it.href}"${it.current ? " selected" : ""}>${getLocale(it.code).localeName}</option>`)
      .join("\n        ");

    const hreflang = altsByPage[page.id]
      .map((a) => `<link rel="alternate" hreflang="${a.hreflang}" href="${a.href}" />`)
      .join("\n  ");

    const ogLocaleAlternates = locs
      .filter((code) => code !== locale && config.ogLocaleMap[code])
      .map(
        (code) =>
          `<meta property="og:locale:alternate" content="${config.ogLocaleMap[code]}" />`
      )
      .join("\n  ");

    // ----- structured data (JSON-LD) -----
    const websiteLd = {
      "@context": "https://schema.org",
      "@type": "WebSite",
      "@id": siteId,
      name: config.org.name,
      url: `${config.baseUrl}/`,
      inLanguage: config.locales,
      publisher: { "@id": orgId }
    };
    const ldBlocks = [orgLd, websiteLd];

    if (page.type === "converter") {
      ldBlocks.push({
        "@context": "https://schema.org",
        "@type": "WebApplication",
        name: t.nav[page.id],
        url: canonical,
        applicationCategory: "UtilitiesApplication",
        operatingSystem: "Any",
        browserRequirements: "Requires JavaScript",
        isAccessibleForFree: true,
        isPartOf: { "@id": siteId },
        provider: { "@id": orgId },
        inLanguage: t.lang,
        description: pdata.metaDescription,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" }
      });
      if (pdata.faq && pdata.faq.items) {
        ldBlocks.push({
          "@context": "https://schema.org",
          "@type": "FAQPage",
          inLanguage: t.lang,
          mainEntity: pdata.faq.items.map((it) => ({
            "@type": "Question",
            name: it.q,
            acceptedAnswer: { "@type": "Answer", text: it.a }
          }))
        });
      }
      if (pdata.howTo && pdata.howTo.steps) {
        ldBlocks.push({
          "@context": "https://schema.org",
          "@type": "HowTo",
          name: pdata.howTo.heading,
          inLanguage: t.lang,
          step: pdata.howTo.steps.map((s, i) => ({
            "@type": "HowToStep",
            position: i + 1,
            name: s.title,
            text: s.text
          }))
        });
      }
      ldBlocks.push({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: t.nav.home, item: absUrl(locale, "") },
          { "@type": "ListItem", position: 2, name: t.nav[page.id], item: canonical }
        ]
      });
    } else if (page.type === "results") {
      ldBlocks.push({
        "@context": "https://schema.org",
        "@type": "Dataset",
        name: pdata.h1,
        description: `${pdata.metaDescription} ${pdata.intro}`,
        url: canonical,
        inLanguage: t.lang,
        isAccessibleForFree: true,
        dateModified: compression.measured,
        creator: { "@id": orgId },
        variableMeasured: "PDF file size in bytes",
        distribution: { "@type": "DataDownload", encodingFormat: "text/csv", contentUrl: `${config.baseUrl}/samples/results.csv` }
      });
      ldBlocks.push({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: t.nav.home, item: absUrl(locale, "") },
          { "@type": "ListItem", position: 2, name: t.nav.compressPdf, item: `${config.baseUrl}${toolHref(locale, "compressPdf")}` },
          { "@type": "ListItem", position: 3, name: pdata.h1, item: canonical }
        ]
      });
    } else if (page.type === "legal") {
      ldBlocks.push({
        "@context": "https://schema.org",
        "@type": page.id === "about" ? "AboutPage" : "WebPage",
        name: pdata.h1,
        url: canonical,
        inLanguage: t.lang,
        description: pdata.metaDescription,
        isPartOf: { "@id": siteId },
        about: { "@id": orgId }
      });
      ldBlocks.push({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: t.nav.home, item: absUrl(locale, "") },
          { "@type": "ListItem", position: 2, name: pdata.h1, item: canonical }
        ]
      });
    } else if (page.type === "hub" && pdata.faq && pdata.faq.items) {
      ldBlocks.push({
        "@context": "https://schema.org",
        "@type": "FAQPage",
        inLanguage: t.lang,
        mainEntity: pdata.faq.items.map((it) => ({
          "@type": "Question",
          name: it.q,
          acceptedAnswer: { "@type": "Answer", text: it.a }
        }))
      });
    }
    const jsonLd = ldBlocks.map(ld).join("\n  ");

    // ----- context -----
    const ctx = {
      lang: t.lang,
      dir: t.dir,
      homeHref: urlPath(locale, ""),
      brandIcon: icon("brand"),
      dropIcon: icon("drop"),
      privacyHref: urlPath(locale, privacySlug),
      termsHref: urlPath(locale, termsSlug),
      canonical,
      robots: "",
      hreflang,
      ogImage: ogImageAbs,
      ogLocale: config.ogLocaleMap[locale],
      ogLocaleAlternates,
      jsonLd,
      year: footerYear,
      siteName: t.site.name,
      cssHref,
      jsHref,
      navHome: t.nav.home,
      navConvertPdf: t.nav.convertPdf,
      navConvertLinks: navLinksFor(locale, t, "convert").join("\n          "),
      footerConvertLinks: toolLinksFor(locale, t, "convert").join("\n      "),
      editDropdown: navGroup(locale, t, "edit", t.nav.editPdf).dropdown,
      footerEditCol:
        navGroup(locale, t, "edit", t.nav.editPdf).footerCol +
        navGroup(locale, t, "security", t.pages.home.groups.security).footerCol,
      allToolsMenu: allToolsMenu(locale, t),
      langMenu: langMenu(locale, t.common.languageLabel, langItems),
      languageLabel: t.common.languageLabel,
      langOptions,
      footerRights: t.footer.rights,
      footerTagline: t.footer.tagline,
      footerLegalHeading: t.footer.legalHeading,
      ...footerLegal(t),
      aboutHref: urlPath(t.lang, defaultT.pages.about.slug),
      footerAbout: t.footer.about,
      footerPrivacy: t.footer.privacy,
      footerTerms: t.footer.terms,
      footerSitemap: t.footer.sitemap,
      title: pdata.title,
      metaDescription: pdata.metaDescription,
      h1: pdata.h1
    };

    if (page.type === "converter") {
      ctx.breadcrumbName = t.nav[page.id];
      ctx.trustNote = t.common.trustNote.replace(
        "{type}",
        { pdf: "PDF", "jpe?g": "JPG", png: "PNG", "md|markdown": "Markdown", txt: "TXT" }[page.acceptExt] || ""
      );
      ctx.relatedSection = relatedSection(locale, t, page.id);
      ctx.endpoint = page.endpoint;
      ctx.localToolsHref = localToolsHref;
      ctx.targetAttrs = page.targetKb
        ? `\n            data-target-bytes="${page.targetKb * 1000}"\n            data-msg-missed="${pdata.uploader.missed}"`
        : "";
      ctx.category = categoryOf(page.id);
      ctx.toolIcon = iconTile(page.id, " tool-icon--lg");
      ctx.sizeLinks = sizeLinks(locale, t, page.id);
      ctx.sizeUnits = sizeUnits(t).join("|");
      ctx.compareSection = compareSection(locale, t, page);
      // A small sample is enough for the small targets; the others need a big one.
      const sample = page.targetKb && page.targetKb <= 200 ? "scanned-letter" : "scanned-contract";
      ctx.sampleButton = page.id === "compressPdf" || page.targetKb
        ? `<button type="button" id="sampleBtn" class="btn-sample" data-sample="/samples/${sample}.pdf">${t.common.trySample}</button>`
        : "";
      ctx.downloadExt = page.ext;
      ctx.downloadEvent = page.downloadEvent;
      ctx.inputAccept = page.inputAccept;
      ctx.acceptExt = page.acceptExt;
      ctx.fileMultiple = page.multiple ? " multiple" : "";
      ctx.paramField = page.param
        ? `<label class="param-label" for="paramInput">${pdata.paramPlaceholder || ""}</label>
        <input id="paramInput" class="param-input" type="${page.paramType || "text"}" data-param="${page.param}"${page.paramIn === "header" ? ` data-param-in="header" data-param-header="${page.paramHeader || "x-pdf-password"}"` : ""}${page.paramType === "password" ? ' autocomplete="off" spellcheck="false"' : ""} />`
        : "";
      ctx.errorCopy = JSON.stringify(t.common.errors).replace(/</g, "\\u003c");
      ctx.subtitle = pdata.subtitle;
      ctx.uploaderDropText = pdata.uploader.dropText;
      ctx.uploaderHint = pdata.uploader.hint;
      ctx.uploaderButton = pdata.uploader.button;
      ctx.uploaderConverting = pdata.uploader.converting;
      ctx.uploaderDownloadReady = pdata.uploader.downloadReady;
      ctx.uploaderDownload = pdata.uploader.download;
      ctx.uploaderConvertAnother = t.common.convertAnother || "Convert another";
      ctx.uploaderErrorGeneric = pdata.uploader.errorGeneric;
      ctx.uploaderErrorFileType = pdata.uploader.errorFileType;
      ctx.uploaderErrorTooLarge = pdata.uploader.errorTooLarge;
      ctx.uploaderErrorMin = pdata.uploader.errorMin || "";
      ctx.howToHeading = pdata.howTo.heading;
      ctx.howToList = pdata.howTo.steps
        .map(
          (s, i) =>
            `<li class="step">
          <span class="step-num">${i + 1}</span>
          <div class="step-body"><h3>${s.title}</h3><p>${s.text}</p></div>
        </li>`
        )
        .join("\n        ");
      // Benefits section is optional — only render it when present.
      if (pdata.benefits && pdata.benefits.items && pdata.benefits.items.length) {
        const benefitsList = pdata.benefits.items
          .map((f) => `<div class="benefit"><h3>${f.title}</h3><p>${f.text}</p></div>`)
          .join("\n        ");
        ctx.benefitsSection = `<section class="benefits">
      <h2>${pdata.benefits.heading}</h2>
      <p class="benefits-intro">${pdata.benefits.intro}</p>
      <div class="benefits-grid">
        ${benefitsList}
      </div>
    </section>`;
      } else {
        ctx.benefitsSection = "";
      }
      // Use-cases section (optional): "who it's for" — H3 + paragraph per item.
      ctx.useCasesSection = pdata.useCases && pdata.useCases.items && pdata.useCases.items.length
        ? `<section class="use-cases">
      <h2>${pdata.useCases.heading}</h2>
      <div class="use-cases-grid">
        ${pdata.useCases.items.map((u) => `<div class="use-case">${u.title ? `<h3>${u.title}</h3>` : ""}<p>${u.text}</p></div>`).join("\n        ")}
      </div>
    </section>`
        : "";
      // Tips & limitations section (optional).
      ctx.tipsSection = pdata.tips && pdata.tips.items && pdata.tips.items.length
        ? `<section class="tips">
      <h2>${pdata.tips.heading}</h2>
      <ul class="tips-list">
        ${pdata.tips.items.map((u) => `<li>${u.title ? `<strong>${u.title}${/[?？]$/.test(u.title) ? "" : ":"}</strong> ` : ""}${u.text}</li>`).join("\n        ")}
      </ul>
    </section>`
        : "";
      // FAQ section (optional).
      ctx.faqSection = pdata.faq
        ? `<section class="faq">
      <h2>${pdata.faq.heading}</h2>
      <div class="faq-list">
        ${pdata.faq.items
          .map(
            (it) =>
              `<details class="faq-item" open><summary>${it.q}</summary><p>${it.a}</p></details>`
          )
          .join("\n        ")}
      </div>
    </section>`
        : "";
    } else if (page.type === "hub") {
      ctx.subtitle = pdata.subtitle;
      ctx.toolsHeading = pdata.toolsHeading;
      const builtForLocale = (id) => pageLocales(config.pages.find((p) => p.id === id) || {}).includes(locale);
      const cardOf = (id) => {
        const tp = getLocale(locale).pages[id];
        const meta = (pdata.tools || []).find((c) => c.id === id);
        if (!tp || !meta) return "";
        const badge = meta.badge ? `<span class="tool-badge">${meta.badge}</span>` : "";
        return `<a class="tool-card" href="${urlPath(locale, tp.slug || "")}">
          ${iconTile(id)}
          <span class="tool-name">${meta.name}${badge}</span>
          <span class="tool-desc">${meta.description}</span>
        </a>`;
      };

      // Category-grouped grid (falls back to a flat grid before groups exist).
      if (pdata.groups) {
        ctx.groupedTools = toolGroups
          .map((g) => {
            const cards = g.ids.filter(builtForLocale).map(cardOf).filter(Boolean);
            if (!cards.length) return "";
            return `<section class="tool-group">
        <h2>${pdata.groups[g.key]}</h2>
        <div class="tools-grid">
          ${cards.join("\n          ")}
        </div>
      </section>`;
          })
          .filter(Boolean)
          .join("\n      ");
      } else {
        ctx.groupedTools = `<section class="tools">
        <h2>${pdata.toolsHeading}</h2>
        <div class="tools-grid">
          ${(pdata.tools || []).map((c) => cardOf(c.id)).join("\n          ")}
        </div>
      </section>`;
      }

      // Hero uploader + per-filetype tool suggestions (JSON read by app.js).
      if (pdata.heroUploader) {
        const hu = pdata.heroUploader;
        const suggest = {};
        for (const ext in suggestByExt) {
          suggest[ext] = suggestByExt[ext].filter(builtForLocale).map((id) => {
            const tp = getLocale(locale).pages[id];
            const meta = (pdata.tools || []).find((c) => c.id === id);
            return tp && meta ? { name: meta.name, href: urlPath(locale, tp.slug || "") } : null;
          }).filter(Boolean);
        }
        const suggestJson = JSON.stringify(suggest).replace(/</g, "\\u003c");
        ctx.heroUploaderSection = `<div class="hero-upload" id="heroUpload">
      <label class="drop-zone drop-zone--hero" for="heroFile">
        <span class="drop-icon">${icon("drop")}</span>
        <span class="drop-text">${hu.dropText}</span>
        <span class="drop-hint">${hu.hint}</span>
        <input id="heroFile" type="file" accept=".pdf,.jpg,.jpeg,.png,.md,.markdown,.txt" hidden />
      </label>
      ${config.heroUrlImport ? `<div class="hero-url">
        <span class="hero-url-label">${hu.urlLabel}</span>
        <div class="hero-url-row">
          <input id="heroUrl" type="url" class="param-input" placeholder="${hu.urlPlaceholder}" aria-label="${hu.urlPlaceholder}" />
          <button type="button" id="heroUrlBtn" class="btn-primary btn-inline">${hu.urlButton}</button>
        </div>
      </div>` : ""}
      <div id="heroSuggest" class="hero-suggest" hidden aria-live="polite">
        <p class="hero-suggest-heading" id="heroSuggestHeading"></p>
        <div class="hero-suggest-list"></div>
        <a class="hero-suggest-browse" href="#all-tools">${hu.orBrowse}</a>
      </div>
      <script type="application/json" id="heroSuggestData">${suggestJson}</script>
      <script type="application/json" id="heroSuggestCopy">${JSON.stringify({ heading: hu.suggestHeading, none: hu.suggestNone }).replace(/</g, "\\u003c")}</script>
    </div>`;
      } else {
        ctx.heroUploaderSection = "";
      }

      // Three short promises under the headline, reusing the "why us" titles.
      ctx.heroPoints = pdata.whyUs
        ? `<ul class="hero-points">${pdata.whyUs.items.slice(0, 3).map((x) => `<li>${icon("check")}${x.title}</li>`).join("")}</ul>`
        : "";

      // How it works (optional until translated).
      ctx.howItWorksSection = pdata.howItWorks
        ? `<section class="how-to">
      <h2>${pdata.howItWorks.heading}</h2>
      <ol class="steps-list">
        ${pdata.howItWorks.steps.map((s, i) => `<li class="step"><span class="step-num">${i + 1}</span><div class="step-body"><h3>${s.title}</h3><p>${s.text}</p></div></li>`).join("\n        ")}
      </ol>
    </section>`
        : "";

      // Why us (optional).
      ctx.whyUsSection = pdata.whyUs
        ? `<section class="benefits">
      <h2>${pdata.whyUs.heading}</h2>
      <div class="benefits-grid">
        ${pdata.whyUs.items.map((f) => `<div class="benefit"><h3>${f.title}</h3><p>${f.text}</p></div>`).join("\n        ")}
      </div>
    </section>`
        : "";

      // Homepage FAQ (optional).
      ctx.homeFaqSection = pdata.faq
        ? `<section class="faq">
      <h2>${pdata.faq.heading}</h2>
      <div class="faq-list">
        ${pdata.faq.items.map((it) => `<details class="faq-item"><summary>${it.q}</summary><p>${it.a}</p></details>`).join("\n        ")}
      </div>
    </section>`
        : "";
    } else if (page.type === "results") {
      ctx.intro = pdata.intro;
      ctx.resultsBody = resultsBody(t, pdata);
      ctx.sizeLinks = sizeLinks(locale, t, "compressionTest");
    } else if (page.type === "legal") {
      ctx.lastUpdatedLabel = pdata.lastUpdatedLabel;
      ctx.intro = pdata.intro;
      if (page.updated) ctx.lastUpdated = new Date(page.updated).toLocaleDateString(t.lang, { dateStyle: "long", timeZone: "UTC" });
      ctx.sectionsHtml = pdata.sections
        .map(
          (s) =>
            `<section class="legal-section">
          <h2>${s.heading}</h2>
          ${s.body
            .map((p) => (Array.isArray(p) ? `<ul>${p.map((li) => `<li>${li}</li>`).join("")}</ul>` : `<p>${p}</p>`))
            .join("\n          ")}
        </section>`
        )
        .join("\n        ");
    }

    ctx.head = render(headTpl, ctx);
    ctx.header = render(headerTpl, ctx);
    ctx.footer = render(footerTpl, ctx);

    const html = render(read(path.join(SRC, "templates", page.template)), ctx);
    const outDir = path.join(OUT, route);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "index.html"), html);
    sitemapEntries.push({ loc: canonical, pageId: page.id, type: page.type, lastmod: lastmod(route, html, pdata) });
    console.log(`✓ ${locale}/${page.id} → ${route}`);
  }
}

// ----- 404 page (single, default locale, noindex) -----
{
  const t = defaultT;
  const langItems = config.locales.map((code) => ({ code, href: urlPath(code, ""), current: code === t.lang }));
  const langOptions = langItems
    .map((it) => `<option value="${it.href}"${it.current ? " selected" : ""}>${getLocale(it.code).localeName}</option>`)
    .join("\n        ");
  const ctx = {
    lang: t.lang,
    dir: t.dir,
    homeHref: urlPath(t.lang, ""),
    brandIcon: icon("brand"),
    privacyHref: urlPath(t.lang, t.pages.privacy.slug || ""),
    termsHref: urlPath(t.lang, t.pages.terms.slug || ""),
    canonical: `${config.baseUrl}/404`,
    robots: '<meta name="robots" content="noindex" />',
    hreflang: "",
    ogImage: ogImageAbs,
    ogLocale: config.ogLocaleMap[t.lang],
    ogLocaleAlternates: "",
    jsonLd: "",
    year: footerYear,
    siteName: t.site.name,
    cssHref,
    jsHref,
    navHome: t.nav.home,
    navConvertPdf: t.nav.convertPdf,
    navConvertLinks: navLinksFor(t.lang, t, "convert").join("\n          "),
    footerConvertLinks: toolLinksFor(t.lang, t, "convert").join("\n      "),
    editDropdown: navGroup(t.lang, t, "edit", t.nav.editPdf).dropdown,
    footerEditCol:
      navGroup(t.lang, t, "edit", t.nav.editPdf).footerCol +
      navGroup(t.lang, t, "security", t.pages.home.groups.security).footerCol,
    allToolsMenu: allToolsMenu(t.lang, t),
    langMenu: langMenu(t.lang, t.common.languageLabel, langItems),
    languageLabel: t.common.languageLabel,
    langOptions,
    footerRights: t.footer.rights,
    footerTagline: t.footer.tagline,
    footerLegalHeading: t.footer.legalHeading,
    ...footerLegal(t),
      aboutHref: urlPath(t.lang, defaultT.pages.about.slug),
      footerAbout: t.footer.about,
    footerPrivacy: t.footer.privacy,
    footerTerms: t.footer.terms,
    footerSitemap: t.footer.sitemap,
    title: t.meta.notFoundTitle,
    metaDescription: t.meta.notFoundDescription,
    notFoundText: t.meta.notFoundText,
    notFoundHome: t.meta.notFoundHome
  };
  ctx.head = render(headTpl, ctx);
  ctx.header = render(headerTpl, ctx);
  ctx.footer = render(footerTpl, ctx);
  fs.writeFileSync(
    path.join(OUT, "404.html"),
    render(read(path.join(SRC, "templates", "404.html")), ctx)
  );
  console.log("✓ 404 → /404.html");
}

// Static assets
copyDir(path.join(SRC, "assets"), path.join(OUT, "assets"));
copyDir(path.join(SRC, "samples"), path.join(OUT, "samples"));
fs.writeFileSync(
  path.join(OUT, "samples", "results.csv"),
  ["file,original_bytes,standard_bytes," + sizePages.map((p) => `target_${p.targetKb}kb_bytes`).join(",")]
    .concat(sampleFiles.map((f) => [`${f}.pdf`, compression.files[f].original, compression.files[f].standard, ...sizePages.map((p) => compression.files[f][p.targetKb])].join(",")))
    .join("\n") + "\n"
);

// site.webmanifest
fs.writeFileSync(
  path.join(OUT, "site.webmanifest"),
  JSON.stringify(
    {
      name: "PDFConvertMe",
      short_name: "PDFConvertMe",
      description: defaultT.meta.manifestDescription,
      start_url: "/",
      display: "standalone",
      background_color: "#ffffff",
      theme_color: "#fff1cf",
      icons: [
        { src: "/assets/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/assets/icons/icon-512.png", sizes: "512x512", type: "image/png" }
      ]
    },
    null,
    2
  )
);

// sitemap.xml (with lastmod + hreflang alternates) + robots.txt
// Per-page-type sitemap hints (changefreq is advisory; priority is relative).
const sitemapMeta = {
  results: { changefreq: "monthly", priority: "0.7" },
  hub: { changefreq: "weekly", priority: "1.0" },
  converter: { changefreq: "weekly", priority: "0.9" },
  legal: { changefreq: "yearly", priority: "0.3" }
};
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${sitemapEntries
  .map((e) => {
    const m = sitemapMeta[e.type] || { changefreq: "monthly", priority: "0.5" };
    return `  <url>
    <loc>${e.loc}</loc>
    <lastmod>${e.lastmod}</lastmod>
    <changefreq>${m.changefreq}</changefreq>
    <priority>${m.priority}</priority>
${altsByPage[e.pageId]
  .map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${a.href}" />`)
  .join("\n")}
  </url>`;
  })
  .join("\n")}
</urlset>
`;
fs.writeFileSync(path.join(OUT, "sitemap.xml"), sitemap);
fs.writeFileSync(path.join(OUT, `${config.indexNowKey}.txt`), config.indexNowKey);
fs.writeFileSync(lastmodFile, `{\n${Object.entries(lastmodNew).map(([r, v]) => `${JSON.stringify(r)}: ${JSON.stringify(v)}`).join(",\n")}\n}\n`);
fs.writeFileSync(
  path.join(OUT, "robots.txt"),
  `User-agent: *\nAllow: /\nSitemap: ${config.baseUrl}/sitemap.xml\n`
);

// ads.txt — authorizes Google AdSense to sell this site's inventory.
// f08c47fec0942fa0 is Google's fixed AdSense certification authority id.
fs.writeFileSync(
  path.join(OUT, "ads.txt"),
  `google.com, ${config.adsensePublisherId}, DIRECT, f08c47fec0942fa0\n`
);

// Language display names + prose lists, shared by llms.txt and llms-full.txt
// so the advertised language set always matches config.locales.
const langEnglishNames = {
  en: "English", ru: "Russian", tr: "Turkish", kk: "Kazakh", uz: "Uzbek",
  es: "Spanish", pt: "Portuguese", fr: "French", de: "German", pl: "Polish",
  id: "Indonesian", vi: "Vietnamese", it: "Italian", nl: "Dutch", ro: "Romanian", sv: "Swedish",
  "zh-hans": "Chinese (Simplified)", "zh-hant": "Chinese (Traditional)",
};
const oxford = (arr) => (arr.length <= 1 ? arr[0] || "" : `${arr.slice(0, -1).join(", ")}, and ${arr[arr.length - 1]}`);
const langNamesProse = oxford(config.locales.map((c) => langEnglishNames[c] || c));
const langNamesWithPrefix = oxford(config.locales.map((c) =>
  `${langEnglishNames[c] || c} (\`${c === config.defaultLocale ? "/" : "/" + c + "/"}\`)`));
// Non-default locales only, for "also available in …" (plain /xx/ prefixes).
const altLangsWithPrefix = oxford(config.locales
  .filter((c) => c !== config.defaultLocale)
  .map((c) => `${langEnglishNames[c] || c} (/${c}/)`));

const aboutSite = `${config.org.name} is owned and operated by ${config.org.legalName} (${config.org.domain}), ${config.org.locality}. Tools are used from the browser, with nothing to install.`;
const keyFacts = `## Key facts
- Price: free, with no sign-up, no subscription, and no watermark added to results.
- Limits: 20 MB per file; up to 40 MB in total when merging PDFs.
- Privacy: files up to about 4 MB are sent over an encrypted connection, processed in memory, and not kept. Larger files are processed in the visitor's own browser and never uploaded.
- Exact-size compression: a PDF can be compressed to at most ${oxford(sizePages.map((p) => defaultT.common.sizes[p.id])).replace(", and ", ", or ")}. If a file cannot get that small, the tool says so and returns the smallest version.
- Measured on ${compression.measured}: ${sampleFiles.map((f, i) => `${defaultT.pages.compressionTest.fileNames[i].toLowerCase()}: ${fileSize(defaultT, compression.files[f].original)} to ${fileSize(defaultT, compression.files[f].standard)}`).join("; ")}. Method and files: ${absUrl(config.defaultLocale, defaultT.pages.compressionTest.slug)}
- Scanned PDFs: PDF to Word, Excel, PowerPoint, and TXT need a text layer (no OCR). PDF to JPG/PNG, compression, and page tools work with scans.
- Works on Windows, Mac, Linux, Android, and iOS in a current browser.
- Owner: ${config.org.legalName}, ${config.org.street}, ${config.org.locality} ${config.org.postalCode}. Contact: ${config.org.email}.`;

// llms.txt — structured site summary for LLMs (https://llmstxt.org/).
// Generated from the English locale so it stays in sync with the tool list.
{
  const t = defaultT;
  const cardById = Object.fromEntries((t.pages.home.tools || []).map((c) => [c.id, c]));
  const linkFor = (id) => {
    const page = t.pages[id];
    const c = cardById[id];
    const name = c ? c.name : t.nav[id];
    const desc = c && c.description ? `: ${c.description}` : "";
    return `- [${name}](${absUrl(config.defaultLocale, page.slug || "")})${desc}`;
  };
  const convertLinks = toolPages
    .filter((p) => (p.category || "convert") === "convert")
    .map((p) => linkFor(p.id));
  const editLinks = toolPages
    .filter((p) => p.category === "edit")
    .map((p) => linkFor(p.id));
  const securityLinks = toolPages
    .filter((p) => p.category === "security")
    .map((p) => linkFor(p.id));

  const llms = `# ${config.org.name}

> Free online PDF tools to convert, edit, merge, split, compress, and extract PDFs. Fast and secure, with no sign-up — available in ${config.locales.length} languages: ${langNamesProse}.

${aboutSite}

${keyFacts}

## Convert PDF
${convertLinks.join("\n")}

## Edit PDF
${editLinks.join("\n")}

## Secure PDF
${securityLinks.join("\n")}

## About and legal
- [About](${absUrl(config.defaultLocale, defaultT.pages.about.slug)}): Who runs ${config.org.name}, how files are handled, why it is free, and what it can't do.
- [Privacy Policy](${absUrl(config.defaultLocale, privacySlug)}): How ${config.org.name} handles your files and personal data.
- [Terms and Conditions](${absUrl(config.defaultLocale, termsSlug)}): The terms governing use of ${config.org.name}.

## Languages
Every tool page is available in ${langNamesWithPrefix}. Add the tool slug after a language prefix — for example, ${config.baseUrl}/ru/merge-pdf/.

## Optional
- [Sitemap](${config.baseUrl}/sitemap.xml): Every page across all languages, with hreflang alternates.
`;
  fs.writeFileSync(path.join(OUT, "llms.txt"), llms);
}

// llms-full.txt — full English content of every tool inlined in one file, for
// LLMs that prefer to read everything without crawling each page.
{
  const t = defaultT;
  const parts = [
    `# ${config.org.name}`,
    "",
    `> Free online PDF tools to convert, edit, merge, split, compress, and extract PDFs. Fast and secure, with no sign-up. Available in ${config.locales.length} languages: ${langNamesProse}.`,
    "",
    keyFacts,
    "",
    `${aboutSite} This file contains the full English content of every tool; each tool is also available in ${altLangsWithPrefix} by adding the language prefix before the slug.`
  ];
  for (const p of toolPages) {
    const pd = t.pages[p.id];
    if (!pd) continue;
    parts.push("", "---", "", `## ${pd.h1}`, "", `URL: ${absUrl(config.defaultLocale, pd.slug || "")}`);
    if (pd.subtitle) parts.push("", pd.subtitle);
    if (pd.howTo && pd.howTo.steps) {
      parts.push("", `### ${pd.howTo.heading}`, "");
      pd.howTo.steps.forEach((s, i) => parts.push(`${i + 1}. **${s.title}** — ${s.text}`));
    }
    if (pd.faq && pd.faq.items) {
      parts.push("", `### ${pd.faq.heading}`, "");
      pd.faq.items.forEach((it) => parts.push(`**${it.q}**`, "", it.a, ""));
    }
  }
  fs.writeFileSync(path.join(OUT, "llms-full.txt"), parts.join("\n") + "\n");
}

console.log("\nBuild complete → public/");
