"""Offline checks for model-foot registration and streamed-model fallbacks."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
from shapely.geometry import box, mapping
from shapely.strtree import STRtree

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from refine_jongno_ground import (ActualFeature, GroundSampler, ORIGIN_E, ORIGIN_N,
    SOURCE_HEIGHT_ORIGIN, coverage_match, feature_elevation_offset, plaza_weight, refine_mesh_data)


class FlatTerrain:
    origin_absolute_height = SOURCE_HEIGHT_ORIGIN
    def heights(self, eastings, northings):
        eastings, northings = np.broadcast_arrays(eastings, northings)
        return np.full(eastings.shape, 100.)


def source_feature(easting=198500., northing=553500., foot=60., *, excluded=False):
    return {'batch_id': 0, 'excluded': excluded,
        'bounds_5186_height': [easting - 4, northing - 4, foot, easting + 4, northing + 4, foot + 20],
        'footprint_5186': mapping(box(easting - 4, northing - 4, easting + 4, northing + 4))}


class GroundTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.directory = self.root / '.vworld-cache' / '3d-local'
        self.directory.mkdir(parents=True)

    def write(self, name, features, source='https://example.invalid/building/tile.b3dm'):
        (self.directory / name).write_text(json.dumps({'source_url': source, 'batch_features': features}), encoding='utf-8')

    def sampler(self):
        return GroundSampler(self.root, terrain=FlatTerrain())

    def test_exact_control_and_distance_fade(self):
        self.write('one.json', [source_feature()])
        sampler = self.sampler()
        base = 60 - SOURCE_HEIGHT_ORIGIN
        self.assertAlmostEqual(sampler.height(198500, 553500), base)
        self.assertAlmostEqual(sampler.height(198530, 553500), base)
        self.assertAlmostEqual(sampler.height(198680, 553500), 100)
        self.assertAlmostEqual(sampler.height(198605, 553500), (base + 100) / 2)
        np.testing.assert_allclose(sampler.heights([198500, 198680], [553500, 553500]), [base, 100])

    def test_idw_equal_distances_and_exact_points(self):
        self.write('one.json', [source_feature(198490, 553500, 50)])
        self.write('two.json', [source_feature(198510, 553500, 70)])
        sampler = self.sampler()
        self.assertAlmostEqual(sampler.height(198500, 553500), 60 - SOURCE_HEIGHT_ORIGIN)
        self.assertAlmostEqual(sampler.height(198490, 553500), 50 - SOURCE_HEIGHT_ORIGIN)

    def test_exact_control_does_not_require_a_dem_lookup(self):
        self.write('one.json', [source_feature()])
        sampler = self.sampler()
        class MissingDem:
            def heights(self, eastings, northings):
                raise ValueError('outside DEM coverage')
        sampler.terrain = MissingDem()
        self.assertAlmostEqual(sampler.height(198500, 553500), 60 - SOURCE_HEIGHT_ORIGIN)
        with self.assertRaisesRegex(ValueError, 'outside DEM coverage'):
            sampler.height(198680, 553500)

    def test_plaza_flattening_and_actual_feature_offset(self):
        self.write('plaza.json', [source_feature(ORIGIN_E, ORIGIN_N, 60)])
        sampler = self.sampler()
        self.assertAlmostEqual(float(sampler.raw_heights(ORIGIN_E, ORIGIN_N)), 60 - SOURCE_HEIGHT_ORIGIN)
        self.assertEqual(sampler.height(ORIGIN_E, ORIGIN_N), 0)
        northings = ORIGIN_N + np.asarray([0, 315, 390])
        np.testing.assert_allclose(plaza_weight(ORIGIN_E, northings), [0, .5, 1])
        np.testing.assert_allclose(feature_elevation_offset(ORIGIN_E, northings, 10), [-10, -5, 0])

    def test_invalid_excluded_and_bridge_features_are_not_ground_controls(self):
        self.write('good.json', [source_feature()])
        self.write('excluded.json', [source_feature(excluded=True)])
        self.write('bridge.json', [source_feature()], source='https://example.invalid/Jongno-gu-bridge/a.b3dm')
        bad = source_feature(); bad['bounds_5186_height'][2] = -9999
        self.write('bad.json', [bad])
        sampler = self.sampler()
        self.assertEqual(len(sampler.features), 1)
        self.assertEqual(sampler.metadata_report['bridge_features_omitted'], 1)
        self.assertEqual(sampler.metadata_report['excluded_features'], 1)
        self.assertEqual(sampler.metadata_report['invalid_features'], 1)

    def test_coincident_controls_use_lowest_foot_and_metadata_changes_stop_run(self):
        self.write('one.json', [source_feature(foot=50)])
        self.write('two.json', [source_feature(foot=70)])
        sampler = self.sampler()
        self.assertEqual(sampler.metadata_report['coincident_controls_merged'], 1)
        self.assertAlmostEqual(sampler.height(198500, 553500), 50 - SOURCE_HEIGHT_ORIGIN)
        self.write('later.json', [source_feature(198900, 553800, 90)])
        with self.assertRaisesRegex(RuntimeError, 'changed during refinement'):
            sampler.assert_metadata_unchanged()

    def test_converter_control_files_are_not_counted_or_read_as_tiles(self):
        self.write('one.json', [source_feature()])
        for name in ('complete.json', 'progress.json', 'MANIFEST.json'):
            (self.directory / name).write_text('incomplete status write', encoding='utf-8')
        sampler = self.sampler()
        self.assertEqual(sampler.metadata_report['metadata_files'], 1)
        self.assertEqual([item[0] for item in sampler.signature], ['one.json'])
        (self.directory / 'progress.json').write_text('{"done": 2}', encoding='utf-8')
        sampler.assert_metadata_unchanged()
        (self.directory / 'one.json').write_text('{"truncated":', encoding='utf-8')
        with self.assertRaisesRegex(RuntimeError, 'changed during refinement'):
            sampler.assert_metadata_unchanged()

    def test_union_coverage_does_not_double_count_or_remove_centroid_only_model(self):
        coarse = box(0, 0, 10, 10)
        def actual(name, footprint):
            return ActualFeature(name, footprint, footprint.centroid.x, footprint.centroid.y, 0, name + '.json')
        tiny = [actual('tiny', box(4, 4, 5, 5))]
        result = coverage_match(coarse, tiny, STRtree([f.footprint for f in tiny]))
        self.assertFalse(result['covered']); self.assertTrue(result['centroid_only'])
        duplicated = [actual('a', box(0, 0, 2, 10)), actual('b', box(0, 0, 2, 10))]
        result = coverage_match(coarse, duplicated, STRtree([f.footprint for f in duplicated]))
        self.assertAlmostEqual(result['ratio'], .2); self.assertFalse(result['covered'])
        combined = [actual('a', box(0, 0, 1.5, 10)), actual('b', box(8.5, 0, 10, 10))]
        result = coverage_match(coarse, combined, STRtree([f.footprint for f in combined]))
        self.assertAlmostEqual(result['ratio'], .3); self.assertTrue(result['covered'])
        self.assertEqual(result['actual_tiles'], ['a', 'b'])

    def test_refinement_preserves_faces_heights_and_reference_with_hidden_fallback(self):
        self.write('actual-tile.json', [source_feature()])
        sampler = self.sampler()
        def mesh_feature(identifier, easting):
            points = [[553500 - ORIGIN_N, ORIGIN_E - easting, 10],
                      [553501 - ORIGIN_N, ORIGIN_E - easting, 10],
                      [553500 - ORIGIN_N, ORIGIN_E - easting - 1, 22]]
            return {'id': identifier, 'properties': {'height_m': 12},
                    'parts': [{'vertices': points, 'faces': [[0, 1, 2]]}]}
        reference = mesh_feature('sejong-ref', ORIGIN_E)
        data = {'layers': [
            {'name': 'buildings', 'kind': 'building', 'features': [mesh_feature('covered', 198500), mesh_feature('uncovered', 198900)]},
            {'name': 'roads', 'kind': 'road', 'features': [mesh_feature('road', 198500)]},
            {'name': 'existing_sejong_source_reference', 'kind': 'building_reference', 'hidden': True, 'features': [reference]},
        ]}
        original_reference = copy.deepcopy(reference)
        original_faces = copy.deepcopy(data['layers'][1]['features'][0]['parts'][0]['faces'])
        sources = {name: {'geometry': mapping(box(easting - 5, 553495, easting + 5, 553505))}
                   for name, easting in [('covered', 198500), ('uncovered', 198900)]}
        report = refine_mesh_data(data, sources, box(198000, 553000, 199500, 554000), sampler)
        self.assertEqual([f['id'] for f in data['layers'][0]['features']], ['uncovered'])
        fallback = data['layers'][-1]
        self.assertEqual(fallback['name'], 'covered_buildings_fallback')
        self.assertTrue(fallback['hidden'])
        self.assertEqual(fallback['features'][0]['properties']['actual_tiles'], ['actual-tile'])
        for layer in [data['layers'][0], fallback]:
            z = [v[2] for v in layer['features'][0]['parts'][0]['vertices']]
            self.assertAlmostEqual(max(z) - min(z), 12)
        self.assertEqual(reference, original_reference)
        self.assertEqual(data['layers'][1]['features'][0]['parts'][0]['faces'], original_faces)
        self.assertAlmostEqual(data['layers'][1]['features'][0]['parts'][0]['vertices'][0][2], 60 - SOURCE_HEIGHT_ORIGIN + .04)
        self.assertEqual(report['preserved_coarse_fallback_count'], 1)
        self.assertEqual(report['preserved_reference_ids'], ['sejong-ref'])


if __name__ == '__main__':
    unittest.main()
