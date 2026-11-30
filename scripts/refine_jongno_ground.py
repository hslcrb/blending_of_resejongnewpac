"""Ground registration and coarse/actual building reconciliation for Jongno.

This is a visual registration to 3D model foot elevations, not a surveyed DTM
or a conversion between the source models' and SRTM's vertical datums.
The original mesh-input.json and existing Sejong reference geometry are kept.
"""
from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree
from shapely import make_valid
from shapely.geometry import shape
from shapely.errors import GEOSException
from shapely.ops import unary_union
from shapely.strtree import STRtree

from vworld_terrain import Terrain

ROOT = Path(__file__).resolve().parents[1]
ORIGIN_E = 197897.0
ORIGIN_N = 552531.0
SOURCE_HEIGHT_ORIGIN = 42.521392
METADATA_CONTROL_FILES = frozenset(('complete.json', 'progress.json', 'manifest.json'))
SURFACE_OFFSETS = {
    'terrain': -.25, 'reference_surface': -.25, 'road': .04, 'water': .02,
    'planning': -.12, 'nature': -.08, 'forest': -.16, 'parcel': -.20,
}


def plaza_weight(eastings, northings):
    """Zero inside the existing plaza; smooth transition to one over 150 m."""
    eastings, northings = np.broadcast_arrays(np.asarray(eastings, dtype=float), np.asarray(northings, dtype=float))
    x, y = northings - ORIGIN_N, ORIGIN_E - eastings
    distance = np.hypot(np.maximum.reduce([-210 - x, np.zeros_like(x), x - 240]),
                        np.maximum.reduce([-260 - y, np.zeros_like(y), y - 168]))
    t = np.clip(distance / 150, 0, 1)
    return t * t * (3 - 2 * t)


def feature_elevation_offset(eastings, northings, base):
    """Shift an actual model only for the retained flat legacy plaza.

    `base` is already relative to SOURCE_HEIGHT_ORIGIN. Outside the transition
    this returns zero; do not use GroundSampler to vertically move actual models.
    """
    result = np.asarray(base, dtype=float) * (plaza_weight(eastings, northings) - 1)
    return float(result) if result.ndim == 0 else result


def _polygonal(geometry):
    if geometry.is_empty:
        return None
    if geometry.geom_type in ('Polygon', 'MultiPolygon'):
        return geometry
    if hasattr(geometry, 'geoms'):
        parts = [part for child in geometry.geoms if (part := _polygonal(child)) is not None]
        return unary_union(parts) if parts else None
    return None


@dataclass(frozen=True)
class ActualFeature:
    identifier: str
    footprint: object
    easting: float
    northing: float
    base: float
    metadata_file: str


def metadata_signature(directory):
    """Track tile metadata only; converter status files are not ground inputs."""
    return [(path.name, path.stat().st_size, path.stat().st_mtime_ns)
            for path in sorted(Path(directory).glob('*.json'))
            if path.name.casefold() not in METADATA_CONTROL_FILES]


def load_actual_features(directory):
    """Read finished local metadata only; excluded and bridge records are omitted."""
    signature = metadata_signature(directory)
    counters = Counter(metadata_files=len(signature))
    features = []
    for name, _, _ in signature:
        metadata = json.loads((Path(directory) / name).read_text(encoding='utf-8'))
        if not isinstance(metadata.get('batch_features'), list):
            counters['non_feature_json_files'] += 1
            continue
        bridge = 'bridge' in str(metadata.get('source_url', '')).lower() or 'bridge' in name.lower()
        for index, feature in enumerate(metadata['batch_features']):
            counters['input_batch_features'] += 1
            if feature.get('excluded') or metadata.get('excluded'):
                counters['excluded_features'] += 1
                continue
            if bridge:
                counters['bridge_features_omitted'] += 1
                continue
            try:
                bounds = np.asarray(feature['bounds_5186_height'], dtype=float)
                if bounds.shape != (6,) or not np.isfinite(bounds).all():
                    raise ValueError('nonfinite bounds')
                if not (150000 < bounds[0] < bounds[3] < 250000 and 500000 < bounds[1] < bounds[4] < 650000):
                    raise ValueError('bounds outside Seoul projected coordinate range')
                if not (-100 <= bounds[2] <= 2000 and .3 <= bounds[5] - bounds[2] <= 700):
                    raise ValueError('invalid foot elevation or vertical extent')
                footprint = _polygonal(make_valid(shape(feature['footprint_5186'])))
                if footprint is None or not footprint.is_valid or not np.isfinite(footprint.area) or footprint.area < .25:
                    raise ValueError('invalid footprint')
                center = footprint.centroid
                if not np.isfinite([center.x, center.y]).all():
                    raise ValueError('nonfinite centroid')
            except (KeyError, TypeError, ValueError, IndexError, GEOSException):
                counters['invalid_features'] += 1
                continue
            identifier = f"{Path(name).stem}#{feature.get('batch_id', index)}"
            features.append(ActualFeature(identifier, footprint, center.x, center.y,
                                          float(bounds[2] - SOURCE_HEIGHT_ORIGIN), name))
    counters['accepted_actual_features'] = len(features)
    return features, dict(counters), signature


