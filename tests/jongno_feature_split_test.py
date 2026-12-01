import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from jongno_feature_split import classify_feature, partition_faces


class FeatureSplitTest(unittest.TestCase):
    def test_uniform_mixed_and_repeated_feature_are_kept(self):
        self.assertEqual(partition_faces([[2, 2, 2], [9, 9, 9], [2, 2, 2], [2, 2, 9]]),
                         {2: [0, 2], 9: [1], None: [3]})

    def test_invalid_features_are_not_coerced(self):
        for row in ([0, 0], [0, False, 0], [1, 2, 1.5], [-1, 0, 0], [65536] * 3):
            with self.subTest(row=row), self.assertRaises(ValueError):
                classify_feature(row)


if __name__ == '__main__':
    unittest.main()
