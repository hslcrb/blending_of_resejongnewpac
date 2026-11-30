"""Small, explicitly attributed Mapzen terrain supplement for VWorld meshes.

Run this module once to prepare public elevation tiles. No credentials are used.
Terrain.height(E, N) returns metres relative to the existing Sejong scene origin.
"""
from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
import urllib.request

import numpy as np
from PIL import Image
from pyproj import Transformer

ZOOM = 12
TILE_SIZE = 256
ORIGIN = (197897.0, 552531.0)
BASE_URL = "https://elevation-tiles-prod.s3.amazonaws.com/terrarium"
ATTRIBUTION = "Mapzen Terrain Tiles; SRTM terrain data courtesy of the U.S. Geological Survey."
SOURCES = {
    "registry": "https://registry.opendata.aws/terrain-tiles/",
    "format": "https://github.com/tilezen/joerd/blob/master/docs/formats.md",
    "license": "https://github.com/tilezen/joerd/blob/master/docs/attribution.md",
}


def _pixel(lon, lat, zoom=ZOOM):
    scale = TILE_SIZE * 2**zoom
    x = (np.asarray(lon) + 180) / 360 * scale
    y = (1 - np.arcsinh(np.tan(np.deg2rad(lat))) / np.pi) / 2 * scale
    return x, y


def prepare(root):
    """Fetch only the district bounding box plus 100m, normally four PNGs."""
    root = Path(root)
    directory = root / ".vworld-cache" / "terrain"
    directory.mkdir(parents=True, exist_ok=True)
    boundary = json.loads((root / ".vworld-cache" / "jongno-boundary.json").read_text(encoding="utf-8"))
    points = []

    def visit(value):
        if len(value) >= 2 and isinstance(value[0], (int, float)):
            points.append(value[:2])
        else:
            for item in value:
                visit(item)

    for feature in boundary["features"]:
        visit(feature["geometry"]["coordinates"])
    pts = np.asarray(points)
    lower = pts.min(axis=0) - 100
    upper = pts.max(axis=0) + 100
    transformer = Transformer.from_crs(5186, 4326, always_xy=True)
    west, south, east, north = transformer.transform_bounds(*lower, *upper, densify_pts=21)
    x0, y0 = _pixel(west, north)
    x1, y1 = _pixel(east, south)
    x0, x1 = int(x0 // TILE_SIZE), int(x1 // TILE_SIZE)
    y0, y1 = int(y0 // TILE_SIZE), int(y1 // TILE_SIZE)
    count = (x1 - x0 + 1) * (y1 - y0 + 1)
    if count > 25:
        raise ValueError("Terrain area unexpectedly exceeds 25 tiles")
    records = []
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            path = directory / f"{ZOOM}-{x}-{y}.png"
            url = f"{BASE_URL}/{ZOOM}/{x}/{y}.png"
            if path.exists():
                data = path.read_bytes()
            else:
                with urllib.request.urlopen(url, timeout=30) as response:
                    data = response.read(2_000_001)
                if len(data) > 2_000_000:
                    raise ValueError("Terrain tile exceeds the 2MB per-file limit")
            with Image.open(io.BytesIO(data)) as image:
                if image.format != "PNG" or image.size != (256, 256):
                    raise ValueError("Unexpected terrain tile format")
                image.load()
            if not path.exists():
                path.write_bytes(data)
            records.append({"x": x, "y": y, "file": path.name, "url": url,
                            "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    manifest = {
        "provider": "Mapzen Terrain Tiles on AWS (supplement; not VWorld)",
        "attribution": ATTRIBUTION, "sources": SOURCES,
        "zoom": ZOOM, "tile_size": TILE_SIZE, "bounds_wgs84": [west, south, east, north],
        "origin_epsg5186": list(ORIGIN), "tiles": records,
        "height_unit": "metres", "height_reference": "EGM96 orthometric elevation; subtract sampled Sejong origin",
        "decode": "R*256+G+B/256-32768", "sampling": "bilinear at pixel centres",
        "limits": ["SRTM-based regional terrain; not a current ground survey or street-level DEM.",
                   "Approximately 30m sample spacing here; buildings, canopy and interpolation can affect heights.",
                   "Supplement source is separate from VWorld. Local scene origin is forced to relative height zero."],
    }
    path = directory / "manifest.json"
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    terrain = Terrain(root)
    manifest["origin_absolute_height_m"] = terrain.origin_absolute_height
    manifest["total_bytes"] = sum(record["bytes"] for record in records)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


class Terrain:
    def __init__(self, root):
        directory = Path(root) / ".vworld-cache" / "terrain"
        self.manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        records = self.manifest["tiles"]
        self.xmin = min(r["x"] for r in records)
        self.ymin = min(r["y"] for r in records)
        xmax = max(r["x"] for r in records)
        ymax = max(r["y"] for r in records)
        self.raster = np.full(((ymax - self.ymin + 1) * 256,
                              (xmax - self.xmin + 1) * 256), np.nan)
        for record in records:
            with Image.open(directory / record["file"]) as image:
                rgb = np.asarray(image.convert("RGB"), dtype=np.float64)
            height = rgb[:, :, 0] * 256 + rgb[:, :, 1] + rgb[:, :, 2] / 256 - 32768
            x = (record["x"] - self.xmin) * 256
            y = (record["y"] - self.ymin) * 256
            self.raster[y:y + 256, x:x + 256] = height
        if not np.isfinite(self.raster).all():
            raise ValueError("Terrain tile mosaic has a gap")
        self.transformer = Transformer.from_crs(5186, 4326, always_xy=True)
        self.origin_absolute_height = float(self._absolute(*ORIGIN))

    def _absolute(self, easting, northing):
        lon, lat = self.transformer.transform(easting, northing)
        x, y = _pixel(lon, lat, self.manifest["zoom"])
        x = x - self.xmin * 256 - 0.5
        y = y - self.ymin * 256 - 0.5
        if np.any(x < 0) or np.any(y < 0) or np.any(x >= self.raster.shape[1] - 1) or np.any(y >= self.raster.shape[0] - 1):
            raise ValueError("Requested height lies outside the downloaded terrain")
        ix, iy = np.floor(x).astype(int), np.floor(y).astype(int)
        fx, fy = x - ix, y - iy
        top = self.raster[iy, ix] * (1 - fx) + self.raster[iy, ix + 1] * fx
        bottom = self.raster[iy + 1, ix] * (1 - fx) + self.raster[iy + 1, ix + 1] * fx
        result = top * (1 - fy) + bottom * fy
        if not np.isfinite(result).all() or np.any(result < -1000):
            raise ValueError("Invalid or void terrain elevation")
        return result

    def heights(self, eastings, northings):
        """Vectorized array sampler, returning heights relative to Sejong."""
        return self._absolute(np.asarray(eastings), np.asarray(northings)) - self.origin_absolute_height

    def height(self, easting, northing):
        return float(self._absolute(float(easting), float(northing)) - self.origin_absolute_height)


if __name__ == "__main__":
    result = prepare(Path(__file__).resolve().parents[1])
    print(json.dumps({"tiles": len(result["tiles"]), "bytes": result["total_bytes"],
                      "origin_absolute_height_m": result["origin_absolute_height_m"],
                      "provider": result["provider"]}, ensure_ascii=False))
