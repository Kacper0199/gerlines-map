# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "brotli==1.2.0",
#   "fonttools==4.63.0",
#   "pillow==12.0.0",
#   "resvg-py==0.2.3",
#   "shapely==2.1.2",
# ]
# ///
"""Writes src/brand/wordmark.generated.ts (letters as outlines, and the cab) and the web icons.

Run with `uv run packages/ui/scripts/build_brand.py` after a change here.
The letters are outlines of Overpass (SIL OFL 1.1), so the logo needs no font.
"""

from io import BytesIO
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image
from resvg_py import svg_to_bytes
from shapely import Polygon, simplify

ROOT = Path(__file__).resolve().parent.parent
FONTS = ROOT / "node_modules/@fontsource/overpass/files"
CAP = 100.0
HEAVY, PLAIN = 900, 500
RING, RING_SMALL = 5.0, 8.0
TRACKING = {"GE": 11, "ER": 11, "RL": 17, "LI": 16, "IN": 17, "NE": 17, "ES": 11}
CAB_GAP = 26
CAB = (
    "M0 25h112c46 0 86 14 116 37 14 11 20 15 19 19-1 3-5 4-11 4H0Z"
    "M12 39v14h27V39ZM46 39v14h27V39ZM80 39v14h27V39Z"
    "M126 38c26 2 53 11 76 25l-52-4c-15-1-24-8-24-21Z"
    "M0 94v6h252v-6Z"
)
CAB_WIDTH = 252
PUBLIC = ROOT.parent.parent / "apps/web/public"
IVORY, RED, GOLD = "#F1EFEA", "#DD0000", "#FFCE00"
TILE_CAB = "M0 88h184c134 0 222 68 272 142 22 32 10 58-26 58H0Z"
TILE_GLASS = "M220 122c84 6 138 36 176 82l-112-8c-38-3-64-28-64-60Z"


def font(weight: int) -> TTFont:
    return TTFont(FONTS / f"overpass-latin-{weight}-normal.woff2")


def number(value: float) -> str:
    return f"{value:.2f}".rstrip("0").rstrip(".")


def midpoint(a, b) -> tuple[float, float]:
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)


def flatten(glyphs, name: str, transform) -> list[list[tuple[float, float]]]:
    pen = DecomposingRecordingPen(glyphs)
    glyphs[name].draw(TransformPen(pen, transform))
    rings, ring = [], []
    for operator, points in pen.value:
        if operator == "moveTo":
            ring = [points[0]]
        elif operator == "lineTo":
            ring.append(points[0])
        elif operator == "qCurveTo":
            *controls, end = points
            for index, control in enumerate(controls):
                following = controls[index + 1] if index + 1 < len(controls) else None
                target = end if following is None else midpoint(control, following)
                start = ring[-1]
                for step in range(1, 17):
                    t = step / 16
                    ring.append(
                        tuple(
                            (1 - t) ** 2 * s + 2 * t * (1 - t) * c + t**2 * e
                            for s, c, e in zip(start, control, target, strict=True)
                        )
                    )
        elif operator == "closePath":
            rings.append(ring)
        else:
            raise ValueError(operator)
    return rings


def inset(rings, depth: float) -> str:
    outer, *holes = sorted(rings, key=lambda ring: -abs(Polygon(ring).area))
    shrunk = simplify(Polygon(outer, holes).buffer(-depth, join_style="mitre", quad_segs=16), 0.04)
    if shrunk.geom_type != "Polygon":
        raise ValueError(shrunk.geom_type)
    return "".join(
        "M" + "L".join(f"{number(x)} {number(y)}" for x, y in ring.coords[:-1]) + "Z"
        for ring in (shrunk.exterior, *shrunk.interiors)
    )


