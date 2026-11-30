"""Publish verified v3 coordinates/union footprints and a streaming manifest.

No credentials or raw source metadata are read into public JSON. --partial can
retain legacy v2 previews; final publication requires v3 complete.json and v2
feature geometry assembled across every material primitive.
"""
from __future__ import annotations
import argparse
import errno
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import time
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
HEIGHT_ORIGIN = 42.521392
REAL_KINDS = {'textured_building', 'building_textured'}
PROVENANCE = {
    'provider': 'VWorld / Ministry of Land, Infrastructure and Transport, Republic of Korea',
    'official_sdk_configuration': 'https://map.vworld.kr/js/ws3dmap/WS3DRelease3/json/vworld.json',
    'public_tile_root': 'https://cdn.vworld.kr/TDServer/services/map4/',
    'lod': 'LoD4 photo-textured 3D Tiles',
    'processing': 'Decoded official tile geometry; scene-local glTF 2.0; photographic atlases at most 1024px, JPEG88 or PNG with alpha. Final coordinate revision 3 unions feature geometry across material primitives.',
}


def atomic_write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f'.{path.name}.{os.getpid()}.publishing')
    try:
        with temporary.open('wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def write_json(path, value):
    atomic_write(path, json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))


def deliver_file(source, target, data, digest):
    """Publish an immutable snapshot without duplicating same-volume GLB bytes.

    The converter always replaces local files atomically; later local versions
    therefore cannot change an already published hard link. Verify the linked
    inode too, in case the source was replaced between verification and linking.
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f'.{target.name}.{os.getpid()}.publishing')
    try:
        same_volume = source.stat().st_dev == target.parent.stat().st_dev
        if same_volume:
            try:
                os.link(source, temporary)
            except OSError as error:
                unsupported = error.errno in {errno.EXDEV, errno.EPERM, errno.ENOSYS, errno.EOPNOTSUPP} or getattr(error, 'winerror', None) in {1, 17, 50, 87, 1314}
                if not unsupported:
                    raise
            else:
                with temporary.open('rb') as stream:
                    actual_digest = hashlib.file_digest(stream, 'sha256').hexdigest()
                if temporary.stat().st_size != len(data) or actual_digest != digest:
                    raise RuntimeError('Source changed during publication; retry after packing completes')
                temporary.replace(target)
                return 'hardlinked'
        # Unsupported/cross-volume hard links may use a bounded regular copy.
        # Keep enough headroom for manifests and the concurrent Blender session.
        if shutil.disk_usage(target.parent).free < len(data)+512*1024*1024:
            raise RuntimeError('Insufficient free space for a regular delivery copy')
        atomic_write(target, data)
        return 'copied'
    finally:
        temporary.unlink(missing_ok=True)


@contextmanager
def manifest_lock(root, timeout=30):
    path = Path(root) / '.vworld-cache' / 'public-manifest.lock'
    path.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + timeout
    while True:
        try:
            descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(descriptor, str(os.getpid()).encode('ascii'))
            os.close(descriptor)
            break
        except FileExistsError:
            if time.monotonic() >= deadline:
                raise RuntimeError('Public manifest is locked by another exporter') from None
            time.sleep(.1)
    try:
        yield
    finally:
        path.unlink(missing_ok=True)


def merge_gis_manifest(root, incoming):
    """Called by Blender export after its files are ready, under the shared lock."""
    path = Path(root) / 'public/model/jongno-vworld/manifest.json'
    with manifest_lock(root):
        previous = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}
        result = dict(incoming)
        result['chunks'] = [c for c in incoming['chunks'] if c.get('kind') not in REAL_KINDS]
        result['chunks'].extend(c for c in previous.get('chunks', []) if c.get('kind') in REAL_KINDS)
        if 'real3dPublication' in previous:
            result['real3dPublication'] = previous['real3dPublication']
        write_json(path, result)
    return result


def retained_bounds(metadata):
    bounds = []
    for feature in metadata.get('batch_features', []):
        if feature.get('excluded') is True:
            continue
        values, offset = feature.get('bounds_5186_height'), feature.get('vertical_offset_m')
        if feature.get('excluded') is not False or not isinstance(values, list) or len(values) != 6:
            raise ValueError('Retained feature bounds are missing')
        if not all(isinstance(value, (float, int)) and math.isfinite(value) for value in [*values, offset]):
            raise ValueError('Nonfinite retained feature bounds')
        e0, n0, h0, e1, n1, h1 = values
        if e0 > e1 or n0 > n1 or h0 > h1:
            raise ValueError('Inverted retained feature bounds')
        bounds.append(([n0-552531, h0-HEIGHT_ORIGIN+offset, e0-197897],
                       [n1-552531, h1-HEIGHT_ORIGIN+offset, e1-197897]))
    if not bounds:
        raise ValueError('Nonempty tile has no retained feature bounds')
    return {'min': [min(b[0][i] for b in bounds) for i in range(3)],
            'max': [max(b[1][i] for b in bounds) for i in range(3)]}, len(bounds)


def public_source_url(value):
    url = urlparse(value)
    return (url.scheme == 'https' and url.netloc == 'cdn.vworld.kr'
            and url.path.startswith('/TDServer/services/map4/') and not url.query and not url.fragment)


def verified_tile(root, path, metadata, *, allow_legacy=False):
    """Return a safe manifest entry and immutable GLB bytes, never raw metadata."""
    if (metadata.get('texture_pack_version'), metadata.get('geometry_cleanup_version')) != (2, 1):
        raise ValueError('Tile texture packing or geometry cleanup is incomplete')
    if not re.fullmatch(r'[A-Za-z0-9_-]+', path.stem):
        raise ValueError('Unexpected tile identifier')
    source = path.with_suffix('.glb').resolve()
    directory = (root / '.vworld-cache/3d-local').resolve()
    supplied = metadata.get('local_file')
    if not isinstance(supplied, str) or source.parent != directory or (root / supplied).resolve() != source:
        raise ValueError('Local tile path leaves the converter directory')
    if not public_source_url(metadata.get('source_url', '')):
        raise ValueError('Unexpected or authenticated source URL')
    raw = source.read_bytes()
    if len(raw) != metadata.get('local_bytes') or not 28 <= len(raw) < 25*1024*1024:
        raise ValueError('Tile byte count differs from completed metadata')
    magic, version, total, json_length, chunk_type = struct.unpack_from('<4sIII4s', raw)
    if magic != b'glTF' or version != 2 or total != len(raw) or chunk_type != b'JSON' or json_length > len(raw)-28:
        raise ValueError('Invalid GLB header')
    gltf = json.loads(raw[20:20+json_length])
    extra = gltf.get('extras', {}).get('vworld', {})
    coordinate_version = metadata.get('local_coordinate_version')
    feature_version = metadata.get('feature_geometry_version')
    current = coordinate_version == 3 and feature_version == 2
    legacy = allow_legacy and coordinate_version == 2
    if not current and not legacy:
        raise ValueError('Tile has not completed v3 coordinates and union feature geometry')
    if (extra.get('local_coordinate_version') != coordinate_version
            or (current and extra.get('feature_geometry_version') != 2)
            or not public_source_url(extra.get('source_url', ''))):
        raise ValueError('GLB and completed coordinate metadata versions differ')
    if any('uri' in buffer for buffer in gltf.get('buffers', [])) or any('uri' in image for image in gltf.get('images', [])):
        raise ValueError('Delivery GLB must embed buffers and textures')
    bounds, count = retained_bounds(metadata)
    return {'id': 'real-'+path.stem, 'kind': 'textured_building',
            'url': '/model/jongno-real/'+path.stem+'.glb', 'bytes': len(raw),
            'sha256': hashlib.sha256(raw).hexdigest(), 'bounds': bounds,
            'actualFeatureCount': count, 'localCoordinateVersion': coordinate_version,
            'featureGeometryVersion': feature_version}, raw


def publish(root=ROOT, *, partial=False, limit=None):
    root = Path(root).resolve()
    if limit is not None and (not partial or limit < 1):
        raise ValueError('--limit requires --partial and a positive integer')
    directory = root / '.vworld-cache/3d-local'
    complete_path = directory / 'complete.json'
    completion = json.loads(complete_path.read_text(encoding='utf-8')) if complete_path.exists() else None
    if not partial and (not completion or completion.get('errors') or completion.get('texture_pack_version') != 2
                        or completion.get('local_coordinate_version') != 3 or completion.get('feature_geometry_version') != 2):
        raise RuntimeError('Final publication requires successful v3 coordinates / v2 feature geometry complete.json')
    paths = sorted(path for path in directory.glob('*.json') if path.name not in ('manifest.json', 'complete.json'))
    if not partial and len(paths) != completion.get('metadata_tiles'):
        raise RuntimeError('Metadata count does not match conversion completion')
    candidates, unavailable, empty = [], 0, 0
    for path in paths:
        try:
            metadata = json.loads(path.read_text(encoding='utf-8'))
            current = metadata.get('local_coordinate_version') == 3 and metadata.get('feature_geometry_version') == 2
            legacy = partial and metadata.get('local_coordinate_version') == 2
            if (metadata.get('texture_pack_version'), metadata.get('geometry_cleanup_version')) != (2, 1) or not (current or legacy):
                raise ValueError('Tile packing is incomplete')
            if not metadata.get('local_file'):
                if metadata.get('triangles') or metadata.get('local_bytes'):
                    raise ValueError('Empty tile metadata is inconsistent')
                empty += 1
                continue
            bounds, count = retained_bounds(metadata)
            distance = math.hypot(max(bounds['min'][0], 0, -bounds['max'][0]),
                                  max(bounds['min'][2], 0, -bounds['max'][2]))
            candidates.append((distance, path, metadata))
        except (OSError, ValueError, TypeError, KeyError):
            if not partial:
                raise RuntimeError('A tile has incomplete or invalid versioned metadata') from None
            unavailable += 1
    if not partial and (len(candidates) != completion.get('tiles') or empty != completion.get('excluded_empty_tiles')):
        raise RuntimeError('Nonempty tile count does not match conversion completion')
    candidates.sort(key=lambda item: (item[0], item[1].stem))
    output = root / 'public/model/jongno-real'
    output.mkdir(parents=True, exist_ok=True)
    records, copied, linked, reused, published_bytes = [], 0, 0, 0, 0
    for _, path, metadata in candidates:
        if limit is not None and len(records) >= limit:
            break
        try:
            entry, data = verified_tile(root, path, metadata, allow_legacy=partial)
        except (OSError, ValueError, TypeError, KeyError, struct.error):
            if not partial:
                raise RuntimeError('A delivery GLB failed validation; manifest remains unchanged') from None
            unavailable += 1
            continue
        target = output / (path.stem+'.glb')
        if target.exists() and target.stat().st_size == len(data) and hashlib.sha256(target.read_bytes()).hexdigest() == entry['sha256']:
            reused += 1
        else:
            mode = deliver_file(path.with_suffix('.glb'), target, data, entry['sha256'])
            copied += mode == 'copied'
            linked += mode == 'hardlinked'
        records.append(entry)
        published_bytes += len(data)
        if len(records) % 20 == 0:
            write_json(root/'.vworld-cache/real-publish-progress.json', {'verified_tiles': len(records), 'copied_tiles': copied, 'hardlinked_tiles': linked, 'bytes': published_bytes, 'partial': partial})
    if not records:
        raise RuntimeError('No completed, valid versioned tiles are available to publish')
    manifest_path = root / 'public/model/jongno-vworld/manifest.json'
    with manifest_lock(root):
        current = json.loads(manifest_path.read_text(encoding='utf-8'))
        if current.get('version') != 1 or current.get('coordinateSystem') != 'gltf-y-up':
            raise ValueError('Existing GIS manifest has an unsupported coordinate contract')
        previous_real = {c['id']: c for c in current['chunks'] if c.get('kind') in REAL_KINDS} if partial else {}
        previous_real.update({c['id']: c for c in records})
        gis = [c for c in current['chunks'] if c.get('kind') not in REAL_KINDS]
        current['chunks'] = gis + sorted(previous_real.values(), key=lambda c: c['id'])
        legacy_tiles = sum(c.get('localCoordinateVersion', 2) < 3 for c in previous_real.values())
        current['real3dPublication'] = {'partial': partial, 'publishedTiles': len(previous_real), 'legacyV2PreviewTiles': legacy_tiles,
                                      'publishedBytes': sum(c['bytes'] for c in previous_real.values()),
                                      'reportUrl': '/data/jongno-real-publication.json', 'provenance': PROVENANCE}
        write_json(manifest_path, current)
    report = {'createdAt': datetime.now(timezone.utc).isoformat(), 'partial': partial,
              'metadataDiscovered': len(paths), 'readyVersionedTiles': len(candidates),
              'excludedEmptyTiles': empty, 'notReadyOrInvalidTiles': unavailable,
              'publishedThisRun': len(records), 'copiedThisRun': copied, 'hardlinkedThisRun': linked, 'reusedThisRun': reused,
              'bytesThisRun': published_bytes, 'publishedTiles': len(previous_real),
              'publishedBytes': sum(c['bytes'] for c in previous_real.values()),
              'actualFeatureCount': sum(c.get('actualFeatureCount', 0) for c in previous_real.values()),
              'texturePackVersion': 2, 'localCoordinateVersions': sorted({c.get('localCoordinateVersion', 2) for c in previous_real.values()}),
              'localCoordinateVersion': 3 if not legacy_tiles else 2,
              'featureGeometryVersion': 2 if not legacy_tiles else None, 'legacyV2PreviewTiles': legacy_tiles,
              'geometryCleanupVersion': 1,
              'coordinateContract': '[North-552531, ellipsoidal height-42.521392+feature offset, East-197897] metres',
              'provenance': PROVENANCE,
              'limits': ['Feature counts are per-tile retained records, not deduplicated building totals.',
                         'Partial publication is a preview and does not establish complete district coverage.',
                         'Legacy v2 preview tiles predate the multi-primitive footprint union correction; final publication rejects them.']}
    write_json(root/'docs/vworld-real-publication.json', report)
    write_json(root/'public/data/jongno-real-publication.json', report)
    write_json(root/'.vworld-cache/real-publish-progress.json', report)
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--partial', action='store_true')
    parser.add_argument('--limit', type=int)
    args = parser.parse_args()
    try:
        report = publish(partial=args.partial, limit=args.limit)
        print(json.dumps({k: report[k] for k in ('partial', 'publishedThisRun', 'publishedTiles', 'publishedBytes', 'notReadyOrInvalidTiles')}))
    except (OSError, ValueError, RuntimeError, TypeError, KeyError):
        print('Publication stopped: source validation or manifest coordination failed; no credentials were read.')
        raise SystemExit(1)
