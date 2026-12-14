import io

import numpy as np
import pytest
from PIL import Image

from gerlines_signals.elevation import TILE_PX, Terrain, pixel_xy, terrarium


def _encode(heights: np.ndarray) -> bytes:
    value = heights + 32768.0
    red = np.floor(value / 256.0)
    green = np.floor(value - red * 256.0)
    blue = np.round((value - red * 256.0 - green) * 256.0)
    rgb = np.stack([red, green, blue], axis=-1).astype(np.uint8)
    buffer = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buffer, format="WEBP", lossless=True)
    return buffer.getvalue()


ORIGIN = (1_090_000, 700_000)


def _plane(gx: np.ndarray, gy: np.ndarray) -> np.ndarray:
    return (gx - ORIGIN[0]) * 0.25 + (gy - ORIGIN[1]) * 0.5


def _ramp(tx: int, ty: int) -> np.ndarray:
    cols = np.arange(TILE_PX) + tx * TILE_PX
    rows = np.arange(TILE_PX) + ty * TILE_PX
    return _plane(cols[None, :].astype(float), rows[:, None].astype(float))


def test_terrarium_decodes_the_mapterhorn_encoding() -> None:
    rgb = np.array([[[128, 0, 0], [128, 100, 128], [127, 255, 0]]], dtype=np.uint8)
    assert terrarium(rgb).tolist() == [[0.0, 100.5, -1.0]]


def test_pixel_xy_puts_the_origin_of_web_mercator_at_the_map_centre() -> None:
    x, y = pixel_xy(np.array([0.0]), np.array([0.0]), zoom=0)
    assert (x[0], y[0]) == (256.0, pytest.approx(256.0))


def test_heights_are_bilinear_between_pixel_centres_and_across_tiles() -> None:
    scale = TILE_PX * 2**12
    edge_x = 2132 * TILE_PX + 0.2
    lon = np.array([6.7337, edge_x / scale * 360.0 - 180.0])
    lat = np.array([49.3172, 49.40])
    x, y = pixel_xy(lon, lat)
    assert np.floor(x[1] - 0.5) // TILE_PX != (np.floor(x[1] - 0.5) + 1) // TILE_PX
    tiles: dict[tuple[int, int], bytes] = {}
    reads: list[tuple[int, int]] = []

    def lookup(tx: int, ty: int) -> bytes | None:
        reads.append((tx, ty))
        if (tx, ty) not in tiles:
            tiles[(tx, ty)] = _encode(_ramp(tx, ty))
        return tiles[(tx, ty)]

    terrain = Terrain(lookup)
    got = terrain.heights(lon, lat)
    assert got == pytest.approx(_plane(x - 0.5, y - 0.5), abs=0.01)
    assert len(reads) == len(set(reads)) == terrain.tiles_read


def test_points_on_missing_tiles_have_no_height() -> None:
    terrain = Terrain(lambda _x, _y: None)
    assert np.isnan(terrain.heights(np.array([10.0]), np.array([50.0]))).all()