class GroundSampler:
    """IDW of up to eight model feet, fading back to SRTM at 180 m distance."""
    def __init__(self, root=ROOT, *, terrain=None, metadata_directory=None):
        self.root = Path(root)
        self.terrain = terrain if terrain is not None else Terrain(self.root)
        self.metadata_directory = Path(metadata_directory) if metadata_directory else self.root / '.vworld-cache' / '3d-local'
        self.features, self.metadata_report, self.signature = load_actual_features(self.metadata_directory)
        if not self.features:
            raise RuntimeError('No valid actual-building ground controls; refinement was not run.')
        points = np.asarray([(f.easting, f.northing) for f in self.features])
        bases = np.asarray([f.base for f in self.features])
        # Coincident batch components cannot have several exact foot heights.
        # Keep the lowest foot at each identical XY location and disclose merges.
        self.points, inverse = np.unique(points, axis=0, return_inverse=True)
        self.bases = np.full(len(self.points), np.inf)
        np.minimum.at(self.bases, inverse, bases)
        self.metadata_report['coincident_controls_merged'] = len(points) - len(self.points)
        self.metadata_report['unique_controls'] = len(self.points)
        self.tree = cKDTree(self.points)
        self.neighbours = min(8, len(self.points))

    def raw_heights(self, eastings, northings):
        """Model-foot correction before the explicit legacy-plaza flattening."""
        eastings, northings = np.broadcast_arrays(np.asarray(eastings, dtype=float), np.asarray(northings, dtype=float))
        if not np.isfinite(eastings).all() or not np.isfinite(northings).all():
            raise ValueError('Ground sample coordinates must be finite.')
        locations = np.column_stack([eastings.ravel(), northings.ravel()])
        distances, indices = self.tree.query(locations, k=self.neighbours, workers=-1)
        distances = np.asarray(distances).reshape(-1, self.neighbours)
        indices = np.asarray(indices).reshape(-1, self.neighbours)
        weights = 1 / np.maximum(distances, 1e-7) ** 2
        corrected = np.sum(self.bases[indices] * weights, axis=1) / weights.sum(axis=1)
        exact = distances[:, 0] <= 1e-7
        corrected[exact] = self.bases[indices[exact, 0]]
        t = np.clip((distances[:, 0] - 30) / 150, 0, 1)
        influence = 1 - t * t * (3 - 2 * t)
        # At and near controls, no DEM lookup is needed. This also preserves an
        # exact accepted control just outside the original raster's padding.
        result = corrected.copy()
        need_dem = influence < 1
        if need_dem.any():
            baseline = np.asarray(self.terrain.heights(eastings.ravel()[need_dem], northings.ravel()[need_dem]), dtype=float)
            result[need_dem] = baseline * (1 - influence[need_dem]) + corrected[need_dem] * influence[need_dem]
        return result.reshape(eastings.shape)

    def heights(self, eastings, northings):
        return self.raw_heights(eastings, northings) * plaza_weight(eastings, northings)

    def height(self, easting, northing):
        return float(self.heights(float(easting), float(northing)))

    def assert_metadata_unchanged(self):
        if metadata_signature(self.metadata_directory) != self.signature:
            raise RuntimeError('Actual-model metadata changed during refinement; wait for collection to finish and rerun.')


