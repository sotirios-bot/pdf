# Embedded CJK font

`wqy-zenhei-cjk.ttf` is **WenQuanYi Zen Hei** (文泉驛正黑), sub-font 0 extracted
from the Debian `fonts-wqy-zenhei` package and subset to Chinese-relevant
Unicode ranges (Latin, punctuation, kana, bopomofo, CJK Unified + Ext-A +
Compatibility Ideographs, and fullwidth forms; Hangul dropped).

It is embedded by the `text-to-pdf` and `md-to-pdf` serverless functions so
that uploaded Chinese (Simplified and Traditional) text renders in the
generated PDF instead of appearing as missing glyphs. pdf-lib subsets the
font again on output, so produced PDFs only carry the glyphs actually used.

Licensed under **GPL-2 with the Font embedding exception** (see
`WenQuanYi-Zen-Hei.LICENSE.txt`), which explicitly permits embedding the font
into documents. Covers both Simplified and Traditional Chinese glyphs.
