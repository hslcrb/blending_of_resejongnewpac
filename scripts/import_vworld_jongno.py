"""Import prepared local-metre VWorld meshes into the current Blender scene.

No API requests or credential access. Existing scene objects stay intact; callers
can override COLLECTION_NAME for a separately reviewable refinement collection.
"""
from __future__ import annotations
import json
import math
from datetime import datetime, timezone
from pathlib import Path

COLLECTION_NAME = 'VWorld_Jongno'
BATCH_FEATURES = 500
BATCH_VERTICES = 150000


def _preflight(data):
    if not isinstance(data, dict) or not isinstance(data.get('layers'), list):
        raise ValueError('Mesh input must contain a layers array')
    names = set()
    counts = dict(vertices=0, faces=0, features=0)
    for li, layer in enumerate(data['layers']):
        name = layer.get('name')
        if not isinstance(name, str) or not name.strip() or name in names:
            raise ValueError(f'Invalid or duplicate layer name at index {li}')
        names.add(name)
        if not isinstance(layer.get('features'), list):
            raise ValueError(f'Layer {li} has no feature array')
        color = layer.get('color', [.65, .67, .66, 1.])
        if len(color) != 4 or not all(isinstance(x, (int, float)) and math.isfinite(x) and 0 <= x <= 1 for x in color):
            raise ValueError(f'Layer {li} has invalid RGBA color')
        for fi, feature in enumerate(layer['features']):
            if not isinstance(feature.get('parts'), list):
                raise ValueError(f'Missing parts at layer {li}, feature {fi}')
            counts['features'] += 1
            for pi, part in enumerate(feature['parts']):
                label = f'layer {li}, feature {fi}, part {pi}'
                vv, ff = part.get('vertices'), part.get('faces')
                if not isinstance(vv, list) or not isinstance(ff, list):
                    raise ValueError(f'Missing vertices/faces at {label}')
                for v in vv:
                    if len(v) != 3 or not all(isinstance(x, (int, float)) and math.isfinite(x) for x in v):
                        raise ValueError(f'Invalid vertex at {label}')
                for face in ff:
                    if (not isinstance(face, list) or len(face) < 3 or len(set(face)) != len(face)
                            or any(type(i) is not int or i < 0 or i >= len(vv) for i in face)):
                        raise ValueError(f'Invalid face indices at {label}')
                    # Recenter before area computation: tiny valid GIS slivers
                    # must not be rejected by cancellation far from the origin.
                    origin = vv[face[0]]
                    nx = ny = nz = 0.
                    for j in range(1, len(face)-1):
                        a = [vv[face[j]][i]-origin[i] for i in range(3)]
                        b = [vv[face[j+1]][i]-origin[i] for i in range(3)]
                        nx += a[1]*b[2]-a[2]*b[1]
                        ny += a[2]*b[0]-a[0]*b[2]
                        nz += a[0]*b[1]-a[1]*b[0]
                    if nx == ny == nz == 0:
                        raise ValueError(f'Zero-area face at {label}')
                counts['vertices'] += len(vv)
                counts['faces'] += len(ff)
    if not counts['vertices'] or not counts['faces']:
        raise ValueError('Mesh input contains no geometry')
    return counts


def _feature_grid(feature):
    vertices = [v for part in feature['parts'] for v in part['vertices']]
    if not vertices:
        return (0, 0)
    return tuple(math.floor((min(v[i] for v in vertices)+max(v[i] for v in vertices))/200) for i in (0, 1))