def coverage_match(footprint, actual_features, spatial_index, threshold=.25):
    """Match union coverage; a tiny enclosed actual model alone cannot remove a mass."""
    indices = spatial_index.query(footprint, predicate='intersects')
    if not len(indices):
        return {'covered': False, 'ratio': 0.0, 'actual_ids': [], 'actual_tiles': [], 'centroid_only': False}
    intersections = []
    ids = []
    tiles = set()
    centroid_inside = False
    for index in indices:
        feature = actual_features[int(index)]
        part = footprint.intersection(feature.footprint)
        if part.area > 1e-8:
            intersections.append(part)
            ids.append(feature.identifier)
            tiles.add(Path(feature.metadata_file).stem)
            centroid_inside |= footprint.covers(feature.footprint.centroid)
    ratio = min(1.0, unary_union(intersections).area / footprint.area) if intersections and footprint.area > 0 else 0.0
    return {'covered': ratio >= threshold, 'ratio': float(ratio), 'actual_ids': ids, 'actual_tiles': sorted(tiles),
            'centroid_only': bool(centroid_inside and ratio < threshold)}


def refine_mesh_data(data, source_features, boundary, sampler):
    actual_index = STRtree([f.footprint for f in sampler.features])
    report = {'removed_coarse_features': [], 'retained_centroid_only_candidates': [], 'layers': [],
              'matched_actual_feature_ids': [], 'preserved_reference_ids': []}
    matched_actual = set()
    fallback_features = []
    fallback_color = [.72, .75, .77, 1]
    fallback_entry = {'name': 'covered_buildings_fallback', 'input_features': 0, 'changed_ids': [], 'changed_vertices': 0}
    for layer in data['layers']:
        kind = layer['kind']
        entry = {'name': layer['name'], 'input_features': len(layer['features']), 'changed_ids': [], 'changed_vertices': 0}
        if kind == 'building_reference':
            report['preserved_reference_ids'].extend(f['id'] for f in layer['features'])
            entry['output_features'] = len(layer['features'])
            report['layers'].append(entry)
            continue
        retained = []
        for feature in layer['features']:
            identifier = feature['id']
            covered = False
            if kind == 'building':
                fallback_color = layer.get('color', fallback_color)
                if identifier not in source_features:
                    raise RuntimeError(f'Original footprint missing for coarse building {identifier}.')
                footprint = _polygonal(make_valid(shape(source_features[identifier]['geometry'])).intersection(boundary))
                if footprint is None or footprint.area <= 1e-8:
                    raise RuntimeError(f'Coarse building {identifier} has no usable original footprint.')
                match = coverage_match(footprint, sampler.features, actual_index)
                if match['covered']:
                    covered = True
                    report['removed_coarse_features'].append({'id': identifier, 'coverage_ratio': match['ratio'],
                        'actual_ids': match['actual_ids'], 'actual_tiles': match['actual_tiles'], 'disposition': 'preserved_as_hidden_fallback'})
                    matched_actual.update(match['actual_ids'])
                    feature.setdefault('properties', {})['actual_tiles'] = match['actual_tiles']
                    feature['properties']['actual_coverage_ratio'] = match['ratio']
                if match['centroid_only']:
                    report['retained_centroid_only_candidates'].append({'id': identifier, 'coverage_ratio': match['ratio'], 'actual_ids': match['actual_ids']})
                point = footprint.representative_point()
                base = sampler.height(point.x, point.y)
                old_base = min(vertex[2] for part in feature['parts'] for vertex in part['vertices'])
                delta = base - old_base
                changed = 0
                for part in feature['parts']:
                    for vertex in part['vertices']:
                        vertex[2] += delta
                        changed += abs(delta) > 1e-6
                feature.setdefault('properties', {})['ground_basis'] = 'actual-model-foot IDW / SRTM blend / legacy plaza'
                feature['properties']['ground_base_m'] = base
            else:
                if kind not in SURFACE_OFFSETS:
                    raise RuntimeError(f'Unsupported ground layer kind: {kind}')
                changed = 0
                for part in feature['parts']:
                    vertices = np.asarray(part['vertices'], dtype=float)
                    if not len(vertices):
                        continue
                    elevation = sampler.heights(ORIGIN_E - vertices[:, 1], ORIGIN_N + vertices[:, 0]) + SURFACE_OFFSETS[kind]
                    changed += int(np.count_nonzero(np.abs(vertices[:, 2] - elevation) > 1e-6))
                    for vertex, z in zip(part['vertices'], elevation):
                        vertex[2] = float(z)
            target_entry = fallback_entry if covered else entry
            if changed:
                target_entry['changed_ids'].append(identifier)
                target_entry['changed_vertices'] += int(changed)
            if covered:
                fallback_features.append(feature)
                fallback_entry['input_features'] += 1
            else:
                retained.append(feature)
        layer['features'] = retained
        entry['output_features'] = len(retained)
        report['layers'].append(entry)
        print(f"Ground refinement {layer['name']}: {entry['input_features']} -> {len(retained)} features, {entry['changed_vertices']} shifted vertices", flush=True)
    if fallback_features:
        data['layers'].append({'name': 'covered_buildings_fallback', 'kind': 'building_fallback',
                              'color': fallback_color, 'hidden': True, 'features': fallback_features})
        fallback_entry['output_features'] = len(fallback_features)
        report['layers'].append(fallback_entry)
    report['matched_actual_feature_ids'] = sorted(matched_actual)
    report['removed_coarse_count'] = len(report['removed_coarse_features'])
    report['preserved_coarse_fallback_count'] = len(fallback_features)
    report['matched_actual_count'] = len(matched_actual)
    report['retained_centroid_only_count'] = len(report['retained_centroid_only_candidates'])
    return report