def letters() -> tuple[dict[str, str], float, float]:
    paths, x = {"lines": ""}, 0.0
    word = "GERLINES"
    for index, letter in enumerate(word):
        face = font(HEAVY if index < 3 else PLAIN)
        glyphs, name = face.getGlyphSet(), face.getBestCmap()[ord(letter)]
        scale = CAP / face["OS/2"].sCapHeight
        bounds = BoundsPen(glyphs)
        glyphs[name].draw(bounds)
        left, _, right, _ = bounds.bounds
        transform = (scale, 0, 0, -scale, x - left * scale, CAP)
        pen = SVGPathPen(glyphs, ntos=number)
        glyphs[name].draw(TransformPen(pen, transform))
        if index < 3:
            paths[letter.lower()] = pen.getCommands()
        else:
            paths["lines"] += pen.getCommands()
        if letter == "G":
            rings = flatten(glyphs, name, transform)
            paths["gInner"], paths["gInnerSmall"] = inset(rings, RING), inset(rings, RING_SMALL)
        x += (right - left) * scale
        if index == 2:
            ger = x
        x += TRACKING.get(word[index : index + 2], 0)
    return paths, ger, x


def tile(radius: int = 0, cab_scale: float = 1) -> str:
    cab = f'transform="translate(0 {number(288 * (1 - cab_scale))}) scale({cab_scale})"'
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
        f'<clipPath id="t"><path d="{rounded(radius)}"/></clipPath><g clip-path="url(#t)">'
        f'<path fill="{IVORY}" d="M0 0h512v512H0z"/>'
        f'<g {cab}><path d="{TILE_CAB}"/><path fill="{IVORY}" d="{TILE_GLASS}"/></g>'
        f'<path fill="{RED}" d="M0 320h512v96H0z"/><path fill="{GOLD}" d="M0 416h512v96H0z"/>'
        "</g></svg>\n"
    )


def rounded(r: int) -> str:
    side = 512 - 2 * r
    arc = f"a{r} {r} 0 0 1"
    return (
        f"M{r} 0h{side}{arc} {r} {r}v{side}{arc}-{r} {r}h-{side}{arc}-{r}-{r}v-{side}{arc} {r}-{r}Z"
    )


def raster(svg: str, size: int) -> Image.Image:
    return Image.open(BytesIO(bytes(svg_to_bytes(svg_string=svg, width=size, height=size))))


def icons() -> None:
    soft, square, maskable = tile(radius=112), tile(), tile(cab_scale=0.86)
    (PUBLIC / "favicon.svg").write_text(soft)
    largest, *smaller = [raster(soft, size) for size in (48, 32, 16)]
    largest.save(
        PUBLIC / "favicon.ico", sizes=[(48, 48), (32, 32), (16, 16)], append_images=smaller
    )
    for name, svg, size in (
        ("apple-touch-icon", square, 180),
        ("icon-192", soft, 192),
        ("icon-512", soft, 512),
        ("icon-maskable-512", maskable, 512),
    ):
        raster(svg, size).save(PUBLIC / f"{name}.png", optimize=True)


def main() -> None:
    paths, ger_width, word_width = letters()
    cab_x = word_width + CAB_GAP
    lines = [
        "// Written by `uv run packages/ui/scripts/build_brand.py`.",
        "// Letters: Overpass outlines, SIL OFL 1.1.",
        "export const WORDMARK = {",
        f"  gerWidth: {number(ger_width)},",
        f"  lettersWidth: {number(word_width)},",
        f"  cabX: {number(cab_x)},",
        f"  cabWidth: {CAB_WIDTH},",
        f"  width: {number(cab_x + CAB_WIDTH)},",
        f'  cab: "{CAB}",',
        *(f'  {name}: "{path}",' for name, path in paths.items()),
        "} as const;",
        "",
    ]
    target = ROOT / "src/brand/wordmark.generated.ts"
    target.parent.mkdir(exist_ok=True)
    target.write_text("\n".join(lines))
    icons()


if __name__ == "__main__":
    main()
