"""Incremental live Blender import with portable linked libraries for textured tiles."""
from pathlib import Path
import json,contextlib,io,shutil,struct
import bpy

def start(root,batch_size=32):
    root=Path(root)
    scene=bpy.data.scenes['20261115 답사 - 주간']
    bpy.context.window.scene=scene
    old_tick=bpy.app.driver_namespace.get('vworld_real_import_tick')
    if old_tick and bpy.app.timers.is_registered(old_tick):
        raise RuntimeError('The previous import timer is still running')
    target=root/'blender_work/20261130-vworld-jongno/textured-v3'
    target.mkdir(parents=True,exist_ok=True)
    parent=bpy.data.collections.get('VWorld_Real3D_v3')
    current=bpy.data.collections.get('VWorld_Real3D')
    if parent is None and current and current.get('vworld_coordinate_version')==3:
        parent=current
    if parent is None:
        parent=bpy.data.collections.new('VWorld_Real3D_v3');scene.collection.children.link(parent)
    parent['vworld_coordinate_version']=3
    if parent.get('viewport_instances'):
        print('All photo libraries are already installed with bounded viewport visibility.')
        return
    if any(not c.library for c in parent.children):
        raise RuntimeError('An unfinished live batch remains; resume its existing timer rather than starting another import')
    state_path=root/'.vworld-cache/real-import-state-v3.json'
    state=json.loads(state_path.read_text()) if state_path.exists() else {'imported':[],'libraries':[],'errors':[]}
    # A Blender restart may leave a newer checkpoint than the last main-file save.
    # Re-link only validated libraries, before trusting the imported tile list.
    for entry in state['libraries']:
        path=root/entry['file']
        if not path.exists() or path.stat().st_size!=entry['bytes']:
            raise RuntimeError('A completed linked library is missing or damaged: '+entry['file'])
        if not any(c.library and Path(bpy.path.abspath(c.library.filepath)).resolve()==path.resolve() for c in parent.children):
            with bpy.data.libraries.load(str(path),link=True) as (source,dest):
                dest.collections=[entry['collection']]
            parent.children.link(dest.collections[0])
            dest.collections[0].library.filepath=bpy.path.relpath(str(path)).replace('\\','/')
    seen=set(state['imported'])
    skipped=set()
    number=len(state['libraries'])
    assembly=bpy.data.scenes.get('VWorld tile assembly')
    if assembly is not None and len(assembly.objects):
        raise RuntimeError('An unfinished assembly scene exists; resume the existing importer')
    if assembly is None:assembly=bpy.data.scenes.new('VWorld tile assembly')
    batch=None;batch_ids=[];objects=[];meshes=[];materials=[];images=[]
    def checkpoint():
        state['excluded_empty_tiles']=len(skipped)
        temporary=state_path.with_suffix('.json.pending')
        temporary.write_text(json.dumps(state),encoding='utf-8');temporary.replace(state_path)
    def flush():
        nonlocal batch,number,batch_ids,objects,meshes,materials,images
        if batch is None:return
        if shutil.disk_usage(root).free<512*1024*1024:
            raise RuntimeError('Less than 512 MiB free; import stopped before writing a library')
        path=target/f'jongno-textured-{number:04d}.blend'
        temporary=path.with_name(path.stem+'.pending.blend')
        bpy.data.libraries.write(str(temporary),{batch},compress=True,path_remap='RELATIVE')
        if not 1024<temporary.stat().st_size<95*1024*1024:
            raise ValueError('Library is incomplete or exceeds the GitHub-safe batch budget')
        name=batch.name
        # Read the finished library before removing any live imported objects.
        with bpy.data.libraries.load(str(temporary),link=True) as (source,dest):dest.collections=[name]
        linked=dest.collections[0]
        if linked is None or len(linked.all_objects)!=len(objects):
            raise RuntimeError('Linked library validation failed; live objects were retained')
        temporary.replace(path)
        linked.library.filepath=bpy.path.relpath(str(path)).replace('\\','/')
        linked.library.name=path.name
        parent.children.link(linked)
        for obj in objects:bpy.data.objects.remove(obj,do_unlink=True)
        bpy.data.collections.remove(batch)
        for pool,items in [(bpy.data.meshes,meshes),(bpy.data.materials,materials),(bpy.data.images,images)]:
            for item in items:
                if item.users==0:pool.remove(item)
        state['imported'].extend(batch_ids)
        state['libraries'].append({'file':str(path.relative_to(root)).replace('\\','/'),'collection':linked.name,'tiles':len(batch_ids),'tile_ids':batch_ids.copy(),'bytes':path.stat().st_size})
        checkpoint()
        number+=1;batch=None;batch_ids=[];objects=[];meshes=[];materials=[];images=[]
    def tick():
        nonlocal batch
        try:
            candidates=[]
            for path in sorted((root/'.vworld-cache/3d-local').glob('*.json')):
                if path.stem in seen or path.stem in skipped:continue
                try:meta=json.loads(path.read_text(encoding='utf-8'))
                except (ValueError,OSError):continue
                if meta.get('texture_pack_version')!=2 or meta.get('local_coordinate_version')!=3 or meta.get('feature_geometry_version')!=2:continue
                if meta.get('triangles')==0 and not meta.get('local_file'):
                    skipped.add(path.stem)
                    continue
                glb=path.with_suffix('.glb')
                if not glb.exists() or glb.stat().st_size!=meta.get('local_bytes'):continue
                candidates.append((path,meta,glb))
                if len(candidates)>=16:break
            for path,meta,glb in candidates:
                bpy.context.window.scene=assembly
                if batch is None:
                    batch=bpy.data.collections.new(f'VW Real v3 {number:04d}');assembly.collection.children.link(batch)
                with glb.open('rb') as stream:header=stream.read(12)
                if len(header)!=12 or struct.unpack('<4sII',header)!=(b'glTF',2,glb.stat().st_size):
                    raise RuntimeError('Invalid GLB header: '+glb.name)
                old_objects=set(bpy.data.objects);old_meshes=set(bpy.data.meshes)
                old_mats=set(bpy.data.materials);old_images=set(bpy.data.images)
                with contextlib.redirect_stdout(io.StringIO()):bpy.ops.import_scene.gltf(filepath=str(glb))
                new_objects=[o for o in bpy.data.objects if o not in old_objects]
                for obj in new_objects:
                    for col in list(obj.users_collection):col.objects.unlink(obj)
                    batch.objects.link(obj)
                    obj['vworld_tile']=path.stem
                    obj['vworld_coordinate_version']=3
                    obj['source']='VWorld official LoD4 photo-textured 3D Tiles'
                objects.extend(new_objects)
                meshes.extend(m for m in bpy.data.meshes if m not in old_meshes)
                materials.extend(m for m in bpy.data.materials if m not in old_mats)
                images.extend(m for m in bpy.data.images if m not in old_images)
                seen.add(path.stem);batch_ids.append(path.stem)
                if len(batch_ids)>=batch_size:flush()
            completion=root/'.vworld-cache/3d-local/complete.json'
            if not candidates and completion.exists():
                completed=json.loads(completion.read_text())
                expected=completed['tiles']
                if completed.get('local_coordinate_version')==3 and completed.get('feature_geometry_version')==2 and not completed.get('errors') and len(seen)==expected:
                    flush()
                    previous=bpy.data.collections.get('VWorld_Real3D')
                    if previous and previous!=parent:
                        old_libraries={c.library for c in previous.children if c.library}
                        old_ids=[]
                        for pool in (bpy.data.objects,bpy.data.collections,bpy.data.meshes,bpy.data.materials,bpy.data.images,bpy.data.node_groups):
                            old_ids.extend(item for item in pool if item.library in old_libraries)
                        protected={o.as_pointer() for o in bpy.data.objects if o not in set(old_ids)}
                        bpy.data.batch_remove(ids=old_ids+list(old_libraries)+[previous])
                        assert protected.issubset({o.as_pointer() for o in bpy.data.objects})
                    parent.name='VWorld_Real3D'
                    bpy.context.window.scene=scene
                    bpy.data.scenes.remove(assembly)
                    bpy.ops.wm.save_as_mainfile(filepath=str(root/'blender_work/20261130-vworld-jongno/sejong_jongno_vworld.blend'),compress=True)
                    state['complete']=True;checkpoint()
                    print('Finished importing all available VWorld textured tiles.')
                    return None
            return .15 if candidates else 3
        except Exception as exc:
            import traceback
            state['errors'].append({'error':str(exc),'trace':traceback.format_exc()});checkpoint()
            return None
        finally:
            # Keep the assembly dependency graph active between batches. The
            # main scene is restored on completion or failure; rebuilding it
            # after every 16 tiles dominates the cost in a district-size scene.
            if state.get('complete') or state.get('errors'):
                bpy.context.window.scene=scene
    bpy.app.driver_namespace['vworld_real_import_tick']=tick
    bpy.app.driver_namespace['vworld_real_import_flush']=flush
    bpy.app.timers.register(tick,first_interval=1)
    print('Scheduled incremental textured import; already completed tiles:',len(seen))