def _atomic_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.tmp')
    with temporary.open('w', encoding='utf-8') as stream:
        json.dump(data, stream, ensure_ascii=False, separators=(',', ':'))
    temporary.replace(path)


def _sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def run(root=ROOT, expected_metadata_count=None):
    root = Path(root)
    cache = root / '.vworld-cache'
    sampler = GroundSampler(root)
    if expected_metadata_count is not None and len(sampler.signature) != expected_metadata_count:
        raise RuntimeError(f'Expected {expected_metadata_count} completed metadata files, found {len(sampler.signature)}; no output written.')
    source_path = cache / 'mesh-input.json'
    original_digest = _sha256(source_path)
    with source_path.open(encoding='utf-8') as stream:
        data = json.load(stream)
    source_features = {f['id']: f for f in json.loads((cache / 'buildings.json').read_text(encoding='utf-8'))['features']}
    boundary = unary_union([make_valid(shape(f['geometry'])) for f in json.loads((cache / 'jongno-boundary.json').read_text(encoding='utf-8'))['features']])
    report = refine_mesh_data(data, source_features, boundary, sampler)
    sampler.assert_metadata_unchanged()
    if original_digest != _sha256(source_path):
        raise RuntimeError('Original mesh input changed while refining; no output written.')
    report.update({
        'created_utc': datetime.now(timezone.utc).isoformat(),
        'source_mesh_sha256': original_digest,
        'source_mesh_unchanged': True,
        'output': '.vworld-cache/hybrid-mesh-input.json',
        'metadata': sampler.metadata_report,
        'ground_model': {'neighbours': sampler.neighbours, 'idw_power': 2, 'full_influence_m': 30, 'no_influence_m': 180,
                         'actual_height_origin_m': SOURCE_HEIGHT_ORIGIN, 'terrain_height_origin_m': sampler.terrain.origin_absolute_height,
                         'plaza_transition_m': 150},
        'limits': ['Visual registration to model foot elevations, not a surveyed bare-earth DTM.',
                   'Source model heights and SRTM metadata describe different vertical references; this is not a geoid transformation.',
                   'Bridge tiles are excluded as ground controls and coarse-building replacements.',
                   'Actual models retain their heights outside the explicit legacy-plaza transition.',
                   'Original surface triangles are retained; interpolation inside large triangles can differ from point samples.'],
    })
    data['ground_refinement'] = {key: report[key] for key in ('ground_model', 'limits', 'removed_coarse_count', 'preserved_coarse_fallback_count', 'matched_actual_count')}
    _atomic_json(cache / 'hybrid-mesh-input.json', data)
    _atomic_json(root / 'docs' / 'vworld-jongno-ground-refinement.json', report)
    print(json.dumps({'output': report['output'], 'removed_coarse': report['removed_coarse_count'],
                      'actual_controls': len(sampler.points), 'changed_vertices': sum(layer['changed_vertices'] for layer in report['layers'])}))
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--expected-metadata-count', type=int)
    args = parser.parse_args()
    run(expected_metadata_count=args.expected_metadata_count)
