"""Download public VWorld 3D Tiles selected by the official WebGL 3 configuration.

Raw B3DM is cached privately. Ready GLBs contain decoded Draco geometry and PNG
atlases, with original glTF coordinates. No API key is sent to the CDN.
"""
from __future__ import annotations

import argparse
import copy
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import math
import errno
import shutil
from pathlib import Path
import struct
import subprocess
from urllib.parse import urljoin, urlparse

import DracoPy
import numpy as np
from pyproj import Transformer
import requests
from shapely.geometry import MultiPoint, Polygon, box, shape, mapping
from shapely.ops import transform, unary_union

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_ROOT = 'https://cdn.vworld.kr/TDServer/services/map4/'
LOD_ROOTS = {'lod4': 'TG9ENA.json', 'lod3': 'TG9EMw.json', 'lod2': 'TG9EMg.json'}
PROTECTED_IDS = {'LT_C_BLDGINFO.10826063', 'LT_C_BLDGINFO.10826095'}
ECEF_TO_LLH = Transformer.from_crs(4978, 4979, always_xy=True)
LLH_TO_LOCAL = Transformer.from_crs(4979, 5186, always_xy=True)
LOCAL_TO_LLH = Transformer.from_crs(5186, 4326, always_xy=True)
FEATURE_GEOMETRY_VERSION = 2
LOCAL_COORDINATE_VERSION = 3


def aggregate_batch_features(records, batch_table, district, protected):
    """Summarize complete features before excluding any material primitive.

    Projected triangle unions preserve concavities and courtyards. Features
    whose geometry projects entirely to lines use their combined vertex hull.
    Only indexed vertices contribute to bounds and minimum height.
    """
    batches = {}
    for record in records:
        faces = record['faces']
        ids = np.asarray(record['batch_ids']).reshape(-1)
        face_ids = ids[faces]
        if len(face_ids) and np.any(face_ids != face_ids[:, :1]):
            raise ValueError('A triangle references vertices from multiple batch features')
        for batch_id in np.unique(face_ids):
            batch_id = int(batch_id)
            batch_faces = faces[face_ids[:, 0] == batch_id]
            coordinates = record['local'][np.unique(batch_faces)]
            accumulator = batches.setdefault(batch_id, {'coordinates': [], 'polygons': [], 'primitive_count': 0, 'triangles': 0})
            accumulator['coordinates'].append(coordinates)
            accumulator['primitive_count'] += 1
            accumulator['triangles'] += len(batch_faces)
            for triangle in record['local'][batch_faces, :2]:
                polygon = Polygon(triangle)
                if polygon.area > 1e-5:
                    accumulator['polygons'].append(polygon)
    features, excluded = {}, set()
    for batch_id, accumulator in sorted(batches.items()):
        coordinates = np.concatenate(accumulator['coordinates'])
        if accumulator['polygons']:
            footprint = unary_union(accumulator['polygons'])
            footprint_method = 'projected_triangle_union'
        else:
            footprint = MultiPoint(coordinates[:, :2]).convex_hull
            footprint_method = 'combined_vertex_hull_fallback'
        outside = not footprint.intersects(district)
        protected_feature = footprint.intersection(protected).area > 1.0
        if outside or protected_feature:
            excluded.add(batch_id)
        properties = {key: value[batch_id] for key, value in batch_table.items() if isinstance(value, list) and batch_id < len(value)}
        features[str(batch_id)] = {'batch_id': batch_id, 'properties': properties,
            'bounds_5186_height': [*coordinates.min(axis=0).tolist(), *coordinates.max(axis=0).tolist()],
            'footprint_5186': mapping(footprint), 'footprint_method': footprint_method,
            'source_primitive_count': accumulator['primitive_count'], 'source_triangles': accumulator['triangles'],
            'excluded': outside or protected_feature,
            'exclusion_reason': 'protected_sejong' if protected_feature else ('outside_jongno' if outside else None)}
    return features, excluded


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def dump_json(path, data):
    atomic_bytes(Path(path), json.dumps(data, ensure_ascii=False, indent=2).encode('utf-8'))


def atomic_bytes(path, data):
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_bytes(data)
    temporary.replace(path)


def valid_binary(path, magic):
    if not path.is_file() or path.stat().st_size < 12:
        return False
    with path.open('rb') as stream:
        header = stream.read(12)
    return header[:4] == magic and struct.unpack_from('<I', header, 8)[0] == path.stat().st_size


