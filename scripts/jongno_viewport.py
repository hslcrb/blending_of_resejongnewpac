"""Keep every linked photo mesh, displaying nearby tiles within a RAM budget."""
import json
from pathlib import Path
import bpy


def install(root, budget=64):
    root = Path(root)
    scene = bpy.data.scenes['20261115 답사 - 주간']
    parent = bpy.data.collections.get('VWorld_Real3D')
    if not parent or parent.get('vworld_coordinate_version') != 3:
        raise RuntimeError('Completed v3 photo libraries are required')
    state = json.loads((root/'.vworld-cache/real-import-state-v3.json').read_text()) if (root/'.vworld-cache/real-import-state-v3.json').exists() else {}
    if not parent.get('viewport_instances') and not state.get('complete'):
        raise RuntimeError('Finish the native import before installing viewport visibility')
    manifest = json.loads((root/'public/model/jongno-vworld/manifest.json').read_text())
    chunks = {c['id'][5:]: c for c in manifest['chunks'] if c['kind'] == 'textured_building'}
    if not parent.get('viewport_instances'):
        groups = {}
        for obj in parent.all_objects:
            tile = obj.get('vworld_tile')
            if tile:
                groups.setdefault(tile, []).append(obj)
        if set(groups) != set(chunks):
            raise RuntimeError('Native tile membership differs from the published manifest')
        original_children = list(parent.children)
        for tile, objects in groups.items():
            collection = bpy.data.collections.new('VW source '+tile)
            for obj in objects:
                collection.objects.link(obj)
            instance = bpy.data.objects.new('VW photo '+tile, None)
            instance.instance_type = 'COLLECTION'
            instance.instance_collection = collection
            instance['vworld_tile'] = tile
            parent.objects.link(instance)
        for collection in original_children:
            parent.children.unlink(collection)
        parent['viewport_instances'] = True
    instances = {o['vworld_tile']: o for o in parent.objects if o.get('vworld_tile')}
    if set(instances) != set(chunks):
        raise RuntimeError('Missing photo tile instances')
    centers = {}
    tile_images = {}
    for tile, instance in instances.items():
        bounds = chunks[tile]['bounds']
        centers[tile] = ((bounds['min'][0]+bounds['max'][0])/2,
                         -(bounds['min'][2]+bounds['max'][2])/2)
        tile_images[tile] = {node.image for obj in instance.instance_collection.objects
                            if obj.type == 'MESH' for mat in obj.data.materials if mat and mat.use_nodes
                            for node in mat.node_tree.nodes if node.type == 'TEX_IMAGE' and node.image}
    fallback = []
    for obj in bpy.data.objects:
        if obj.library is None and obj.get('fallback_for_json'):
            ids = set(json.loads(obj['fallback_for_json']))
            fallback.append((obj, {i.removeprefix('real-') for i in ids}))
            for collection in obj.users_collection:
                collection.hide_viewport = False
                collection.hide_render = False
    previous = set()
    last_focus = None
    def update(focus=(50, -30), force=False):
        nonlocal previous, last_focus
        if not force and last_focus and sum((a-b)**2 for a,b in zip(focus,last_focus)) < 625:
            return
        ranked = sorted(centers, key=lambda key: sum((a-b)**2 for a,b in zip(centers[key],focus)))
        active = {key for key in ranked[:budget] if sum((a-b)**2 for a,b in zip(centers[key],focus)) < 1100**2}
        for tile, instance in instances.items():
            hidden = tile not in active
            if instance.hide_viewport != hidden:
                instance.hide_viewport = hidden
            if instance.hide_render != hidden:
                instance.hide_render = hidden
        for obj, ids in fallback:
            hidden = bool(ids) and ids.issubset(active)
            if obj.hide_viewport != hidden:
                obj.hide_viewport = hidden
            if obj.hide_render != hidden:
                obj.hide_render = hidden
        keep_images = set().union(*(tile_images[k] for k in active)) if active else set()
        release = set().union(*(tile_images[k] for k in previous-active)) if previous-active else set()
        for image in release-keep_images:
            if image.packed_file:
                image.buffers_free()
        previous = active
        last_focus = tuple(focus)
        scene['vworld_visible_photo_tiles'] = len(active)
        scene['vworld_total_photo_tiles'] = len(instances)
    update(force=True)
    old = bpy.app.driver_namespace.get('vworld_viewport_tick')
    if old and bpy.app.timers.is_registered(old):
        bpy.app.timers.unregister(old)
    def tick():
        if bpy.context.window and bpy.context.window.scene == scene:
            for area in bpy.context.screen.areas:
                if area.type == 'VIEW_3D':
                    update(tuple(area.spaces.active.region_3d.view_location)[:2])
                    break
        return 1.0
    bpy.app.driver_namespace['vworld_viewport_tick'] = tick
    bpy.app.driver_namespace['vworld_viewport_update'] = update
    bpy.app.timers.register(tick, first_interval=1)
    print(json.dumps({'native_tiles':len(instances),'visible_photo_tiles':len(previous),'fallback_groups':len(fallback),'budget':budget}))
    return update