def import_all(root, *, save=True, source_path=None, allow_current=False,
               report_name='vworld-jongno-mesh-report.json'):
    import bpy
    import bmesh
    from mathutils import Vector

    root = Path(root).resolve(strict=True)
    source = Path(source_path) if source_path is not None else root/'.vworld-cache/mesh-input.json'
    if not source.is_absolute():
        source = root/source
    output = root/'blender_work/20261130-vworld-jongno/sejong_jongno_vworld.blend'
    if Path(report_name).name != report_name:
        raise ValueError('Report name must be a filename')
    report_path = root/'docs'/report_name
    if bpy.data.collections.get(COLLECTION_NAME):
        raise RuntimeError('Target VWorld collection exists; refusing duplicate import')
    if save and output.exists() and not allow_current:
        raise FileExistsError('Jongno output exists; refusing overwrite without allow_current')
    if bpy.data.filepath and Path(bpy.data.filepath).resolve() == output.resolve() and not allow_current:
        raise RuntimeError('Open the original source scene or explicitly allow_current')
    data = json.loads(source.read_text(encoding='utf-8-sig'))
    expected = _preflight(data)
    previous_objects = {o.as_pointer() for o in bpy.data.objects}
    scene = bpy.context.scene
    previous_camera = scene.camera
    parent = bpy.data.collections.new(COLLECTION_NAME)
    scene.collection.children.link(parent)
    parent['source'] = 'VWorld API; see source coverage and geometry reports'
    parent['coordinate_mapping'] = 'X=N-552531; Y=197897-E; Z=up; EPSG:5186 metres'
    parent['scope_note'] = 'Returned and processed features only, not a complete inventory of real-world objects'
    created_objects, created_meshes, materials = [], [], []
    created_collections = [parent]
    report = {'created_utc': datetime.now(timezone.utc).isoformat(),
              'source_blend': Path(bpy.data.filepath).name if bpy.data.filepath else 'unsaved scene',
              'output_blend': output.relative_to(root).as_posix(),
              'input': source.relative_to(root).as_posix() if source.is_relative_to(root) else source.name,
              'collection': COLLECTION_NAME, 'coordinate_mapping': parent['coordinate_mapping'],
              'features': 0, 'vertices': 0, 'faces': 0, 'mesh_objects': 0,
              'float32_zero_faces_removed': 0, 'layers': [], 'geometry_invalid': 0,
              'geometry_checks': ['finite coordinates', 'valid unique face indices', 'nonzero source polygon area',
                                  'Blender mesh.validate reports no repair', 'zero-area float32 faces removed; vertices retained'],
              'limits': 'Checks do not establish survey accuracy, API completeness, manifold topology or absence of overlapping layers.'}
    bounds_min, bounds_max = [float('inf')]*3, [float('-inf')]*3
    saved = False
    try:
        for li, layer in enumerate(data['layers']):
            collection = bpy.data.collections.new(f"VW {li+1:02d} {layer['name']}")
            parent.children.link(collection)
            created_collections.append(collection)
            collection['layer_name'] = layer['name']
            kind = str(layer.get('kind', 'unspecified'))
            collection['kind'] = kind
            # Keep thematic surfaces editable but hidden to avoid z-fighting.
            hidden = bool(layer.get('hidden', kind in {'planning', 'nature', 'forest', 'parcel', 'building_fallback'}))
            collection.hide_viewport = collection.hide_render = hidden
            material = bpy.data.materials.new(f"VW {layer['name']} material")
            materials.append(material)
            material.use_nodes = True
            color = layer.get('color', [.65, .67, .66, 1.])
            material.diffuse_color = color
            shader = next(node for node in material.node_tree.nodes if node.type == 'BSDF_PRINCIPLED')
            shader.inputs['Base Color'].default_value = color
            shader.inputs['Roughness'].default_value = .8
            shader.inputs['Alpha'].default_value = color[3]
            entry = {'name': layer['name'], 'kind': kind, 'features': len(layer['features']),
                     'features_with_geometry': 0, 'vertices': 0, 'faces': 0, 'mesh_objects': 0,
                     'hidden_by_default': hidden, 'float32_zero_faces_removed': 0}
            batch_vertices, batch_faces, batch_ids, actual_tiles = [], [], [], set()

            def flush():
                if not batch_vertices or not batch_faces:
                    return
                index = entry['mesh_objects']+1
                name = f"VW {layer['name']} {index:04d}"
                mesh = bpy.data.meshes.new(name+' mesh')
                created_meshes.append(mesh)
                mesh.from_pydata(batch_vertices, [], batch_faces)
                if mesh.validate(verbose=False, clean_customdata=False):
                    raise ValueError(f'Blender invalid mesh data in layer {li}, batch {index}')
                mesh.update()
                # Float32 can collapse sub-millimetre slivers. Remove faces only;
                # preserve every input vertex and account for the face difference.
                zero_faces = [p.index for p in mesh.polygons if p.area <= 0]
                if zero_faces:
                    bm = bmesh.new()
                    try:
                        bm.from_mesh(mesh)
                        bm.faces.ensure_lookup_table()
                        bmesh.ops.delete(bm, geom=[bm.faces[i] for i in zero_faces], context='FACES_ONLY')
                        bm.to_mesh(mesh)
                    finally:
                        bm.free()
                    mesh.update()
                    entry['float32_zero_faces_removed'] += len(zero_faces)
                mesh.materials.append(material)
                obj = bpy.data.objects.new(name, mesh)
                created_objects.append(obj)
                collection.objects.link(obj)
                obj['source_feature_count'] = len(batch_ids)
                obj['source_feature_ids_json'] = json.dumps(batch_ids, ensure_ascii=False)
                obj['source_layer'] = layer['name']
                obj['geometry_basis'] = 'Prepared source geometry; consult geometry and height derivation reports'
                if actual_tiles:
                    obj['fallback_for_json'] = json.dumps(sorted(actual_tiles))
                entry['vertices'] += len(mesh.vertices)
                entry['faces'] += len(mesh.polygons)
                entry['mesh_objects'] += 1
                batch_vertices.clear(); batch_faces.clear(); batch_ids.clear(); actual_tiles.clear()

            grouped = kind == 'building_fallback' or layer['name'] == 'covered_buildings_fallback'
            ordered = sorted(layer['features'], key=_feature_grid) if grouped else layer['features']
            last_grid = None
            for fi, feature in enumerate(ordered):
                grid = _feature_grid(feature) if grouped else None
                count = sum(len(part['vertices']) for part in feature['parts'])
                if batch_ids and (len(batch_ids) >= BATCH_FEATURES or len(batch_vertices)+count > BATCH_VERTICES or (grouped and grid != last_grid)):
                    flush()
                last_grid = grid
                has_geometry = False
                for part in feature['parts']:
                    if not part['vertices'] or not part['faces']:
                        continue
                    offset = len(batch_vertices)
                    batch_vertices.extend(part['vertices'])
                    batch_faces.extend(tuple(i+offset for i in face) for face in part['faces'])
                    for point in part['vertices']:
                        for axis in range(3):
                            bounds_min[axis] = min(bounds_min[axis], point[axis])
                            bounds_max[axis] = max(bounds_max[axis], point[axis])
                    has_geometry = True
                if has_geometry:
                    batch_ids.append(str(feature.get('id', fi)))
                    entry['features_with_geometry'] += 1
                    for tile in feature.get('properties', {}).get('actual_tiles', []):
                        tile = str(tile)
                        actual_tiles.add(tile if tile.startswith('real-') else 'real-'+tile)
            flush()
            for key in ('features', 'vertices', 'faces', 'mesh_objects', 'float32_zero_faces_removed'):
                report[key] += entry[key]
            report['layers'].append(entry)
            collection['feature_count'] = entry['features']
            print(f"VWorld layer {li+1}/{len(data['layers'])}: {entry['features_with_geometry']} features, {entry['mesh_objects']} meshes")
        if report['vertices'] != expected['vertices'] or report['faces'] != expected['faces']-report['float32_zero_faces_removed']:
            raise ValueError('Input and imported geometry counts differ')
        report['bounds_min'], report['bounds_max'] = bounds_min, bounds_max
        report['existing_objects_preserved'] = previous_objects.issubset({o.as_pointer() for o in bpy.data.objects})
        center = Vector([(a+b)/2 for a, b in zip(bounds_min, bounds_max)])
        span = max(b-a for a, b in zip(bounds_min, bounds_max))
        camera_data = bpy.data.cameras.new('VWorld Jongno overview camera')
        camera = bpy.data.objects.new('VWorld Jongno overview', camera_data)
        created_objects.append(camera)
        parent.objects.link(camera)
        camera.location = center+Vector((-span*.95, -span*.5, span*.95))
        camera.rotation_euler = (center-camera.location).to_track_quat('-Z', 'Y').to_euler()
        camera_types = {item.identifier for item in camera_data.bl_rna.properties['type'].enum_items}
        if 'ORTHO' not in camera_types:
            raise RuntimeError('This Blender build does not expose an orthographic camera')
        camera_data.type = 'ORTHO'
        camera_data.ortho_scale = span*1.5
        camera_data.clip_end = max(30000, span*12)
        scene.camera = camera
        for screen in bpy.data.screens:
            for area in screen.areas:
                if area.type == 'VIEW_3D':
                    space = area.spaces.active
                    space.clip_end = camera_data.clip_end
                    if space.region_3d:
                        space.region_3d.view_location = center
                        space.region_3d.view_distance = max(250, span*1.4)
                        space.region_3d.view_rotation = camera.rotation_euler.to_quaternion()
        scene['vworld_jongno_features'] = report['features']
        scene['vworld_jongno_report'] = 'docs/'+report_name
        parent['feature_count'] = report['features']
        bpy.context.view_layer.update()
        if save:
            output.parent.mkdir(parents=True, exist_ok=True)
            bpy.ops.wm.save_as_mainfile(filepath=str(output), compress=True)
            saved = True
        report['saved'] = saved
        report_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = report_path.with_suffix('.json.tmp')
        temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        temporary.replace(report_path)
        print(json.dumps({k: report[k] for k in ('features', 'vertices', 'faces', 'mesh_objects', 'saved')}))
        return report
    except Exception:
        if not saved:
            scene.camera = previous_camera
            for obj in reversed(created_objects):
                bpy.data.objects.remove(obj, do_unlink=True)
            for mesh in created_meshes:
                if mesh.users == 0:
                    bpy.data.meshes.remove(mesh)
            for collection in reversed(created_collections):
                bpy.data.collections.remove(collection)
            for material in materials:
                if material.users == 0:
                    bpy.data.materials.remove(material)
        raise
