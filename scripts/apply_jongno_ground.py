"""Replace generated GIS collections after hybrid ground validation."""
import importlib.util,json
from pathlib import Path
import bpy

def apply(root):
    root=Path(root)
    old=bpy.data.collections['VWorld_Jongno']
    protected={o.as_pointer() for o in bpy.data.objects if o not in set(old.all_objects)}
    spec=importlib.util.spec_from_file_location('hybrid_import',root/'scripts/import_vworld_jongno.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    module.COLLECTION_NAME='VWorld_Jongno_Hybrid'
    report=module.import_all(root,save=False,source_path=root/'.vworld-cache/hybrid-mesh-input.json',allow_current=True,report_name='vworld-jongno-hybrid-report.json')
    new=bpy.data.collections['VWorld_Jongno_Hybrid']
    old_data=[o.data for o in old.all_objects if o.type=='MESH']
    old_mats={m for mesh in old_data for m in mesh.materials if m}
    for obj in list(old.all_objects):bpy.data.objects.remove(obj,do_unlink=True)
    for child in list(old.children):bpy.data.collections.remove(child)
    bpy.data.collections.remove(old)
    for mesh in old_data:
        if mesh.users==0:bpy.data.meshes.remove(mesh)
    for material in old_mats:
        if material.users==0:bpy.data.materials.remove(material)
    new.name='VWorld_Jongno'
    for obj in new.all_objects:
        if obj.name.endswith('.001') and obj.name[:-4] not in bpy.data.objects:
            obj.name=obj.name[:-4]
        if obj.type=='CAMERA' and obj.name.startswith('VWorld Jongno overview'):obj.name='VWorld Jongno overview'
        if obj.type=='MESH' and obj.get('source_layer')=='district_terrain':
            for face in obj.data.polygons:face.use_smooth=True
    assert protected.issubset({o.as_pointer() for o in bpy.data.objects}), 'A protected object was removed'
    bpy.ops.wm.save_as_mainfile(filepath=str(root/'blender_work/20261130-vworld-jongno/sejong_jongno_vworld.blend'),compress=True)
    print(json.dumps({'hybrid_faces':report['faces'],'hybrid_objects':report['mesh_objects'],'protected_original_scene_objects':True}))
