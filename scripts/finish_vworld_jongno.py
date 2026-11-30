"""Presentation and preview of the imported local Jongno Blender result."""
from pathlib import Path
import bpy
from mathutils import Vector

def finish(root, render=True):
    root=Path(root)
    output=root/'blender_work/20261130-vworld-jongno/sejong_jongno_vworld.blend'
    if Path(bpy.data.filepath).resolve()!=output.resolve():
        raise RuntimeError('Only run this on the new Jongno result file.')
    scene=bpy.context.scene
    parent=bpy.data.collections['VWorld_Jongno']
    textured=bpy.data.collections.get('VWorld_Real3D') is not None
    colors={'district_terrain':(.30,.39,.29,1),'buildings':(.72,.75,.77,1),'roads':(.14,.16,.18,1)}
    for obj in parent.all_objects:
        color=colors.get(obj.get('source_layer'))
        if obj.type=='MESH' and color:
            for material in obj.data.materials:
                if not material:continue
                material.diffuse_color=color
                node=next(n for n in material.node_tree.nodes if n.type=='BSDF_PRINCIPLED')
                node.inputs['Base Color'].default_value=color
    for obj in parent.all_objects:
        if obj.type=='MESH' and obj.get('source_layer')=='district_terrain':
            for poly in obj.data.polygons: poly.use_smooth=True
    for child in parent.children:
        if child.get('kind') in {'planning','nature','forest','parcel','building_reference'}:
            child.hide_viewport=True; child.hide_render=True
    overview=bpy.data.objects['VWorld Jongno overview']
    overview.data.ortho_scale=11000
    camera=bpy.data.objects.get('VWorld Sejong context')
    if not camera:
        camera=bpy.data.objects.new('VWorld Sejong context',bpy.data.cameras.new('VWorld Sejong context camera'))
        parent.objects.link(camera)
    camera.location=(-240,-480,350) if textured else (-1000,-700,950)
    camera.rotation_euler=(Vector((50,-30,30))-camera.location).to_track_quat('-Z','Y').to_euler()
    if 'ORTHO' in [i.identifier for i in camera.data.bl_rna.properties['type'].enum_items]:camera.data.type='ORTHO'
    camera.data.ortho_scale=850 if textured else 1900;camera.data.clip_end=100000
    # Render engines are dynamically registered, so property enums can omit Workbench.
    try:scene.render.engine='BLENDER_WORKBENCH'
    except TypeError as exc:raise RuntimeError('Workbench unavailable; '+str(exc)) from None
    shading=scene.display.shading
    shading.light='STUDIO';shading.color_type='MATERIAL'
    shading.show_shadows=True;shading.show_cavity=True;shading.background_type='WORLD'
    scene.world.color=(.035,.045,.055)
    scene.render.resolution_x=1600;scene.render.resolution_y=1200;scene.render.resolution_percentage=100
    if render:
        for cam,name in [(overview,'overview'),(camera,'sejong-context')]:
            scene.camera=cam
            scene.render.filepath=str(root/f'docs/vworld-jongno-{name}.png')
            bpy.ops.render.render(write_still=True)
    scene.camera=camera if textured else overview
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                area.spaces.active.overlay.show_overlays=False
                area.spaces.active.shading.color_type='MATERIAL'
                if textured and area.spaces.active.region_3d:
                    area.spaces.active.region_3d.view_location=Vector((50,-30,30))
                    area.spaces.active.region_3d.view_rotation=camera.rotation_euler.to_quaternion()
                    area.spaces.active.region_3d.view_distance=850
    bpy.ops.wm.save_as_mainfile(filepath=str(output),compress=True)
    print('Saved final Jongno meshes and previews.')
