"""Offline road geometry regressions, with synthetic projected inputs only."""
from collections import Counter
import json
import math
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from shapely.geometry import LineString, Point, Polygon, box, mapping

import import_vworld_jongno as importer
import prepare_vworld_meshes as prepare


class RoadMesh(unittest.TestCase):
    def test_conforming_drape_preserves_hole_outline_and_winding(self):
        e, n = 197897, 552531
        poly = Polygon([(e,n),(e+143,n),(e+130,n+118),(e+45,n+52),(e,n+101)],
                       [[(e+20,n+10),(e+20,n+36),(e+38,n+36),(e+38,n+10)]])
        def elevation(x, y):
            return ((x-e)**2 + .25*(y-n)**2) / 500
        mesh = prepare.mesh_part(poly, .04, elevation=elevation, max_edge=16, road_surface=True)
        vertices = mesh['vertices']
        edges, directed = Counter(), Counter()
        boundaries = Polygon([(y-n,e-x) for x,y in poly.exterior.coords],
                             [[(y-n,e-x) for x,y in ring.coords] for ring in poly.interiors]).boundary
        area = 0
        for face in mesh['faces']:
            triangle = Polygon([vertices[i][:2] for i in face])
            self.assertTrue(triangle.exterior.is_ccw)
            self.assertFalse(triangle.covers(Point(23,-29)))
            area += triangle.area
            for a,b in zip(face, face[1:] + face[:1]):
                self.assertLessEqual(math.dist(vertices[a][:2],vertices[b][:2]), 16)
                edges[tuple(sorted((a,b)))] += 1
                directed[(a,b)] += 1
        self.assertAlmostEqual(area, poly.area)
        for (a,b), count in edges.items():
            if count == 1:
                midpoint = Point((vertices[a][0]+vertices[b][0])/2,(vertices[a][1]+vertices[b][1])/2)
                self.assertLess(boundaries.distance(midpoint), 1e-9, 'unpaired interior edge')
            else:
                self.assertEqual(count, 2)
                self.assertEqual((directed[(a,b)],directed[(b,a)]), (1,1))
        for x,y,z in vertices:
            self.assertAlmostEqual(z, .04 + elevation(e-y,n+x))
        importer._preflight({'layers':[{'name':'road','features':[{'parts':[mesh]}]}]})

    def test_pipeline_preserves_width_provenance_even_without_terrain_cache(self):
        e, n = 197897, 552531
        bounds = box(e,n,e+200,n+80)
        features = []
        for i, props in enumerate([{'rvwd':'12.5','rdln':'2'}, {'rvwd':'NaN','rdln':'3'}, {'rdln':'999999'}]):
            line = LineString([(e-35,n+12+20*i),(e+150,n+12+20*i)])
            features.append({'id':str(i),'geometry':mapping(line),'properties':props})
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cache = root / '.vworld-cache'
            prepare.save(cache/'coverage.json', {})
            prepare.save(cache/'jongno-boundary.json', {'features':[{'geometry':mapping(bounds)}]})
            prepare.save(cache/'roads.json', {'features':features})
            with patch.multiple(prepare, ROOT=root, CACHE=cache):
                report = prepare.run()
            result = json.loads((cache/'mesh-input.json').read_text())
        roads = next(layer['features'] for layer in result['layers'] if layer['kind']=='road')
        expected = [(12.5,'reported_width'),(9.6,'estimated_width_from_lane_count'),(3.5,'unknown_width_placeholder_3.5m')]
        for road, (width, basis) in zip(roads, expected, strict=True):
            self.assertEqual(road['properties']['basis'], basis)
            self.assertAlmostEqual(road['properties']['width_m'], width)
            self.assertEqual(road['properties']['max_horizontal_edge_m'], 16)
            lo, hi = min(v[0] for p in road['parts'] for v in p['vertices']), max(v[0] for p in road['parts'] for v in p['vertices'])
            self.assertAlmostEqual(hi-lo, width)
            for part in road['parts']:
                self.assertTrue(all(v[1] <= 0 and v[2] == .04 for v in part['vertices']))
                for face in part['faces']:
                    vs = [part['vertices'][i] for i in face]
                    self.assertTrue(all(math.dist(a[:2],b[:2]) <= 16 for a,b in zip(vs,vs[1:]+vs[:1])))
        self.assertEqual(report['layers'][0]['derivations'], {basis:1 for _,basis in expected})

if __name__ == '__main__':
    unittest.main()
