"""Ground height at stop places from a local Mapterhorn PMTiles extract (Terrarium WebP tiles).

The extract is the one ``pipelines/rail_graph`` reads (``data/rail_graph/dem/``, z12, 512 px tiles,
German data from the Länder survey offices, https://mapterhorn.com/attribution). Nothing is fetched
over the network: a point whose tile is not in the archive gets no height.
"""

import hashlib
import io
import math
from collections.abc import Callable
from pathlib import Path

import numpy as np
from PIL import Image
from pmtiles.tile import (
    Compression,
    deserialize_directory,
    deserialize_header,
    find_tile,
    zxy_to_tileid,
)

TILE_PX = 512
ZOOM = 12


def pixel_xy(lon: np.ndarray, lat: np.ndarray, zoom: int = ZOOM) -> tuple[np.ndarray, np.ndarray]:
    """Global Web Mercator pixel coordinates (pixel centres at .5) at ``zoom``."""
    scale = TILE_PX * 2**zoom
    lat_rad = np.radians(np.asarray(lat, dtype=float))
    x = (np.asarray(lon, dtype=float) + 180.0) / 360.0 * scale
    y = (1.0 - np.log(np.tan(lat_rad) + 1.0 / np.cos(lat_rad)) / math.pi) / 2.0 * scale
    return x, y


def terrarium(rgb: np.ndarray) -> np.ndarray:
    """Metres from Terrarium RGB: R * 256 + G + B / 256 - 32768."""
    rgb = rgb.astype(np.float64)
    return rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0


def decode_tile(data: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(data)) as image:
        return terrarium(np.asarray(image.convert("RGB")))


TileLookup = Callable[[int, int], bytes | None]


class Terrain:
    """Bilinear heights from the four pixel centres around a point; each tile is decoded once per
    call."""

    def __init__(self, lookup: TileLookup, zoom: int = ZOOM) -> None:
        self._lookup = lookup
        self.zoom = zoom
        self.tiles_read = 0

    def _pixels(self, px: np.ndarray, py: np.ndarray) -> np.ndarray:
        out = np.full(len(px), np.nan)
        keys = (px // TILE_PX) * (1 << 32) + (py // TILE_PX)
        order = np.argsort(keys, kind="stable")
        _, starts = np.unique(keys[order], return_index=True)
        for start, end in zip(starts, [*starts[1:], len(order)], strict=True):
            index = order[start:end]
            data = self._lookup(int(px[index[0]] // TILE_PX), int(py[index[0]] // TILE_PX))
            self.tiles_read += 1
            if data:
                heights = decode_tile(data)
                out[index] = heights[py[index] % TILE_PX, px[index] % TILE_PX]
        return out

    def heights(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        """Height in metres at each point; NaN where a tile is missing."""
        x, y = pixel_xy(lon, lat, self.zoom)
        x0 = np.floor(x - 0.5).astype(np.int64)
        y0 = np.floor(y - 0.5).astype(np.int64)
        fx = (x - 0.5) - x0
        fy = (y - 0.5) - y0
        corners = self._pixels(
            np.concatenate([x0, x0 + 1, x0, x0 + 1]), np.concatenate([y0, y0, y0 + 1, y0 + 1])
        )
        h00, h10, h01, h11 = corners.reshape(4, -1)
        top = h00 * (1 - fx) + h10 * fx
        bottom = h01 * (1 - fx) + h11 * fx
        return top * (1 - fy) + bottom * fy


def archive_lookup(handle, zoom: int = ZOOM) -> TileLookup:
    """Tiles of an open PMTiles file, read with seek and read (no memory map); the header and
    every directory are parsed once."""

    def get_bytes(offset: int, length: int) -> bytes:
        handle.seek(offset)
        return handle.read(length)

    header = deserialize_header(get_bytes(0, 127))
    if header["internal_compression"] != Compression.GZIP:
        msg = f"unsupported PMTiles directory compression {header['internal_compression']}"
        raise ValueError(msg)
    directories: dict[tuple[int, int], list] = {}

    def directory(offset: int, length: int) -> list:
        key = (offset, length)
        if key not in directories:
            directories[key] = deserialize_directory(get_bytes(offset, length))
        return directories[key]

    def lookup(x: int, y: int) -> bytes | None:
        tile_id = zxy_to_tileid(zoom, x, y)
        offset, length = header["root_offset"], header["root_length"]
        for _ in range(4):
            entry = find_tile(directory(offset, length), tile_id)
            if entry is None:
                return None
            if entry.run_length > 0:
                return get_bytes(header["tile_data_offset"] + entry.offset, entry.length)
            offset, length = header["leaf_directory_offset"] + entry.offset, entry.length
        return None

    return lookup


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(8 * 1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()
