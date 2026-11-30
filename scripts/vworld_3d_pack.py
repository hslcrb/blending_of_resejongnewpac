"""Prepare VWorld delivery textures (1024px/JPEG88) and legacy plaza heights.

Run alongside vworld_3d_tiles.py with --watch. Files are replaced atomically;
raw B3DM and the decoded PNG GLBs in 3d-ready remain unchanged.
"""
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import argparse
import json
import math
from pathlib import Path
import struct
import time

from PIL import Image
import numpy as np
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[1]
PACK_VERSION = 2
LOCAL_COORDINATE_VERSION = 3
FEATURE_GEOMETRY_VERSION = 2


def atomic_write(path, data):
    temp = path.with_name(path.name + '.packing')
    temp.write_bytes(data)
    temp.replace(path)


def pack_metadata(path, *, metadata=None, local_glb=None, source_glb=None):
    metadata = metadata if metadata is not None else json.loads(path.read_text(encoding='utf-8'))
    if metadata.get('feature_geometry_version') != FEATURE_GEOMETRY_VERSION:
        raise ValueError('Feature geometry metadata is obsolete; rebuild this tile from its original B3DM')
    if local_glb is None and metadata.get('texture_pack_version') == PACK_VERSION and metadata.get('local_coordinate_version') == LOCAL_COORDINATE_VERSION and metadata.get('geometry_cleanup_version') == 1:
        return None
    for feature in metadata['batch_features']:
        centroid = shape(feature['footprint_5186']).centroid
        feature['centroid_5186'] = [centroid.x, centroid.y]
        feature['min_height'] = feature['bounds_5186_height'][2]
        x, y = centroid.y - 552531, 197897 - centroid.x
        distance = math.hypot(max(-210 - x, 0, x - 240), max(-260 - y, 0, y - 168))
        t = min(1.0, max(0.0, distance / 150))
        weight = t * t * (3 - 2 * t)
        feature['vertical_offset_m'] = (feature['min_height'] - 42.521392) * (weight - 1)
    metadata['geometry_cleanup_version'] = 1
    if not metadata.get('local_file'):
        metadata['texture_pack_version'] = PACK_VERSION
        metadata['local_coordinate_version'] = LOCAL_COORDINATE_VERSION
        atomic_write(path, json.dumps(metadata, ensure_ascii=False, indent=2).encode('utf-8'))
        return {'before': 0, 'after': 0}
    glb_path = ROOT / metadata['local_file']
    raw = local_glb if local_glb is not None else glb_path.read_bytes()
    length = struct.unpack_from('<I', raw, 12)[0]
    gltf = json.loads(raw[20:20 + length])
    mesh_map = {old: new for new, old in enumerate(i for i, mesh in enumerate(gltf['meshes']) if mesh['primitives'])}
    gltf['meshes'] = [mesh for mesh in gltf['meshes'] if mesh['primitives']]
    for node in gltf.get('nodes', []):
        if 'mesh' in node:
            old = node.pop('mesh')
            if old in mesh_map:
                node['mesh'] = mesh_map[old]
    binary = bytearray(raw[28 + length:])
    original = source_glb if source_glb is not None else (ROOT / metadata['file']).read_bytes()
    original_length = struct.unpack_from('<I', original, 12)[0]
    original_gltf = json.loads(original[20:20 + original_length])
    original_binary = original[28 + original_length:]
    offsets = {str(feature['batch_id']): feature['vertical_offset_m'] for feature in metadata['batch_features']}
    extras = gltf.setdefault('extras', {}).setdefault('vworld', {})
    previous_offsets = extras.get('vertical_alignment', {})
    adjusted = set()
    for mesh in gltf['meshes']:
        for primitive in mesh['primitives']:
            pos_index = primitive['attributes']['POSITION']
            if pos_index in adjusted:
                continue
            adjusted.add(pos_index)
            accessor = gltf['accessors'][pos_index]
            view = gltf['bufferViews'][accessor['bufferView']]
            positions = np.ndarray((accessor['count'], 3), dtype='<f4', buffer=binary,
                                   offset=view.get('byteOffset', 0) + accessor.get('byteOffset', 0))
            batch_index = primitive['attributes'].get('_BATCHID')
            if batch_index is None:
                ids = np.zeros(len(positions), dtype='u1')
            else:
                batch_accessor = gltf['accessors'][batch_index]
                batch_view = gltf['bufferViews'][batch_accessor['bufferView']]
                dtype = {5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[batch_accessor['componentType']]
                ids = np.ndarray((batch_accessor['count'],), dtype=dtype, buffer=binary,
                                 offset=batch_view.get('byteOffset', 0) + batch_accessor.get('byteOffset', 0))
            for batch_id in np.unique(ids):
                key = str(int(batch_id))
                positions[ids == batch_id, 1] += offsets.get(key, 0) - previous_offsets.get(key, 0)
            accessor['min'] = positions.min(axis=0).tolist()
            accessor['max'] = positions.max(axis=0).tolist()
    extras['vertical_alignment'] = offsets
    extras['local_coordinate_version'] = LOCAL_COORDINATE_VERSION
    extras['feature_geometry_version'] = FEATURE_GEOMETRY_VERSION
    replacements = {}
    converted, transparent = 0, 0
    texture_sizes = []
    used_images = {texture['source'] for texture in gltf.get('textures', []) if 'source' in texture}
    alpha_images = set()
    for material in gltf.get('materials', []):
        texture_index = material.get('pbrMetallicRoughness', {}).get('baseColorTexture', {}).get('index')
        if texture_index is not None and material.get('alphaMode', 'OPAQUE') in ('MASK', 'BLEND'):
            alpha_images.add(gltf['textures'][texture_index]['source'])
    for index, image in enumerate(gltf.get('images', [])):
        if index not in used_images:
            continue
        original_image = original_gltf['images'][index]
        view = original_gltf['bufferViews'][original_image['bufferView']]
        start = view.get('byteOffset', 0)
        source = original_binary[start:start + view['byteLength']]
        with Image.open(BytesIO(source)) as pixels:
            pixels.load()
            original_size = list(pixels.size)
            pixels.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
            jpeg = BytesIO()
            if index in alpha_images and pixels.convert('RGBA').getchannel('A').getextrema() != (255, 255):
                pixels.save(jpeg, 'PNG', optimize=True)
                image['mimeType'] = 'image/png'
                transparent += 1
            else:
                pixels.convert('RGB').save(jpeg, 'JPEG', quality=88, subsampling=2, optimize=True)
                image['mimeType'] = 'image/jpeg'
                converted += 1
            replacements[image['bufferView']] = jpeg.getvalue()
            texture_sizes.append({'original': original_size, 'delivery': list(pixels.size)})
    packed = bytearray()
    for index, view in enumerate(gltf['bufferViews']):
        start = view.get('byteOffset', 0)
        data = replacements.get(index, binary[start:start + view['byteLength']])
        packed.extend(b'\0' * (-len(packed) % 4))
        view['byteOffset'] = len(packed)
        view['byteLength'] = len(data)
        packed.extend(data)
    packed.extend(b'\0' * (-len(packed) % 4))
    gltf['buffers'][0]['byteLength'] = len(packed)
    extras['texture_encoding'] = 'Photographic atlas: max 1024px, JPEG quality 88; material MASK/BLEND alpha preserved as PNG; original full-size textures remain in source cache'
    encoded = json.dumps(gltf, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    encoded += b' ' * (-len(encoded) % 4)
    final = struct.pack('<4sII', b'glTF', 2, 28 + len(encoded) + len(packed)) + struct.pack('<I4s', len(encoded), b'JSON') + encoded + struct.pack('<I4s', len(packed), b'BIN\0') + packed
    atomic_write(glb_path, final)
    metadata.setdefault('local_bytes_before_texture_pack', len(raw))
    metadata['local_bytes'] = len(final)
    metadata['texture_pack_version'] = PACK_VERSION
    metadata['local_coordinate_version'] = LOCAL_COORDINATE_VERSION
    metadata['local_coordinate_contract'] = 'Standard glTF import yields [North - 552531, -(East - 197897), height - 42.521392 + feature.vertical_offset_m]; the existing Sejong plaza has a 150m smooth transition band.'
    metadata['texture_encoding'] = {'jpeg_quality': 88, 'subsampling': '4:2:0', 'max_dimension': 1024,
                                    'converted_images': converted, 'alpha_images_preserved': transparent,
                                    'converted_image_dimensions': texture_sizes}
    atomic_write(path, json.dumps(metadata, ensure_ascii=False, indent=2).encode('utf-8'))
    return {'before': len(raw), 'after': len(final)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--watch', action='store_true')
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    directory = ROOT / '.vworld-cache/3d-local'
    processed = set()
    while True:
        pending = [p for p in directory.glob('*.json') if p.name not in ('manifest.json', 'complete.json') and p.name not in processed]
        before = after = converted = 0
        errors = []
        with ThreadPoolExecutor(max_workers=args.workers) as executor:
            futures = {executor.submit(pack_metadata, path): path for path in pending}
            for future, path in futures.items():
                try:
                    result = future.result()
                    processed.add(path.name)
                    if result:
                        converted += 1
                        before += result['before']
                        after += result['after']
                except (PermissionError, json.JSONDecodeError):
                    pass  # Downloader may be publishing a new file; retry next pass.
                except Exception as exc:
                    errors.append({'file': path.name, 'error_type': type(exc).__name__, 'message': str(exc)[:120]})
        if converted or errors:
            print(json.dumps({'processed': len(processed), 'newly_packed': converted, 'before_bytes': before, 'after_bytes': after, 'errors': errors}), flush=True)
        manifest = ROOT / '.vworld-cache/3d-ready/manifest.json'
        if manifest.exists():
            final = json.loads(manifest.read_text(encoding='utf-8'))
            selection_path = ROOT / '.vworld-cache/3d-ready/selection.json'
            expected = len(json.loads(selection_path.read_text(encoding='utf-8'))['lod4'])
            if final.get('selected_tiles') == expected and len(final.get('tiles', [])) + len(final.get('errors', [])) == expected:
                current = [path for path in directory.glob('*.json') if path.name not in ('manifest.json', 'complete.json')]
                if all(path.name in processed for path in current):
                    tiles = [json.loads(path.read_text(encoding='utf-8')) for path in current]
                    present = {tile['source_url'] for tile in tiles}
                    final['tiles'] = sorted(tiles, key=lambda tile: tile['source_url'])
                    final['errors'] = [error for error in final.get('errors', []) if error['source_url'] not in present]
                    final['local_bytes'] = sum(tile['local_bytes'] for tile in tiles)
                    final['texture_pack_version'] = PACK_VERSION
                    final['local_coordinate_version'] = LOCAL_COORDINATE_VERSION
                    final['feature_geometry_version'] = FEATURE_GEOMETRY_VERSION
                    final['ready_bytes'] = sum(tile['ready_bytes'] for tile in tiles)
                    final['triangles'] = sum(tile['triangles'] for tile in tiles)
                    final['nonempty_tiles'] = sum(bool(tile['triangles']) for tile in tiles)
                    final['retained_features'] = sum(not feature['excluded'] for tile in tiles for feature in tile['batch_features'])
                    final['protected_features_excluded'] = sum(feature['exclusion_reason'] == 'protected_sejong' for tile in tiles for feature in tile['batch_features'])
                    final['max_local_file_bytes'] = max((tile['local_bytes'] for tile in tiles), default=0)
                    valid_files = all(not tile['local_file'] or ((ROOT / tile['local_file']).is_file()
                                      and (ROOT / tile['local_file']).stat().st_size == tile['local_bytes']) for tile in tiles)
                    serialized = json.dumps(final, ensure_ascii=False, indent=2).encode('utf-8')
                    atomic_write(manifest, serialized)
                    atomic_write(directory / 'manifest.json', serialized)
                    if len(tiles) == final['selected_tiles'] and not final['errors'] and valid_files:
                        completion = {'tiles': final['nonempty_tiles'], 'metadata_tiles': len(tiles),
                                      'excluded_empty_tiles': len(tiles) - final['nonempty_tiles'],
                                      'errors': [], 'texture_pack_version': PACK_VERSION,
                                      'local_coordinate_version': LOCAL_COORDINATE_VERSION,
                                      'feature_geometry_version': FEATURE_GEOMETRY_VERSION, 'local_bytes': final['local_bytes']}
                        atomic_write(directory / 'complete.json', json.dumps(completion, indent=2).encode('utf-8'))
                    print(json.dumps({key: final[key] for key in ('nonempty_tiles', 'retained_features', 'protected_features_excluded', 'local_bytes', 'triangles')}), flush=True)
                    break
        if not args.watch:
            break
        time.sleep(5)


if __name__ == '__main__':
    main()
