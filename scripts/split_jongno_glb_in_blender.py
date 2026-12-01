"""Import one verified vector tile as separately editable building-feature meshes."""
import argparse
import json
import math
import sys
from pathlib import Path

import bpy
sys.path.insert(0, str(Path(__file__).resolve().parent))
from jongno_feature_split import classify_feature


def transform_id(value):
    if not math.isfinite(value) or round(value) != value or not 0 <= value <= 65535:
        raise ValueError("Invalid VWorld feature ID in source mesh")
    return int(value)


def split_tile(infile, output):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(infile))
    inputs = list(bpy.data.objects)
    meshes = sorted((x for x in inputs if x.type == 'MESH'), key=lambda x: x.name)
    groups = {}
    original = 0

    for obj in meshes:
        data = obj.data
        batch = data.attributes.get('_BATCHID')
        color = data.color_attributes.get('Color')
        if not batch or batch.domain != 'POINT' or len(batch.data) != len(data.vertices):
            raise ValueError(f'{obj.name}: use a v2 vector GLB with _BATCHID')
        if not color or color.domain not in {'CORNER', 'POINT'}:
            raise ValueError(f'{obj.name}: missing editable vertex colours')
        data.calc_loop_triangles()
        original += len(data.loop_triangles)
        matrix = obj.matrix_world.copy()
        linear = matrix.to_3x3()
        if abs(linear.determinant()) < 1e-12:
            raise ValueError(f'{obj.name}: singular transform')
        normal_matrix = linear.inverted().transposed()
        mirrored = linear.determinant() < 0

        for face in data.polygons:
            loops = list(face.loop_indices)
            if mirrored:
                loops.reverse()
            vertices = [data.loops[index].vertex_index for index in loops]
            ids = [transform_id(batch.data[i].value) for i in vertices]
            key = classify_feature(ids)
            group = groups.setdefault(key, {'source_vertices': {}, 'positions': [], 'ids': [], 'faces': [],
                                             'colors': [], 'normals': [], 'smooth': [], 'materials': [], 'slots': []})
            indices = []
            for v, loop, feature in zip(vertices, loops, ids):
                address = (obj.name, v)
                index = group['source_vertices'].get(address)
                if index is None:
                    index = len(group['positions'])
                    group['source_vertices'][address] = index
                    point = tuple(matrix @ data.vertices[v].co)
                    if not all(math.isfinite(x) for x in point):
                        raise ValueError('Non-finite glTF world coordinate')
                    group['positions'].append(point)
                    group['ids'].append(feature)
                indices.append(index)
                group['colors'].append(tuple(color.data[loop if color.domain == 'CORNER' else v].color))
                n = (normal_matrix @ data.corner_normals[loop].vector).normalized()
                if not all(math.isfinite(value) for value in n):
                    raise ValueError('Non-finite glTF corner normal')
                group['normals'].append(tuple(n))

            material = data.materials[face.material_index] if face.material_index < len(data.materials) else None
            if material is None:
                raise ValueError(f'{obj.name}: missing baked mesh material')
            if material.use_nodes and any(node.type == 'TEX_IMAGE' for node in material.node_tree.nodes):
                raise ValueError('Source material contains a photo; use a verified vector tile')
            if material not in group['materials']:
                group['materials'].append(material)
            group['faces'].append(tuple(indices))
            group['smooth'].append(face.use_smooth)
            group['slots'].append(group['materials'].index(material))

    if not groups:
        raise ValueError('No features in the input tile')
    scene = bpy.context.scene
    collection = bpy.data.collections.new('Jongno vector · ' + infile.stem)
    scene.collection.children.link(collection)
    result = []
    for key, group in sorted(groups.items(), key=lambda x: (-1 if x[0] is None else x[0])):
        label = 'Mixed ID faces' if key is None else f'VWorld feature {key:04d}'
        geo = bpy.data.meshes.new(label)
        points = group['positions']
        pivot = tuple((min(p[i] for p in points) + max(p[i] for p in points)) / 2 for i in range(3))
        local = [tuple(point[i] - pivot[i] for i in range(3)) for point in points]
        geo.from_pydata(local, [], group['faces'])
        geo.update()
        if geo.validate(verbose=False):
            raise ValueError('Feature mesh required Blender correction; not saved')
        for material in group['materials']:
            geo.materials.append(material)
        for face, slot, smooth in zip(geo.polygons, group['slots'], group['smooth']):
            face.material_index = slot
            face.use_smooth = smooth
        geo.normals_split_custom_set(group['normals'])
        attr = geo.attributes.new('_BATCHID', 'FLOAT', 'POINT')
        attr.data.foreach_set('value', group['ids'])
        colors = geo.color_attributes.new(name='Color', type='FLOAT_COLOR', domain='CORNER')
        colors.data.foreach_set('color', [value for rgba in group['colors'] for value in rgba])
        obj = bpy.data.objects.new(label, geo)
        obj.location = pivot
        obj['vworld_tile'] = infile.stem
        obj['feature_id'] = -1 if key is None else key
        collection.objects.link(obj)
        geo.calc_loop_triangles()
        result.append({'featureId': key, 'triangles': len(geo.loop_triangles), 'vertices': len(geo.vertices)})

    output_triangles = sum(row['triangles'] for row in result)
    if output_triangles != original:
        raise RuntimeError(f'Original {original} faces differ from output {output_triangles}')
    for obj in inputs:
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.orphans_purge(do_local_ids=True, do_linked_ids=False, do_recursive=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(output), compress=True)
    return {'sourceTile': infile.name, 'inputTriangles': original, 'outputTriangles': output_triangles,
            'featureObjectCount': sum(row['featureId'] is not None for row in result),
            'mixedObject': None in groups, 'objects': result}


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('input', type=Path)
    p.add_argument('output', type=Path)
    args = p.parse_args(sys.argv[sys.argv.index('--')+1:])
    infile, output = args.input.resolve(), args.output.resolve()
    receipt = output.with_suffix('.json')
    if infile.suffix.lower() != '.glb' or not infile.is_file() or output.suffix.lower() != '.blend':
        p.error('Expected a local .glb input and a new .blend output')
    if output.exists() or receipt.exists():
        p.error('Choose a new output filename')
    output.parent.mkdir(parents=True, exist_ok=True)
    review = split_tile(infile, output)
    receipt.write_text(json.dumps(review, indent=2)+'\n')
    print(json.dumps({k: v for k, v in review.items() if k != 'objects'}))
