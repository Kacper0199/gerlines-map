# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "brotli>=1.1",
#   "fonttools>=4.54",
# ]
# ///
"""Writes src/fonts/*.woff2: the Overpass and Overpass Mono subsets of Fontsource with centred
vertical metrics.

Run with `uv run packages/ui/scripts/centre_fonts.py` after a Fontsource update, then `pnpm --filter
@gerlines/ui theme`.

Overpass ships ascent 0.883 and descent 0.383 em with caps 0.70 em tall, so its caps sit 0.10 em
above the centre of a line box. CSS `ascent-override` and `descent-override` fix that in Chromium
and Firefox only: Safari ignores them. The metrics are therefore written into the font files (hhea
and OS/2 typo, which Safari, Chromium and Firefox read on every platform), so one metric reaches
every engine. `CENTRED_METRICS` in src/theme/fonts-css.ts holds the same numbers, and its test reads
them back from the files. The Windows clipping metrics stay as shipped, so accents are never cut.
The fonts are under the SIL Open Font License 1.1 without a Reserved Font Name, which allows this
change.
"""

import sys
from pathlib import Path

from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "src/fonts"
CENTRED = {"ascent": 0.88, "descent": 0.12}
SUBSETS = ("latin", "latin-ext")
FACES = [("overpass", weight, subset) for weight in (400, 600, 800) for subset in SUBSETS] + [
    ("overpass-mono", weight, subset) for weight in (400, 600) for subset in SUBSETS
]


def centre(font: TTFont) -> None:
    em = font["head"].unitsPerEm
    ascent = round(CENTRED["ascent"] * em)
    descent = round(CENTRED["descent"] * em)
    hhea = font["hhea"]
    hhea.ascent, hhea.descent, hhea.lineGap = ascent, -descent, 0
    os2 = font["OS/2"]
    os2.sTypoAscender, os2.sTypoDescender, os2.sTypoLineGap = ascent, -descent, 0
    os2.fsSelection |= 1 << 7


def main() -> int:
    OUT.mkdir(exist_ok=True)
    for package, weight, subset in FACES:
        name = f"{package}-{subset}-{weight}-normal.woff2"
        source = ROOT / f"node_modules/@fontsource/{package}/files/{name}"
        font = TTFont(source, recalcTimestamp=False)
        centre(font)
        font.flavor = "woff2"
        font.save(OUT / name)
        print(name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
