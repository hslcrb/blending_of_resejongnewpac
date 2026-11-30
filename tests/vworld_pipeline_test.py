"""Offline VWorld integrity checks. No real API key, .env access or requests."""
from collections import Counter
import copy
import json
import math
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from shapely.geometry import Polygon, MultiPolygon, GeometryCollection, LineString, Point
import requests
import collect_vworld_jongno as collect
import prepare_vworld_meshes as prepare
import import_vworld_jongno as importer
import vworld_client


class MeshIntegrity(unittest.TestCase):
    def setUp(self):
        self.polygon = Polygon([(197897,552531),(197907,552531),(197907,552541),(197897,552541)],
                               [[(197899,552533),(197899,552535),(197901,552535),(197901,552533)]])

    def test_courtyard_roof_area_and_open_hole(self):
        mesh = prepare.mesh_part(self.polygon, height=12)
        roof = [face for face in mesh['faces'] if all(mesh['vertices'][i][2] == 12 for i in face)]
        triangles = [Polygon([mesh['vertices'][i][:2] for i in face]) for face in roof]
        self.assertAlmostEqual(sum(t.area for t in triangles), 96.)
        self.assertTrue(all(not t.contains(Point(3,-3)) for t in triangles))
        self.assertEqual(len(roof), 8)

    def test_extruded_courtyard_mesh_is_closed_with_opposing_edges(self):
        mesh = prepare.mesh_part(self.polygon, base=2, height=12)
        undirected, directed = Counter(), Counter()
        for face in mesh['faces']:
            for a,b in zip(face, face[1:]+face[:1]):
                undirected[tuple(sorted((a,b)))] += 1
                directed[(a,b)] += 1
        self.assertTrue(undirected)
        self.assertEqual(set(undirected.values()), {2})
        self.assertTrue(all(directed[(b,a)] == count for (a,b),count in directed.items()))
        self.assertEqual(importer._preflight({'layers':[{'name':'test','features':[{'parts':[mesh]}]}]})['faces'], len(mesh['faces']))

    def test_nested_multipolygon_only_returns_polygon_parts(self):
        a = Polygon([(0,0),(1,0),(0,1)])
        b = Polygon([(3,0),(4,0),(3,1)])
        value = GeometryCollection([MultiPolygon([a,b]), LineString([(0,0),(4,0)]), Point(0,0)])
        parts = list(prepare.polygons(value))
        self.assertEqual(len(parts), 2)
        self.assertAlmostEqual(sum(p.area for p in parts), 1.)

    def test_height_provenance_and_nonfinite_fallback(self):
        cases = [({'height':'17.2','grnd_flr':'4'}, (17.2,'reported_height')),
                 ({'height':None,'grnd_flr':'4'}, (12.8,'estimated_floor_height_3.2m')),
                 ({'height':'NaN','grnd_flr':'Infinity'}, (6.4,'unknown_height_placeholder_6.4m')),
                 ({'height':-1,'grnd_flr':'bad'}, (6.4,'unknown_height_placeholder_6.4m'))]
        for properties, expected in cases:
            with self.subTest(properties=properties):
                self.assertEqual(prepare.building_height(properties), expected)

    def test_import_preflight_rejects_invalid_geometry(self):
        part = {'vertices':[[0,0,0],[1,0,0],[0,1,0]],'faces':[[0,1,2]]}
        for mutation in ('nan', 'outside', 'repeated', 'zero_area'):
            bad = copy.deepcopy(part)
            if mutation == 'nan': bad['vertices'][0][0] = float('nan')
            if mutation == 'outside': bad['faces'][0][2] = 3
            if mutation == 'repeated': bad['faces'][0][2] = 1
            if mutation == 'zero_area': bad['vertices'][2] = [2,0,0]
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                importer._preflight({'layers':[{'name':'test','features':[{'parts':[bad]}]}]})

    def test_tiny_valid_gis_sliver_is_not_treated_as_zero_area(self):
        part = {'vertices':[[4000,4000,0],[4000.000001,4000,0],[4000,4000.000001,0]],
                'faces':[[0,1,2]]}
        result = importer._preflight({'layers':[{'name':'test','features':[{'parts':[part]}]}]})
        self.assertEqual(result['faces'], 1)

    def test_large_surface_drape_samples_plane_and_limits_horizontal_edges(self):
        polygon = Polygon([(197897,552531),(198297,552531),(198297,552781),(197897,552781)],
                          [[(197947,552581),(197947,552621),(197987,552621),(197987,552581)]])
        elevation = lambda e,n: .1*(e-197897)+.03*(n-552531)
        mesh = prepare.mesh_part(polygon,base=-.25,elevation=elevation,max_edge=100)
        self.assertGreater(len(mesh['vertices']), 8)
        total_area = 0
        for face in mesh['faces']:
            points = [mesh['vertices'][i] for i in face]
            triangle = Polygon([v[:2] for v in points])
            total_area += triangle.area
            self.assertFalse(triangle.contains(Point(70,-70)))
            for a,b in zip(points,points[1:]+points[:1]):
                self.assertLessEqual(math.dist(a[:2],b[:2]),100+1e-8)
        self.assertAlmostEqual(total_area, polygon.area)
        for x,y,z in mesh['vertices']:
            self.assertAlmostEqual(z, -.25+elevation(197897-y,552531+x))
        importer._preflight({'layers':[{'name':'drape','features':[{'parts':[mesh]}]}]})

    def test_invalid_drape_spacing_fails_before_subdivision(self):
        for spacing in (0,-1,float('nan'),float('inf')):
            with self.subTest(spacing=spacing), self.assertRaises(ValueError):
                prepare.mesh_part(self.polygon,elevation=lambda e,n:0,max_edge=spacing)


