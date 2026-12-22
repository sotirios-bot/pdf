# Embedded fonts

`Liberation*.ttf` (Liberation 2.x, SIL OFL 1.1 — see `Liberation.LICENSE.txt`)
cover Latin, Cyrillic, Greek and Vietnamese for the text, Markdown and
watermark tools. They are used whenever text needs more than the built-in
Western European Helvetica/Courier.

## CJK font

`wqy-zenhei-cjk.ttf` is **WenQuanYi Zen Hei** (文泉驛正黑), sub-font 0 extracted
from the Debian `fonts-wqy-zenhei` package and subset to Chinese-relevant
Unicode ranges (Latin, punctuation, kana, bopomofo, CJK Unified + Ext-A +
Compatibility Ideographs, and fullwidth forms; Hangul dropped).

It is embedded by the `text-to-pdf` and `md-to-pdf` serverless functions so
that uploaded Chinese (Simplified and Traditional) text renders in the
generated PDF instead of appearing as missing glyphs. pdf-lib subsets the
font again on output, so produced PDFs only carry the glyphs actually used.

Glyph records are padded to 4 bytes (`font["glyf"].padding = 4` in fontTools).
Keep that when regenerating: pdf-lib's subsetter drops the outline of any glyph
whose record has an odd length, leaving invisible characters.

Licensed under **GPL-2 with the Font embedding exception** (see
`WenQuanYi-Zen-Hei.LICENSE.txt`), which explicitly permits embedding the font
into documents. Covers both Simplified and Traditional Chinese glyphs.
