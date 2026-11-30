"""Small synthetic publication regressions; never read project caches or secrets."""
from __future__ import annotations

import errno
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import struct
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location(
    'vworld_publication', Path(__file__).resolve().parents[1] / 'scripts/publish_vworld_real.py')
publisher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(publisher)
SOURCE = 'https://cdn.vworld.kr/TDServer/services/map4/example/tile.b3dm'


def make_glb(coordinate=3, feature=2):
    document = {'asset': {'version': '2.0'}, 'buffers': [{'byteLength': 4}],
                'extras': {'vworld': {'source_url': SOURCE,
                                     'local_coordinate_version': coordinate,
                                     'feature_geometry_version': feature}}}
    encoded = json.dumps(document, separators=(',', ':')).encode('utf-8')
    encoded += b' ' * (-len(encoded) % 4)
    binary = b'\x00' * 4
    return (struct.pack('<4sII', b'glTF', 2, 12+8+len(encoded)+8+len(binary))
            + struct.pack('<I4s', len(encoded), b'JSON') + encoded
            + struct.pack('<I4s', len(binary), b'BIN\x00') + binary)


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='vworld-publish-test-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.directory = self.root / '.vworld-cache/3d-local'
        self.directory.mkdir(parents=True)
        self.manifest_path = self.root / 'public/model/jongno-vworld/manifest.json'
        self.base_chunks = [
            {'id': 'terrain', 'kind': 'terrain', 'url': '/model/jongno-vworld/terrain.glb'},
            {'id': 'fallback', 'kind': 'covered_buildings_fallback',
             'fallbackFor': ['real-tile_1'], 'url': '/model/jongno-vworld/fallback.glb'},
        ]
        publisher.write_json(self.manifest_path, {
            'version': 1, 'coordinateSystem': 'gltf-y-up', 'chunks': self.base_chunks})

    def tile(self, coordinate=3, feature=2, *, glb_coordinate=None, glb_feature=None):
        path = self.directory / 'tile_1.json'
        binary = make_glb(coordinate if glb_coordinate is None else glb_coordinate,
                          feature if glb_feature is None else glb_feature)
        path.with_suffix('.glb').write_bytes(binary)
        metadata = {
            'local_file': '.vworld-cache/3d-local/tile_1.glb', 'local_bytes': len(binary),
            'triangles': 1, 'texture_pack_version': 2, 'geometry_cleanup_version': 1,
            'local_coordinate_version': coordinate, 'feature_geometry_version': feature,
            'source_url': SOURCE, 'private_metadata': 'SYNTHETIC-NOT-FOR-REPORT',
            'batch_features': [
                {'excluded': False, 'bounds_5186_height': [197895, 552530, 42, 197905, 552551, 72],
                 'vertical_offset_m': 2},
                {'excluded': True, 'bounds_5186_height': [0, 0, -99999, 1e9, 1e9, 1e9]},
            ],
        }
        publisher.write_json(path, metadata)
        return path, metadata, binary

    def complete(self, coordinate=3, feature=2):
        publisher.write_json(self.directory/'complete.json', {
            'tiles': 1, 'metadata_tiles': 1, 'excluded_empty_tiles': 0, 'errors': [],
            'texture_pack_version': 2, 'local_coordinate_version': coordinate,
            'feature_geometry_version': feature})

    def test_retained_bounds_axis_height_offset_and_exclusion(self):
        _, metadata, _ = self.tile()
        bounds, count = publisher.retained_bounds(metadata)
        self.assertEqual(count, 1)
        self.assertEqual(bounds['min'][::2], [-1, -2])
        self.assertEqual(bounds['max'][::2], [20, 8])
        self.assertAlmostEqual(bounds['min'][1], 44-publisher.HEIGHT_ORIGIN)
        self.assertAlmostEqual(bounds['max'][1], 74-publisher.HEIGHT_ORIGIN)

    def test_final_rejects_legacy_completion_but_partial_marks_legacy(self):
        self.tile(2, 1)
        self.complete(2, 1)
        original = self.manifest_path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'requires successful v3'):
            publisher.publish(self.root)
        self.assertEqual(self.manifest_path.read_bytes(), original)
        report = publisher.publish(self.root, partial=True, limit=1)
        self.assertEqual(report['legacyV2PreviewTiles'], 1)
        self.assertEqual(report['localCoordinateVersions'], [2])
        self.assertIsNone(report['featureGeometryVersion'])

    def test_final_rejects_legacy_metadata_even_with_current_completion(self):
        self.tile(2, 1)
        self.complete()
        original = self.manifest_path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'invalid versioned metadata'):
            publisher.publish(self.root)
        self.assertEqual(self.manifest_path.read_bytes(), original)
        self.assertFalse((self.root/'public/model/jongno-real/tile_1.glb').exists())

    def test_final_current_publication_preserves_gis_and_safe_report(self):
        _, _, binary = self.tile()
        self.complete()
        report = publisher.publish(self.root)
        manifest = json.loads(self.manifest_path.read_text())
        self.assertEqual(manifest['chunks'][:2], self.base_chunks)
        entry = manifest['chunks'][2]
        self.assertEqual(entry['sha256'], hashlib.sha256(binary).hexdigest())
        self.assertEqual(entry['bytes'], len(binary))
        self.assertEqual(entry['localCoordinateVersion'], 3)
        self.assertEqual(entry['featureGeometryVersion'], 2)
        self.assertEqual(report['legacyV2PreviewTiles'], 0)
        self.assertEqual(report['actualFeatureCount'], 1)
        self.assertEqual(report['localCoordinateVersions'], [3])
        self.assertEqual((self.root/'public/model/jongno-real/tile_1.glb').read_bytes(), binary)
        self.assertNotIn('SYNTHETIC-NOT-FOR-REPORT', self.manifest_path.read_text())
        self.assertNotIn('SYNTHETIC-NOT-FOR-REPORT', (self.root/'public/data/jongno-real-publication.json').read_text())

    def test_gis_refresh_keeps_published_actual_and_publication_metadata(self):
        self.tile()
        publisher.publish(self.root, partial=True, limit=1)
        original = json.loads(self.manifest_path.read_text())
        incoming = {'version': 1, 'coordinateSystem': 'gltf-y-up',
                    'chunks': [{'id': 'new-terrain', 'kind': 'terrain'}]}
        merged = publisher.merge_gis_manifest(self.root, incoming)
        self.assertEqual([entry['id'] for entry in merged['chunks']], ['new-terrain', 'real-tile_1'])
        self.assertEqual(merged['real3dPublication'], original['real3dPublication'])

    def test_hardlink_is_immutable_when_converter_atomically_replaces_source(self):
        path, _, binary = self.tile()
        source = path.with_suffix('.glb')
        target = self.root/'public/model/jongno-real/tile_1.glb'
        mode = publisher.deliver_file(source, target, binary, hashlib.sha256(binary).hexdigest())
        self.assertEqual(mode, 'hardlinked')
        self.assertTrue(os.path.samefile(source, target))
        replacement = source.with_suffix('.replacement')
        replacement.write_bytes(b'regenerated converter output')
        replacement.replace(source)
        self.assertEqual(target.read_bytes(), binary)
        self.assertFalse(os.path.samefile(source, target))

    def test_copy_fallback_requires_disk_headroom(self):
        path, _, binary = self.tile()
        target = self.root/'public/model/jongno-real/tile_1.glb'
        with patch.object(publisher.os, 'link', side_effect=OSError(errno.EOPNOTSUPP, 'Unsupported')):
            with patch.object(publisher.shutil, 'disk_usage', return_value=SimpleNamespace(free=0)):
                with self.assertRaisesRegex(RuntimeError, 'Insufficient free space'):
                    publisher.deliver_file(path.with_suffix('.glb'), target, binary, hashlib.sha256(binary).hexdigest())
        self.assertFalse(target.exists())
        self.assertFalse(list(target.parent.glob('*.publishing')))

    def test_mismatched_glb_coordinate_or_feature_revision_is_rejected(self):
        for coordinate, feature in [(2, 2), (3, 1)]:
            with self.subTest(coordinate=coordinate, feature=feature):
                path, metadata, _ = self.tile(glb_coordinate=coordinate, glb_feature=feature)
                with self.assertRaisesRegex(ValueError, 'versions differ'):
                    publisher.verified_tile(self.root, path, metadata)

    def test_authenticated_source_url_is_rejected_without_echo(self):
        path, metadata, _ = self.tile()
        metadata['source_url'] = SOURCE+'?key=SYNTHETIC-KEY-DO-NOT-ECHO'
        with self.assertRaises(ValueError) as failure:
            publisher.verified_tile(self.root, path, metadata)
        self.assertNotIn('SYNTHETIC-KEY-DO-NOT-ECHO', str(failure.exception))
        self.assertIn('authenticated source URL', str(failure.exception))


if __name__ == '__main__':
    unittest.main()