class Downloader:
    def __init__(self, root=ROOT):
        self.root = Path(root)
        self.cache = self.root / '.vworld-cache' / '3d-source'
        self.ready = self.root / '.vworld-cache' / '3d-ready'
        self.local = self.root / '.vworld-cache' / '3d-local'
        self.cache.mkdir(parents=True, exist_ok=True)
        self.ready.mkdir(parents=True, exist_ok=True)
        self.local.mkdir(parents=True, exist_ok=True)
        features = read_json(self.root / '.vworld-cache/jongno-boundary.json')['features']
        self.district = unary_union([shape(f['geometry']) for f in features])
        self.district_ll = transform(LOCAL_TO_LLH.transform, self.district)
        buildings = read_json(self.root / '.vworld-cache/buildings.json')['features']
        protected = [shape(f['geometry']) for f in buildings if f.get('id') in PROTECTED_IDS]
        if len(protected) != len(PROTECTED_IDS):
            raise ValueError('Both protected Sejong building footprints are required')
        self.protected = unary_union(protected)
        self.ktx = self.root / '.vworld-cache/3d-tools/ktx/bin/ktx.exe'
        if not self.ktx.exists():
            raise FileNotFoundError('Portable Khronos KTX executable is required')

    def fetch(self, url):
        parsed = urlparse(url)
        if parsed.scheme != 'https' or parsed.netloc != 'cdn.vworld.kr' or not parsed.path.startswith('/TDServer/services/map4/') or parsed.query:
            raise ValueError('Only public official CDN tile URLs without authentication are allowed')
        relative = parsed.path[len('/TDServer/services/map4/'):]
        if '..' in Path(relative).parts:
            raise ValueError('Invalid cache path')
        path = self.cache / relative
        if path.is_file():
            try:
                if path.suffix == '.json':
                    read_json(path)
                    return path
                if valid_binary(path, b'b3dm'):
                    return path
            except (ValueError, UnicodeError):
                pass
        if shutil.disk_usage(self.root).free < 1_000_000_000:
            raise OSError(errno.ENOSPC, 'Less than 1GB free; stopped before downloading another tile')
        response = requests.get(url, timeout=(15, 90))
        if response.status_code != 200:
            raise RuntimeError(f'Public tile HTTP {response.status_code}')
        if len(response.content) > 100_000_000:
            raise ValueError('Unexpectedly large tile')
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_bytes(path, response.content)
        return path

    def intersects(self, region):
        if not region:
            return True
        w, s, e, n = [math.degrees(v) for v in region[:4]]
        return self.district_ll.intersects(box(w, s, e, n))

    def selected_tiles(self, lod):
        selected = []
        visited = set()

        def visit_document(url, parent_transform):
            if url in visited:
                return
            visited.add(url)
            document = read_json(self.fetch(url))
            visit_node(document['root'], url, parent_transform)

        def visit_node(node, base_url, parent_transform):
            region = node.get('boundingVolume', {}).get('region')
            if not self.intersects(region):
                return
            node_transform = np.asarray(node.get('transform', np.eye(4).flatten(order='F')), dtype=float).reshape((4, 4), order='F')
            matrix = parent_transform @ node_transform
            content = node.get('content') or {}
            uri = content.get('uri', content.get('url'))
            if uri and uri.lower().endswith('.json'):
                visit_document(urljoin(base_url, uri), matrix)
                return
            children = node.get('children', [])
            if children:
                for child in children:
                    visit_node(child, base_url, matrix)
            elif uri and uri.lower().endswith('.b3dm'):
                selected.append({'source_url': urljoin(base_url, uri), 'region_radians': region,
                                 'tile_transform_column_major': matrix.flatten(order='F').tolist(),
                                 'geometric_error': node.get('geometricError'), 'lod': lod})

        visit_document(urljoin(PUBLIC_ROOT, LOD_ROOTS[lod]), np.eye(4))
        # Some top-level group trees can reference the same content more than once.
        return list({entry['source_url']: entry for entry in selected}.values())

    def convert(self, entry):
        identifier = Path(urlparse(entry['source_url']).path).stem + '_' + hashlib.sha256(entry['source_url'].encode()).hexdigest()[:10]
        out = self.ready / f'{identifier}.glb'
        meta_path = self.ready / f'{identifier}.json'
        local_meta_path = self.local / f'{identifier}.json'
        if local_meta_path.exists():
            try:
                cached = read_json(local_meta_path)
                if cached.get('texture_pack_version') == 2 and cached.get('local_coordinate_version') == LOCAL_COORDINATE_VERSION and cached.get('feature_geometry_version') == FEATURE_GEOMETRY_VERSION:
                    if not cached.get('local_file') or (valid_binary(self.root / cached['local_file'], b'glTF') and (self.root / cached['local_file']).stat().st_size == cached['local_bytes']):
                        return cached
            except (ValueError, UnicodeError, KeyError):
                pass
        if meta_path.exists():
            try:
                metadata = read_json(meta_path)
                if metadata.get('feature_geometry_version') == FEATURE_GEOMETRY_VERSION and (valid_binary(out, b'glTF') or metadata['triangles'] == 0):
                    return self.localize(metadata, identifier)
            except (ValueError, UnicodeError, KeyError):
                pass
        source = self.fetch(entry['source_url'])
        raw = source.read_bytes()
        magic, version, length, ftj, ftb, btj, btb = struct.unpack_from('<4s6I', raw)
        if magic != b'b3dm' or version != 1 or length != len(raw):
            raise ValueError('Unsupported B3DM header')
        feature = json.loads(raw[28:28 + ftj].decode('utf-8').strip(' \0'))
        batch_start = 28 + ftj + ftb
        batch = json.loads(raw[batch_start:batch_start + btj].decode('utf-8').strip(' \0')) if btj else {}
        glb = raw[28 + ftj + ftb + btj + btb:]
        if glb[:4] != b'glTF':
            raise ValueError('Missing glTF payload')
        json_length = struct.unpack_from('<I', glb, 12)[0]
        original = json.loads(glb[20:20 + json_length])
        binary = glb[28 + json_length:]
        result = copy.deepcopy(original)
        new_binary = bytearray()
        result['bufferViews'] = []
        result['accessors'] = []
        rtc = np.asarray(feature.get('RTC_CENTER', [0, 0, 0]), dtype=float)
        tile_matrix = np.asarray(entry['tile_transform_column_major']).reshape((4, 4), order='F')
        batch_features = {}
        vertex_count = triangle_count = 0

        def original_view(index):
            view = original['bufferViews'][index]
            start = view.get('byteOffset', 0)
            return binary[start:start + view['byteLength']]

        def original_accessor(index):
            accessor = original['accessors'][index]
            if 'sparse' in accessor:
                raise ValueError('Sparse glTF accessor is not supported')
            view = original['bufferViews'][accessor['bufferView']]
            dtypes = {5120: 'i1', 5121: 'u1', 5122: '<i2', 5123: '<u2', 5125: '<u4', 5126: '<f4'}
            dtype = np.dtype(dtypes[accessor['componentType']])
            width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[accessor['type']]
            offset = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
            return np.ndarray((accessor['count'], width), dtype=dtype, buffer=binary, offset=offset,
                              strides=(view.get('byteStride', width * dtype.itemsize), dtype.itemsize)).copy()

        def append_view(data, target=None):
            new_binary.extend(b'\0' * (-len(new_binary) % 4))
            view = {'buffer': 0, 'byteOffset': len(new_binary), 'byteLength': len(data)}
            if target:
                view['target'] = target
            result['bufferViews'].append(view)
            new_binary.extend(data)
            return len(result['bufferViews']) - 1

        def append_accessor(array, target, kind):
            array = np.ascontiguousarray(array)
            if array.dtype.kind == 'f':
                array = array.astype('<f4')
                component = 5126
            elif array.dtype.itemsize <= 1:
                array = array.astype('u1')
                component = 5121
            elif array.dtype.itemsize <= 2:
                array = array.astype('<u2')
                component = 5123
            else:
                array = array.astype('<u4')
                component = 5125
            accessor = {'bufferView': append_view(array.tobytes(), target), 'componentType': component,
                        'count': len(array), 'type': kind}
            if len(array):
                flat = array.reshape((len(array), -1))
                accessor['min'] = flat.min(axis=0).tolist()
                accessor['max'] = flat.max(axis=0).tolist()
            result['accessors'].append(accessor)
            return len(result['accessors']) - 1

        records = []
        for mesh in result.get('meshes', []):
            for primitive in mesh['primitives']:
                draco = primitive.get('extensions', {}).get('KHR_draco_mesh_compression')
                if primitive.get('mode', 4) != 4:
                    raise ValueError('Only triangle primitives are supported')
                if draco:
                    decoded = DracoPy.decode(original_view(draco['bufferView']))
                    attributes = {a['unique_id']: a['data'] for a in decoded.attributes}
                    arrays = {name: attributes[index] for name, index in draco['attributes'].items()}
                    faces = decoded.faces.astype('uint32')
                else:
                    arrays = {name: original_accessor(index) for name, index in primitive['attributes'].items()}
                    faces = original_accessor(primitive['indices']).reshape((-1, 3)).astype('uint32')
                points = arrays['POSITION'].astype(float)
                # The official VWorld root glTF node rotates X -90 degrees; the
                # standard glTF Y-up -> 3D Tiles Z-up rotation cancels it.
                ecef = points + rtc
                ecef = (tile_matrix @ np.column_stack((ecef, np.ones(len(ecef)))).T).T[:, :3]
                lon, lat, height = ECEF_TO_LLH.transform(*ecef.T)
                east, north, _ = LLH_TO_LOCAL.transform(lon, lat, height)
                local = np.column_stack((east, north, height))
                batch_ids = arrays.get('_BATCHID', np.zeros((len(points), 1), dtype='u1')).reshape(-1)
                records.append({'mesh': mesh, 'primitive': primitive, 'arrays': arrays, 'faces': faces,
                                'batch_ids': batch_ids, 'local': local})
        batch_features, excluded = aggregate_batch_features(records, batch, self.district, self.protected)
        for mesh in result.get('meshes', []):
            mesh['primitives'] = []
        for record in records:
            mesh, primitive, arrays, faces, batch_ids = [record[key] for key in ('mesh', 'primitive', 'arrays', 'faces', 'batch_ids')]
            if excluded:
                faces = faces[~np.isin(batch_ids[faces], list(excluded)).any(axis=1)]
            if len(faces) == 0:
                continue
            used, inverse = np.unique(faces, return_inverse=True)
            faces = inverse.reshape((-1, 3)).astype('uint32')
            primitive['attributes'] = {name: append_accessor(array[used], 34962, 'SCALAR' if array.shape[1] == 1 else f'VEC{array.shape[1]}') for name, array in arrays.items()}
            primitive['indices'] = append_accessor(faces.reshape(-1), 34963, 'SCALAR')
            primitive.get('extensions', {}).pop('KHR_draco_mesh_compression', None)
            if not primitive.get('extensions'):
                primitive.pop('extensions', None)
            mesh['primitives'].append(primitive)
            vertex_count += len(used)
            triangle_count += len(faces)

        mesh_map = {old: new for new, old in enumerate(i for i, mesh in enumerate(result['meshes']) if mesh['primitives'])}
        result['meshes'] = [mesh for mesh in result['meshes'] if mesh['primitives']]
        for node in result.get('nodes', []):
            if 'mesh' in node:
                old = node.pop('mesh')
                if old in mesh_map:
                    node['mesh'] = mesh_map[old]

        for image_index, image in enumerate(result.get('images', [])):
            image_bytes = original_view(image['bufferView'])
            if image.get('mimeType') == 'image/ktx2':
                converted = subprocess.run([str(self.ktx), 'extract', '--transcode', 'rgba8', '-', '-'], input=image_bytes, capture_output=True, timeout=120)
                if converted.returncode or not converted.stdout.startswith(b'\x89PNG\r\n\x1a\n'):
                    raise RuntimeError(f'KTX texture decoding failed ({converted.returncode})')
                image_bytes = converted.stdout
                image['mimeType'] = 'image/png'
            image['bufferView'] = append_view(image_bytes)
        for texture in result.get('textures', []):
            basis = texture.get('extensions', {}).pop('KHR_texture_basisu', None)
            if basis:
                texture['source'] = basis['source']
            if not texture.get('extensions'):
                texture.pop('extensions', None)
        for key in ('extensionsUsed', 'extensionsRequired'):
            result[key] = [value for value in result.get(key, []) if value not in ('KHR_draco_mesh_compression', 'KHR_texture_basisu')]
            if not result[key]:
                result.pop(key, None)
        new_binary.extend(b'\0' * (-len(new_binary) % 4))
        result['buffers'] = [{'byteLength': len(new_binary)}]
        result.setdefault('asset', {})['copyright'] = 'VWorld / Ministry of Land, Infrastructure and Transport, Republic of Korea'
        result.setdefault('extras', {})['vworld'] = {'rtc_center': rtc.tolist(), 'source_url': entry['source_url']}
        json_bytes = json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        json_bytes += b' ' * (-len(json_bytes) % 4)
        final = struct.pack('<4sII', b'glTF', 2, 28 + len(json_bytes) + len(new_binary)) + struct.pack('<I4s', len(json_bytes), b'JSON') + json_bytes + struct.pack('<I4s', len(new_binary), b'BIN\0') + new_binary
        metadata = {**entry, 'file': str(out.relative_to(self.root)).replace('\\', '/') if triangle_count else None,
                    'source_cache_file': str(source.relative_to(self.root)).replace('\\', '/'), 'decoded_source_cached': False,
                    'rtc_center': rtc.tolist(), 'vertices': vertex_count, 'triangles': triangle_count,
                    'source_bytes': len(raw), 'ready_bytes': len(final) if triangle_count else 0,
                    'batch_length': feature.get('BATCH_LENGTH'), 'batch_features': list(batch_features.values()),
                    'feature_geometry_version': FEATURE_GEOMETRY_VERSION,
                    'coordinate_contract': 'Blender standard glTF import produces ECEF deltas; add rtc_center, apply tile_transform, EPSG4978 -> EPSG4979 -> EPSG5186. Preserve ellipsoidal height.'}
        return self.localize(metadata, identifier, source_glb=final)

    def localize(self, metadata, identifier, source_glb=None):
        """Write scene-coordinate GLB: glTF axes (North, Up, East) in metres."""
        local_path = self.local / f'{identifier}.glb'
        local_meta_path = self.local / f'{identifier}.json'
        if local_meta_path.exists():
            try:
                current = read_json(local_meta_path)
                if current.get('texture_pack_version') == 2 and current.get('local_coordinate_version') == LOCAL_COORDINATE_VERSION and current.get('feature_geometry_version') == FEATURE_GEOMETRY_VERSION and (not metadata['triangles'] or (valid_binary(local_path, b'glTF') and local_path.stat().st_size == current['local_bytes'])):
                    return current
            except (ValueError, UnicodeError):
                pass
        local_glb = None
        if metadata['triangles']:
            raw = source_glb if source_glb is not None else (self.root / metadata['file']).read_bytes()
            source_glb = raw
            length = struct.unpack_from('<I', raw, 12)[0]
            gltf = json.loads(raw[20:20 + length])
            binary = bytearray(raw[28 + length:])
            standard_root = np.array([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1], dtype=float)
            identity = np.eye(4).flatten(order='F')
            for node in gltf.get('nodes', []):
                matrix = np.array(node.get('matrix', identity))
                if not (np.allclose(matrix, identity) or (node.get('children') and np.allclose(matrix, standard_root))):
                    raise ValueError('Unexpected node transform; explicit local-coordinate conversion required')
                if node.get('translation') or node.get('rotation') or node.get('scale'):
                    raise ValueError('Unexpected node TRS transform')
                node.pop('matrix', None)
            rtc = np.array(metadata['rtc_center'])
            matrix = np.array(metadata['tile_transform_column_major']).reshape((4, 4), order='F')
            done = set()
            for mesh in gltf['meshes']:
                for primitive in mesh['primitives']:
                    primitive['attributes'].pop('NORMAL', None)
                    index = primitive['attributes']['POSITION']
                    if index in done:
                        continue
                    done.add(index)
                    accessor = gltf['accessors'][index]
                    view = gltf['bufferViews'][accessor['bufferView']]
                    offset = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
                    positions = np.ndarray((accessor['count'], 3), dtype='<f4', buffer=binary, offset=offset)
                    ecef = positions.astype(float) + rtc
                    ecef = (matrix @ np.column_stack((ecef, np.ones(len(ecef)))).T).T[:, :3]
                    lon, lat, height = ECEF_TO_LLH.transform(*ecef.T)
                    east, north, _ = LLH_TO_LOCAL.transform(lon, lat, height)
                    positions[:] = np.column_stack((north - 552531.0, np.asarray(height) - 42.521392, east - 197897.0))
                    accessor['min'] = positions.min(axis=0).tolist()
                    accessor['max'] = positions.max(axis=0).tolist()
            gltf.setdefault('extras', {})['vworld']['coordinates'] = 'Scene-local glTF axes [North - 552531, ellipsoidal height - 42.521392, East - 197897] metres, EPSG5186 horizontal'
            json_bytes = json.dumps(gltf, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
            json_bytes += b' ' * (-len(json_bytes) % 4)
            final = struct.pack('<4sII', b'glTF', 2, 28 + len(json_bytes) + len(binary)) + struct.pack('<I4s', len(json_bytes), b'JSON') + json_bytes + struct.pack('<I4s', len(binary), b'BIN\0') + binary
            local_glb = final
            metadata['local_file'] = str(local_path.relative_to(self.root)).replace('\\', '/')
            metadata['local_bytes'] = len(final)
        else:
            metadata['local_file'] = None
            metadata['local_bytes'] = 0
        metadata['local_coordinate_contract'] = 'Standard glTF import into Blender yields [North - 552531, -(East - 197897), height - 42.521392]; no additional RTC/axis transform.'
        from vworld_3d_pack import pack_metadata
        pack_metadata(local_meta_path, metadata=metadata, local_glb=local_glb, source_glb=source_glb)
        metadata = read_json(local_meta_path)
        dump_json(self.ready / f'{identifier}.json', metadata)
        return metadata


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    downloader = Downloader()
    selected = downloader.selected_tiles('lod4')
    fallbacks = {lod: downloader.selected_tiles(lod) for lod in ('lod3', 'lod2')}
    dump_json(downloader.ready / 'selection.json', {'lod4': selected, **fallbacks})
    print(json.dumps({'selected_lod4': len(selected), 'fallbacks': {k: len(v) for k, v in fallbacks.items()} }), flush=True)
    if args.limit:
        selected = selected[:args.limit]
    results, errors = [], []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(downloader.convert, entry): entry for entry in selected}
        for future in as_completed(futures):
            try:
                results.append(future.result())
            except Exception as exc:
                if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
                    raise
                errors.append({'source_url': futures[future]['source_url'], 'error_type': type(exc).__name__, 'message': str(exc)[:200]})
            if (len(results) + len(errors)) % 10 == 0:
                print(json.dumps({'converted': len(results), 'errors': len(errors), 'total': len(selected)}), flush=True)
            if (len(results) + len(errors)) % 100 == 0:
                dump_json(downloader.ready / 'progress.json', {'converted': len(results), 'total': len(selected), 'ready_bytes': sum(r['ready_bytes'] for r in results), 'local_bytes': sum(r.get('local_bytes', 0) for r in results), 'errors': errors})
    manifest = {'source': 'Official VWorld WebGL 3 SDK public 3D Tiles configuration',
                'configuration_url': 'https://map.vworld.kr/js/ws3dmap/WS3DRelease3/json/vworld.json',
                'selected_tiles': len(selected), 'protected_2d_feature_ids': sorted(PROTECTED_IDS),
                'protected_footprint_5186': mapping(downloader.protected),
                'fallback_counts': {k: len(v) for k, v in fallbacks.items()}, 'tiles': results, 'errors': errors,
                'ready_bytes': sum(r['ready_bytes'] for r in results),
                'local_bytes': sum(r.get('local_bytes', 0) for r in results),
                'nonempty_tiles': sum(bool(r['triangles']) for r in results),
                'retained_features': sum(not f['excluded'] for r in results for f in r['batch_features']),
                'protected_features_excluded': sum(f['exclusion_reason'] == 'protected_sejong' for r in results for f in r['batch_features']),
                'texture_pack_version': 2, 'local_coordinate_version': LOCAL_COORDINATE_VERSION,
                'feature_geometry_version': FEATURE_GEOMETRY_VERSION,
                'max_local_file_bytes': max((r.get('local_bytes', 0) for r in results), default=0),
                'triangles': sum(r['triangles'] for r in results)}
    dump_json(downloader.ready / 'manifest.json', manifest)
    if not args.limit and not errors and len(results) == len(selected):
        valid_files = all(not r['local_file'] or (valid_binary(ROOT / r['local_file'], b'glTF') and (ROOT / r['local_file']).stat().st_size == r['local_bytes']) for r in results)
        if not valid_files:
            raise RuntimeError('Final delivery file validation failed; completion marker was not written')
        dump_json(downloader.local / 'manifest.json', manifest)
        dump_json(downloader.local / 'complete.json', {'tiles': manifest['nonempty_tiles'], 'metadata_tiles': len(results),
                  'excluded_empty_tiles': len(results) - manifest['nonempty_tiles'], 'errors': [],
                  'texture_pack_version': 2, 'local_coordinate_version': LOCAL_COORDINATE_VERSION,
                  'feature_geometry_version': FEATURE_GEOMETRY_VERSION, 'local_bytes': manifest['local_bytes']})
    print(json.dumps({k: manifest[k] for k in ('selected_tiles', 'fallback_counts', 'ready_bytes', 'triangles')} | {'converted': len(results), 'errors': len(errors)}), flush=True)
    if errors:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
