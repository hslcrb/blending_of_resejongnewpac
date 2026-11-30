"""Blender CLI: bake one or more real photo-textured GLBs without touching originals."""
from array import array
from pathlib import Path
import argparse
import json
from math import ceil
import sys

import bpy
from mathutils import Vector
sys.path.insert(0, str(Path(__file__).resolve().parent))
from jongno_facade_relief import bake_triangle


def build(inputs, out, steps, depth, batch=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    originals = bpy.data.collections.new('00_SOURCE_PHOTO_MESH')
    relief = bpy.data.collections.new('01_TEXTURE_DERIVED_RELIEF')
    scene=bpy.context.scene
    for collection in (originals,relief):
        scene.collection.children.link(collection)
    clay = bpy.data.materials.new('neutral clay · no textures')
    clay.diffuse_color=(.72,.76,.78,1)
    image_cache={}
    receipt=[]
    focus_candidates=[]
    for asset in inputs:
        before=set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(asset))
        meshes=[ob for ob in bpy.data.objects if ob not in before and ob.type=='MESH']
        if not meshes:
            raise RuntimeError(f'No source meshes: {asset.name}')
        row={'input':asset.name,'source_triangles':0,'output_faces':0,'baked_triangles':0,'displaced_points':0,'image_material_triangles':0}
        for ob in meshes:
            matrix=ob.matrix_world.copy()
            material_images={}
            for index,slot in enumerate(ob.material_slots):
                material=slot.material
                if not material or not material.use_nodes:
                    continue
                # Follow the real base-color link; other images may be masks.
                base=next((n for n in material.node_tree.nodes if n.type=='BSDF_PRINCIPLED'),None)
                socket=base.inputs.get('Base Color') if base else None
                tex=socket.links[0].from_node if socket and socket.is_linked else None
                if tex is None:
                    # VWorld source GLBs can be unlit, not Principled.
                    tex=next((n for n in material.node_tree.nodes if n.type=='TEX_IMAGE' and n.image),None)
                if tex and tex.type=='TEX_IMAGE' and tex.image:
                    material_images[index]=tex.image
            original=ob.data
            original.calc_loop_triangles()
            uv=original.uv_layers.active
            vs, fs=[],[]
            for tri in original.loop_triangles:
                coords=[tuple(matrix@original.vertices[index].co) for index in tri.vertices]
                normal=(Vector(coords[1])-Vector(coords[0])).cross(Vector(coords[2])-Vector(coords[0]))
                row['source_triangles']+=1
                img=material_images.get(tri.material_index)
                if img and uv:
                    row['image_material_triangles']+=1
                result=(coords,[(0,1,2)],0)
                if normal.length>1e-6 and abs(normal.normalized().z)<.40 and normal.length>.30 and img and uv:
                    if img.name not in image_cache:
                        w,h=img.size
                        buf=array('f',[0])*len(img.pixels)
                        if w and h:
                            img.pixels.foreach_get(buf)
                        image_cache[img.name]=(w,h,buf)
                    w,h,pixels=image_cache[img.name]
                    if w and h and len(pixels)==w*h*4:
                        def sample(u,v):
                            x=max(0,min(w-1,round(u*(w-1))))
                            y=max(0,min(h-1,round(v*(h-1))))
                            n=(y*w+x)*4
                            return .2126*pixels[n]+.7152*pixels[n+1]+.0722*pixels[n+2]
                        detail=min(steps,max(3,ceil(max((Vector(coords[k])-Vector(coords[(k+1)%3])).length for k in range(3))/.30)))
                        result=bake_triangle(coords,[tuple(uv.data[i].uv) for i in tri.loops],tuple(normal.normalized()),detail,depth,sample)
                newverts,newfaces,changed=result
                if changed:
                    row['baked_triangles']+=1
                    row['displaced_points']+=changed
                    if not batch:
                        focus_candidates.append((changed,sum((Vector(p) for p in coords), Vector())/3,normal.normalized()))
                start=len(vs)
                vs.extend(newverts)
                fs.extend(tuple(start+i for i in ids) for ids in newfaces)
            row['output_faces']+=len(fs)
            geo=bpy.data.meshes.new(ob.name+' · derived triangles')
            geo.from_pydata(vs,[],fs)
            geo.update()
            if geo.validate(verbose=False):
                raise RuntimeError('Baked geometry required Blender correction')
            result_object=bpy.data.objects.new(asset.stem+' · '+ob.name,geo)
            result_object.data.materials.append(clay)
            result_object['source_glb']=asset.name
            result_object['facade_detail']='texture contrast approximation; not measured'
            relief.objects.link(result_object)
            # Preserve world-space placement if GLB placed meshes under empties.
            for collection in list(ob.users_collection):
                collection.objects.unlink(ob)
            originals.objects.link(ob)
        receipt.append(row)
        if batch:
            for obj in [ob for ob in bpy.data.objects if ob not in before and ob.users_collection and
                        relief not in list(ob.users_collection)]:
                bpy.data.objects.remove(obj,do_unlink=True)
            image_cache.clear()
            bpy.data.orphans_purge(do_local_ids=True,do_linked_ids=False,do_recursive=True)
    if batch:
        originals.hide_viewport=True
        originals.hide_render=True
        bpy.ops.wm.save_as_mainfile(filepath=str(out/'jongno-facade-review.blend'),compress=True)
        (out/'facade-receipt.json').write_text(json.dumps({'source_kind':'VWorld LoD4','depth_cap_m':depth,'tiles':receipt},indent=2)+'\n')
        return
    if not focus_candidates:
        raise RuntimeError('No texture-derived relief was built')
    _,center,normal=max(focus_candidates,key=lambda item:item[0])
    originals.hide_render=True
    originals.hide_viewport=True
    cameras=bpy.data.collections.new('02_REVIEW')
    scene.collection.children.link(cameras)
    camera=bpy.data.objects.new('Facade review',bpy.data.cameras.new('Facade review'))
    cameras.objects.link(camera)
    lateral=normal.cross(Vector((0,0,1)))
    camera.location=center+normal*18+lateral*4+Vector((0,0,2))
    camera.rotation_euler=(center-camera.location).to_track_quat('-Z','Y').to_euler()
    camera.data.type='ORTHO'
    camera.data.ortho_scale=11
    scene.camera=camera
    scene.render.engine='BLENDER_WORKBENCH'
    shading=scene.display.shading
    shading.light='STUDIO'
    shading.color_type='SINGLE'
    shading.single_color=(.72,.76,.78)
    shading.show_cavity=True
    shading.cavity_type='BOTH'
    shading.show_shadows=True
    scene.render.resolution_x=1100
    scene.render.resolution_y=750
    scene.render.resolution_percentage=100
    scene.render.image_settings.file_format='PNG'
    scene.render.filepath=str(out/'facade-relief.png')
    bpy.ops.wm.save_as_mainfile(filepath=str(out/'jongno-facade-review.blend'))
    bpy.ops.render.render(write_still=True)
    originals.hide_render=False
    relief.hide_render=True
    scene.render.filepath=str(out/'facade-source-clay.png')
    bpy.ops.render.render(write_still=True)
    (out/'facade-receipt.json').write_text(json.dumps({'source_kind':'VWorld LoD4','depth_cap_m':depth,'tiles':receipt},indent=2)+'\n')


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--steps',type=int,default=12,choices=range(3,25))
    p.add_argument('--depth',type=float,default=.12)
    p.add_argument('--batch',action='store_true',help='Write a compact clay .blend without photos or review renders')
    p.add_argument('assets',type=Path,nargs='+')
    args=p.parse_args(sys.argv[sys.argv.index('--')+1:])
    if not 0 < args.depth <= .20:
        p.error('depth must be in (0, .20] m')
    out=args.out.resolve()
    out.mkdir(parents=True,exist_ok=True)
    if any((out/name).exists() for name in ('facade-relief.png','facade-source-clay.png','jongno-facade-review.blend','facade-receipt.json')):
        p.error('choose a new output folder')
    build(args.assets,out,args.steps,args.depth,args.batch)