def page(ids, total=3, current=1, pages=2):
    return {'features':[{'id':i} for i in ids], 'total':total, 'page':current, 'pages':pages}


class PaginationIntegrity(unittest.TestCase):
    def run_pages(self, values):
        client = Mock()
        client.request.side_effect = values
        return collect.collect_pages(client, 'TEST_LAYER', geom_filter='BOX(0,0,1,1)')

    def test_complete_pages_have_exact_unique_count(self):
        features, stats = self.run_pages([page(['a','b']), page(['c'],current=2)])
        self.assertEqual([f['id'] for f in features], ['a','b','c'])
        self.assertEqual(stats, {'expected':3,'received':3,'pages':2,'complete':True})

    def test_empty_not_found_is_complete(self):
        features, stats = self.run_pages([page([],total=0,pages=0)])
        self.assertEqual(features, [])
        self.assertTrue(stats['complete'])

    def test_duplicates_are_rejected_within_and_between_pages(self):
        for values in ([page(['a','a'])], [page(['a','b']),page(['a'],current=2)]):
            with self.subTest(values=values), self.assertRaises(RuntimeError):
                self.run_pages(values)

    def test_missing_rows_cannot_claim_complete(self):
        with self.assertRaises(RuntimeError):
            self.run_pages([page(['a']),page(['b'],current=2)])

    def test_first_page_number_must_match_request(self):
        with self.assertRaises(RuntimeError):
            self.run_pages([page(['a'],total=1,current=2,pages=1)])

    def test_page_count_change_is_rejected(self):
        with self.assertRaises(RuntimeError):
            self.run_pages([page(['a','b']),page(['c'],current=2,pages=3)])


class ClientSecretSafety(unittest.TestCase):
    SYNTHETIC_SECRET = 'unit-test-secret-not-a-real-key'

    def client(self, payload=None):
        # Bypass __init__: even config() is never called, so no .env is read.
        client = vworld_client.Client.__new__(vworld_client.Client)
        client.key, client.domain, client.calls = self.SYNTHETIC_SECRET, 'https://example.test', 0
        client.session = Mock()
        response = Mock()
        response.json.return_value = payload
        client.session.get.return_value = response
        return client

    def response(self):
        return {'response':{'status':'OK', 'request':{'key':self.SYNTHETIC_SECRET},
                            'result':{'featureCollection':{'features':[{'id':'feature','properties':{'echo':self.SYNTHETIC_SECRET}}]}},
                            'record':{'total':'1'},'page':{'total':'1','current':'1'}}}

    def test_wrappers_are_discarded_and_feature_echo_is_redacted(self):
        result = self.client(self.response()).request(data='TEST_LAYER')
        self.assertNotIn(self.SYNTHETIC_SECRET, json.dumps(result))
        self.assertEqual(result['features'][0]['properties']['echo'], '[REDACTED]')

    @patch.object(vworld_client.time, 'sleep')
    def test_transport_error_hides_url_and_credentials(self, sleep):
        client = self.client()
        client.session.get.side_effect = requests.RequestException('https://example.test/?key='+self.SYNTHETIC_SECRET)
        with self.assertRaises(RuntimeError) as caught:
            client.request(data='TEST_LAYER')
        self.assertNotIn(self.SYNTHETIC_SECRET, str(caught.exception))
        self.assertNotIn('https://', str(caught.exception))
        self.assertEqual(client.calls, 3)

    def test_error_code_cannot_echo_secret(self):
        payload = {'response':{'status':'ERROR','error':{'code':self.SYNTHETIC_SECRET,'text':self.SYNTHETIC_SECRET}}}
        with self.assertRaises(RuntimeError) as caught:
            self.client(payload).request(data='TEST_LAYER')
        self.assertNotIn(self.SYNTHETIC_SECRET, str(caught.exception))

    def test_malformed_count_cannot_escape_as_raw_value_error(self):
        payload = self.response()
        payload['response']['record']['total'] = self.SYNTHETIC_SECRET
        with self.assertRaises(RuntimeError) as caught:
            self.client(payload).request(data='TEST_LAYER')
        self.assertNotIn(self.SYNTHETIC_SECRET, str(caught.exception))


if __name__ == '__main__':
    unittest.main()
