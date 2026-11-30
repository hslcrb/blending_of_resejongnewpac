"""Regressions for features split across materials in VWorld B3DM tiles."""
import sys
from pathlib import Path
import unittest

import numpy as np
from shapely.geometry import box, shape

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from vworld_3d_tiles import aggregate_batch_features


def rectangle(x0, y0, x1, y1, height=10, batch_id=0):
    return {'local': np.array([[x0, y0, height], [x1, y0, height],
                               [x1, y1, height], [x0, y1, height]], dtype=float),
            'faces': np.array([[0, 1, 2], [0, 2, 3]], dtype='uint32'),
            'batch_ids': np.full(4, batch_id, dtype='uint8')}


class CompleteFeatureTests(unittest.TestCase):
    def summarize(self, records, protected=box(90, 90, 100, 100)):
        return aggregate_batch_features(records, {'TD_ID': ['building-a']},
                                        box(-100, -100, 200, 200), protected)

    def test_material_parts_union_bounds_and_minimum_height(self):
        records = [rectangle(0, 0, 10, 10, 12), rectangle(40, 0, 50, 10, 5)]
        features, excluded = self.summarize(records)
        feature = features['0']
        self.assertEqual(feature['bounds_5186_height'], [0, 0, 5, 50, 10, 12])
        self.assertEqual(feature['source_primitive_count'], 2)
        self.assertEqual(feature['source_triangles'], 4)
        self.assertAlmostEqual(shape(feature['footprint_5186']).area, 200)
        self.assertEqual(excluded, set())

    def test_protected_first_material_excludes_entire_feature(self):
        records = [rectangle(0, 0, 10, 10), rectangle(40, 0, 50, 10)]
        features, excluded = self.summarize(records, box(1, 1, 9, 9))
        self.assertEqual(excluded, {0})
        self.assertTrue(features['0']['excluded'])
        self.assertEqual(features['0']['exclusion_reason'], 'protected_sejong')
        self.assertEqual(features['0']['source_primitive_count'], 2)

    def test_triangle_union_preserves_empty_courtyard(self):
        records = [rectangle(0, 0, 10, 2), rectangle(0, 8, 10, 10),
                   rectangle(0, 2, 2, 8), rectangle(8, 2, 10, 8)]
        features, excluded = self.summarize(records, box(3, 3, 7, 7))
        footprint = shape(features['0']['footprint_5186'])
        self.assertAlmostEqual(footprint.area, 64)
        self.assertEqual(footprint.intersection(box(3, 3, 7, 7)).area, 0)
        self.assertEqual(excluded, set())

    def test_unused_accessor_vertices_do_not_change_bounds(self):
        record = rectangle(0, 0, 10, 10, 7)
        record['local'] = np.vstack((record['local'], [1000, 1000, -99]))
        record['batch_ids'] = np.append(record['batch_ids'], 0)
        features, _ = self.summarize([record])
        self.assertEqual(features['0']['bounds_5186_height'], [0, 0, 7, 10, 10, 7])

    def test_triangle_cannot_mix_feature_ids(self):
        record = rectangle(0, 0, 10, 10)
        record['batch_ids'][0] = 1
        with self.assertRaisesRegex(ValueError, 'multiple batch features'):
            self.summarize([record])


if __name__ == '__main__':
    unittest.main()
