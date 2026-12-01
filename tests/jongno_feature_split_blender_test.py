"""Reopen a source GLB and its split blend and compare geometry and shading."""
import math
import sys
from collections import defaultdict
from pathlib import Path

import bpy
from mathutils import Vector

source, split = (Path(x) for x in sys.argv[sys.argv.index('--') + 1:])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(source))
expected = defaultdict(list)
for obj in sorted((o for o in bpy.data.objects if o.type == 'MESH'), key=lambda o: o.name):
    geo = obj.data
    transform = obj.matrix_world
    normal_transform = transform.to_3x3().inverted().transposed()
    attr = geo.attributes['_BATCHID']
    for face in geo.polygons:
        loops = list(face.loop_indices)
        if transform.to_3x3().determinant() < 0:
            loops.reverse()
        ids = [round(attr.data[geo.loops[i].vertex_index].value) for i in loops]
        key = ids[0] if len(set(ids)) == 1 else -1
        expected[key].append((face.use_smooth,
            [tuple(transform @ geo.vertices[geo.loops[i].vertex_index].co) for i in loops],
            [tuple((normal_transform @ geo.corner_normals[i].vector).normalized()) for i in loops]))
bpy.ops.wm.open_mainfile(filepath=str(split))
objects = {o['feature_id']: o for o in bpy.data.objects if o.type == 'MESH'}
assert objects.keys() == expected.keys(), 'Feature object set differs'
total = smooth = 0
for key, obj in objects.items():
    data = obj.data
    assert data.has_custom_normals, f'Feature {key}: custom normals missing'
    original = expected[key]
    assert len(data.polygons) == len(original), 'Polygon partition changed'
    corners = [obj.matrix_world @ vertex.co for vertex in data.vertices]
    center = Vector([(min(p[i] for p in corners) + max(p[i] for p in corners)) / 2 for i in range(3)])
    assert (center - obj.location).length < .002, 'Feature pivot is not centered'
    for face, (was_smooth, points, normals) in zip(data.polygons, original):
        assert face.use_smooth == was_smooth, f'Smooth face flag changed for {key}'
        for loop, point, normal in zip(face.loop_indices, points, normals):
            v = corners[data.loops[loop].vertex_index]
            assert math.dist(v, point) < .001, 'World vertex changed'
            if was_smooth:
                original_normal=Vector(normal)
                actual_normal=data.corner_normals[loop].vector
                if original_normal.length <= 1e-8:
                    assert actual_normal.length <= 1e-8, 'Degenerate corner acquired a normal'
                else:
                    assert actual_normal.dot(original_normal) > .995, 'Custom corner normal changed'
        total += 1
        smooth += face.use_smooth
print(f'{len(objects)} editable objects; {total} polygons; {smooth} smooth faces; world coordinates and pivots verified')
