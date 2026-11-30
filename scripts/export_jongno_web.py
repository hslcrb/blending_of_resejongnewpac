"""Export the live Blender Jongno layer as bounded, streamable GLB chunks."""
import contextlib,io,json,hashlib,importlib.util
from pathlib import Path
import bpy
from mathutils import Vector

def export_chunks(root,out,objects,manifest):
    original_scene=bpy.context.window.scene
    scratch=bpy.data.scenes.new('VWorld web export assembly')
    try:
        bpy.context.window.scene=scratch
        for index,obj in enumerate(objects):
            scratch.collection.objects.link(obj)
            bpy.context.view_layer.update()
            obj.select_set(True);bpy.context.view_layer.objects.active=obj
            name=obj.name.lower().replace(' ','-')
            target=out/(name+'.glb')
            temporary=out/(name+'.partial.glb')
            with contextlib.redirect_stdout(io.StringIO()):
                bpy.ops.export_scene.gltf(filepath=str(temporary),export_format='GLB',use_selection=True,use_active_scene=True,
                    export_cameras=False,export_lights=False,export_animations=False,export_extras=False,
                    export_meshopt_compression_enable=True,export_meshopt_extension='EXT_meshopt_compression')
            obj.select_set(False)
            scratch.collection.objects.unlink(obj)
            size=temporary.stat().st_size
            if size>=25*1024*1024:raise ValueError('A web chunk exceeds 25MiB')
            temporary.replace(target)
            xyz=[obj.matrix_world@Vector(c) for c in obj.bound_box]
            points=[(v.x,v.z,-v.y) for v in xyz]
            manifest['chunks'].append({'id':name,'kind':obj.get('source_layer','building'),
                'url':'/model/jongno-vworld/'+target.name,'bytes':size,
                'bounds':{'min':[min(p[i] for p in points) for i in range(3)],'max':[max(p[i] for p in points) for i in range(3)]},
                'sha256':hashlib.sha256(target.read_bytes()).hexdigest()})
            if obj.get('fallback_for_json'):manifest['chunks'][-1]['fallbackFor']=json.loads(obj['fallback_for_json'])
            if index%10==0:(root/'.vworld-cache/web-export-progress.json').write_text(json.dumps({'done':index+1,'total':len(objects)}))
    finally:
        bpy.context.window.scene=original_scene
        bpy.data.scenes.remove(scratch)

def export_all(root):
    root=Path(root)
    out=root/'public/model/jongno-vworld';out.mkdir(parents=True,exist_ok=True)
    parent=bpy.data.collections['VWorld_Jongno']
    objects=[o for c in parent.children if not c.hide_render or c.get('kind')=='building_fallback' for o in c.all_objects if o.type=='MESH']
    manifest={'version':1,'coordinateSystem':'gltf-y-up','source':'VWorld 2D GIS and official photo-textured 3D Tiles; Mapzen/USGS terrain',
              'chunks':[],'terrainSource':'Mapzen Terrain Tiles / USGS SRTM',
              'attributionUrl':'/data/jongno-attribution.json'}
    boundary=json.loads((root/'.vworld-cache/jongno-boundary.json').read_text(encoding='utf-8'))['features'][0]['geometry']
    rings=boundary['coordinates'] if boundary['type']=='MultiPolygon' else [boundary['coordinates']]
    manifest['boundaryRings']=[[[n-552531,e-197897] for e,n,*_ in p[0]] for p in rings]
    export_chunks(root,out,objects,manifest)
    # Read the latest actual-tile list only at publication time, under the same
    # lock as the web publisher; a long Blender export must not erase new tiles.
    spec=importlib.util.spec_from_file_location('vworld_publication',root/'scripts/publish_vworld_real.py')
    publication=importlib.util.module_from_spec(spec);spec.loader.exec_module(publication)
    manifest=publication.merge_gis_manifest(root,manifest)
    (root/'public/data/jongno-attribution.json').write_text(json.dumps({'sources':['VWorld Data API 2.0','VWorld official LoD4 photo-textured 3D Tiles','Mapzen Terrain Tiles; SRTM terrain data courtesy of the U.S. Geological Survey.'],
        'vworld':'https://www.vworld.kr/',
        'license':'https://github.com/tilezen/joerd/blob/master/docs/attribution.md','details':'https://github.com/hslcrb/blending_of_resejongnewpac/blob/main/docs/vworld-jongno.md'},ensure_ascii=False),encoding='utf-8')
    print(json.dumps({'exported':len(objects),'bytes':sum(x['bytes'] for x in manifest['chunks'])}))
    return manifest
